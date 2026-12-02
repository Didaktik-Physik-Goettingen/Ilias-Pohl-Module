import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { vi } from 'vitest';
import { GlossaryViews } from './glossary-views';
import { Session } from './session';
import { STORAGE_PREFIX } from './storage-prefix';

describe('GlossaryViews', () => {
    let views: GlossaryViews;
    let sessionId: string;
    let url: string;
    const dialog = {};
    const other = {};

    function create() {
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            providers: [
                { provide: Session, useValue: { sessionId: () => sessionId, isRogueUser: () => sessionId.startsWith('rogue_user_') } },
                { provide: Router, useValue: { get url() { return url; } } },
            ],
        });
        views = TestBed.inject(GlossaryViews);
    }

    beforeEach(() => {
        localStorage.clear();
        vi.useFakeTimers();
        vi.setSystemTime(1_800_000_000_000);
        sessionId = 'student-a';
        url = '/learning/t2-free-oscillations?page=3';
        create();
    });

    afterEach(() => vi.useRealTimers());

    it('records a view when it ends, with its term, way in, page and time', () => {
        views.start(dialog, 'amplitude', 'link', false);
        vi.advanceTimersByTime(12_345);
        views.end(dialog);
        expect(views.getUnsent()).toEqual([{
            eventId: expect.stringMatching(/^[0-9a-f-]{36}$/), term: 'amplitude', source: 'link', searched: false, resumed: false,
            page: '/learning/t2-free-oscillations?page=3', openedAt: 1_800_000_000_000, duration_s: 12.35,
        }]);
    });

    it('ends the view shown before when the next one starts', () => {
        views.start(dialog, null, 'button', false);
        vi.advanceTimersByTime(2000);
        views.searched(dialog);
        views.start(dialog, 'hom-dgl', 'list', true);
        vi.advanceTimersByTime(5000);
        views.end(dialog);
        expect(views.getUnsent().map(v => [v.term, v.source, v.searched, v.duration_s])).toEqual([
            [null, 'button', true, 2],
            ['hom-dgl', 'list', true, 5],
        ]);
    });

    it('lets a dialog that closes late not end its successor\'s view', () => {
        views.start(dialog, 'amplitude', 'link', false);
        views.start(other, 'hom-dgl', 'mark-context', false);
        views.end(dialog);
        expect(views.getUnsent().map(v => v.term)).toEqual(['amplitude']);
        views.end(other);
        expect(views.getUnsent().map(v => v.term)).toEqual(['amplitude', 'hom-dgl']);
    });

    it('ends the view while the tab is hidden and goes on with it, marked resumed, when it comes back', () => {
        views.start(dialog, 'amplitude', 'link', false);
        vi.advanceTimersByTime(3000);
        views.pause();
        views.pause();                       // DataExport and the view's own listener both pause
        vi.advanceTimersByTime(60_000);      // away: not counted
        views.resume();
        vi.advanceTimersByTime(4000);
        views.end(dialog);
        expect(views.getUnsent().map(v => [v.term, v.source, v.resumed, v.duration_s])).toEqual([
            ['amplitude', 'link', false, 3],
            ['amplitude', 'link', true, 4],
        ]);
    });

    it('doesn\'t resume a view whose dialog closed meanwhile', () => {
        views.start(dialog, 'amplitude', 'link', false);
        views.pause();
        views.end(dialog);
        views.resume();
        views.end(dialog);
        expect(views.getUnsent().length).toBe(1);
    });

    it('keeps unsent views per student across reloads, and forgets the confirmed ones', () => {
        views.start(dialog, 'amplitude', 'link', false);
        views.end(dialog);
        views.start(dialog, 'hom-dgl', 'link', false);
        views.end(dialog);
        create();
        const [first, second] = views.getUnsent();
        expect([first.term, second.term]).toEqual(['amplitude', 'hom-dgl']);
        views.markSent([first]);
        expect(views.getUnsent()).toEqual([second]);
        expect(JSON.parse(localStorage.getItem(STORAGE_PREFIX + 'glossaryViews_student-a')!)).toEqual([second]);

        sessionId = 'student-b';
        expect(views.getUnsent()).toEqual([]);
    });

    it('records nothing for guests', () => {
        sessionId = 'rogue_user_123';
        views.start(dialog, 'amplitude', 'link', false);
        views.end(dialog);
        expect(views.getUnsent()).toEqual([]);
    });
});

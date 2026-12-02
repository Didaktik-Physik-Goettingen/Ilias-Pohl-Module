import { Injectable, Inject, PLATFORM_ID } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { Session } from './session';
import { Analytics, AnalyticsData, PageVisit } from './analytics';
import { ResultsTracking, ModuleProgress } from './results-tracking';
import { TestTracking, TestProgress } from './test-tracking';
import { VisitedPages } from './visited-pages';
import { AttemptOutbox, AttemptRow } from './attempt-outbox';
import { MODULE_NAME } from './storage-prefix';
import { EffortRating, EffortRatingRow } from './effort-rating';
import { Mark, MarkEvent, Marks } from './marks';
import { GlossaryView, GlossaryViews } from './glossary-views';



export interface CombinedData {
    username: string;
    sessionId: string;
    analytics: AnalyticsData;
    moduleResults: ModuleProgress[];
    testResults: TestProgress[];
    exportTime: string;
}



@Injectable({
    providedIn: 'root'
})
export class DataExport {
    private readonly API_BASE = Session.API_BASE;   // the portal's API at the server root, shared by all modules
    private readonly MAX_BODY_BYTES = 60000;        // browsers refuse keepalive requests above 64 KiB
    private saving = false;

    constructor(
        @Inject(PLATFORM_ID) private platformId: Object,
        private sessionService: Session,
        private analyticsService: Analytics,
        private resultsService: ResultsTracking,
        private testService: TestTracking,
        private visitedPages: VisitedPages,
        private outbox: AttemptOutbox,
        private effortRating: EffortRating,
        private marks: Marks,
        private glossaryViews: GlossaryViews
    ) {
        if (isPlatformBrowser(this.platformId)) {
            // beforeunload doesn't fire reliably on phones; a tab sent to the background may never come back
            // a glossary view still open ends first, so it goes out with this save
            window.addEventListener('pagehide', () => { this.glossaryViews.pause(); this.saveProgress(); });
            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState === 'hidden') { this.glossaryViews.pause(); this.saveProgress(); }
            });
        }
    }


    getCombinedData(): CombinedData {
        const username = this.sessionService.sessionId() || 'unknown';
        return {
            username,
            sessionId: username,
            analytics: this.analyticsService.getSessionData(),
            moduleResults: this.resultsService.getAllResults(),
            testResults: this.testService.getAllTests(),
            exportTime: new Date().toISOString()
        };
    }


    exportToJSON(): string {
        return JSON.stringify(this.getCombinedData(), null, 2);
    }


    // Fetches this module's saved progress from the backend and hydrates the tracking services.
    // Returns the last visited page for resuming, or null for guests and students without progress here.
    async loadProgress(): Promise<string | null> {
        if (!isPlatformBrowser(this.platformId)) return null;
        if (this.sessionService.isRogueUser()) return null;

        try {
            const response = await fetch(`${this.API_BASE}/progress?module=${MODULE_NAME}`, { cache: 'no-store' });
            if (response.status === 401) {
                this.sessionService.loginExpired.set(true);
                return null;
            }
            if (!response.ok) throw new Error(`HTTP ${response.status}`);

            const data = await response.json();

            const attempts: any[] = (data.attempts ?? []).map((a: any) => ({ ...a, answeredAt: Date.parse(a.answeredAt) }));
            this.resultsService.restoreFromBackend(attempts.filter(a => a.kind === 'learning'));
            this.testService.restoreFromBackend(attempts.filter(a => a.kind === 'test'));
            this.effortRating.markRated(Array.isArray(data.ratedUnits) ? data.ratedUnits : []);
            // an older portal sends no marks: keep the local ones as they are
            if (Array.isArray(data.marks)) {
                this.marks.restore(data.marks.map((m: any): Mark => ({
                    ...m,
                    kind: m.kind === 'unclear' ? 'unclear' : 'important',
                    createdAt: Date.parse(m.createdAt),
                    resolvedAt: m.resolvedAt ? Date.parse(m.resolvedAt) : null,
                })));
            }

            // Find the last meaningful page (ignore root and session-redirect URLs).
            const meaningful = (data.pageVisits ?? []).filter(
                (v: any) => v.page && v.page.length > 1 && !v.page.startsWith('/?')
            );
            const lastPage: string | null = meaningful.length
                ? meaningful[meaningful.length - 1].page
                : null;
            this.visitedPages.add(meaningful.map((v: any) => v.page));     // nav-bar: reached pages, also from another device

            console.log('Progress loaded from backend. Last page:', lastPage);
            return lastPage;
        } catch (err) {
            console.error('Failed to load progress:', err);
            return null;
        }
    }


    // Sends what the server hasn't confirmed yet, at most one keepalive request's worth; the rest follows with
    // the next save. Silently skips guests. The login cookie says whose it is; without it (401) the rows stay
    // queued until the student has logged in again.
    async saveProgress(): Promise<void> {
        if (!isPlatformBrowser(this.platformId)) return;
        if (this.sessionService.isRogueUser()) {
            console.log('Rogue user — progress not saved to database.');
            return;
        }
        if (this.saving) return;

        const username = this.sessionService.sessionId();
        const batch = this.nextBatch();
        if (!username || (!batch.visits.length && !batch.attempts.length && !batch.ratings.length && !batch.marks.length && !batch.glossary.length)) return;

        this.saving = true;
        try {
            const response = await fetch(`${this.API_BASE}/progress/save`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    module: MODULE_NAME,
                    visits: batch.visits.map(v => ({ page: v.page, startTime: v.startTime, duration_s: v.duration_s })),
                    attempts: batch.attempts,
                    ratings: batch.ratings,
                    marks: batch.marks,
                    glossary: batch.glossary
                }),
                keepalive: true   // survives page unload
            });
            if (response.status === 401) {
                this.sessionService.loginExpired.set(true);
                return;
            }
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            this.analyticsService.markSent(batch.visits);
            this.outbox.remove(batch.attempts);
            this.effortRating.markSent(batch.ratings);
            // only a portal that knows marks stores them; an older one answers 200 and ignores them
            const accepted = await Promise.resolve().then(() => response.json()).then(r => r?.accepted, () => null);
            if (Array.isArray(accepted) && accepted.includes('marks')) this.marks.markSent(batch.marks);
            if (Array.isArray(accepted) && accepted.includes('glossary')) this.glossaryViews.markSent(batch.glossary);
            console.log('Progress saved to backend.');
        } catch (err) {
            console.error('Failed to save progress:', err);
        } finally {
            this.saving = false;
        }
    }


    private nextBatch(): { visits: PageVisit[]; attempts: AttemptRow[]; ratings: EffortRatingRow[]; marks: MarkEvent[]; glossary: GlossaryView[] } {
        let budget = this.MAX_BODY_BYTES;
        const fits = (row: unknown) => {
            const size = new Blob([JSON.stringify(row)]).size;
            if (size > budget) return false;
            budget -= size;
            return true;
        };
        // answers and ratings first: they are the harder data to lose
        const attempts = this.outbox.getAll().filter(fits);
        const ratings = this.effortRating.getUnsent().filter(fits);
        const marks = this.marks.getUnsent().filter(fits);
        const visits = this.analyticsService.getUnsentVisits().filter(fits);
        const glossary = this.glossaryViews.getUnsent().filter(fits);
        return { visits, attempts, ratings, marks, glossary };
    }


    downloadAsFile(filename: string = 'session-data.json') {
        const dataStr = this.exportToJSON();
        const dataBlob = new Blob([dataStr], { type: 'application/json' });
        const url = URL.createObjectURL(dataBlob);

        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.click();

        URL.revokeObjectURL(url);
    }
}

import { TestBed } from '@angular/core/testing';
import { STORAGE_PREFIX } from './storage-prefix';
import { vi } from 'vitest';

import { DataExport } from './data-export';
import { Analytics } from './analytics';
import { AttemptOutbox, AttemptRow } from './attempt-outbox';
import { Session } from './session';
import { EffortRating } from './effort-rating';
import { Marks } from './marks';
import { GlossaryViews } from './glossary-views';

describe('DataExport', () => {
  let service: DataExport;
  let outbox: AttemptOutbox;
  let fetchMock: ReturnType<typeof vi.fn>;

  const attempt = (questionId: string, questionText = ''): AttemptRow => ({
    kind: 'learning', unitId: 'mod', questionId, attemptNo: 1, isCorrect: true,
    answer: [], correctAnswer: [], texts: { questionText }, answeredAt: 1
  });

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(STORAGE_PREFIX + 'framework_session_id', 'student-a');
    fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
    TestBed.configureTestingModule({});
    service = TestBed.inject(DataExport);
    outbox = TestBed.inject(AttemptOutbox);
  });

  afterEach(() => vi.unstubAllGlobals());

  const sentBody = (call = 0) => JSON.parse(fetchMock.mock.calls[call][1].body);

  it('should be created', () => {
    expect(service).toBeTruthy();
  });

  it('calls the shared API at the server root, relative to the base href (/pohl/ → /api/)', async () => {
    outbox.add(attempt('q1'));
    await service.saveProgress();
    expect(fetchMock.mock.calls[0][0]).toBe('../api/progress/save');
    expect(sentBody().module).toBe('pohl');
    expect(sentBody().username).toBeUndefined();     // the login cookie says whose it is
  });

  it('loads only this module\'s progress', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ pageVisits: [], attempts: [] }) });
    await service.loadProgress();
    expect(fetchMock.mock.calls[0][0]).toBe('../api/progress?module=pohl');
  });

  it('keeps the rows and asks for a new login when the login has run out', async () => {
    const session = TestBed.inject(Session);
    outbox.add(attempt('q1'));
    fetchMock.mockResolvedValueOnce({ ok: false, status: 401 });
    await service.saveProgress();
    expect(outbox.getAll().length).toBe(1);
    expect(session.loginExpired()).toBe(true);
  });

  it('sends a row until the server has confirmed it, and only then forgets it', async () => {
    outbox.add(attempt('q1'));
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 });
    await service.saveProgress();
    expect(outbox.getAll().length).toBe(1);

    await service.saveProgress();
    expect(sentBody(1).attempts.map((a: AttemptRow) => a.questionId)).toEqual(['q1']);
    expect(outbox.getAll()).toEqual([]);
  });

  it('sends nothing when nothing is new', async () => {
    await service.saveProgress();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('marks visits as sent, so the next save leaves them out', async () => {
    const analytics = TestBed.inject(Analytics);
    const visit = { page: '/a', startTime: 1, sessionId: 's', timestamp: 'x', duration_s: 3 };
    vi.spyOn(analytics, 'getUnsentVisits').mockReturnValue([visit]);
    await service.saveProgress();
    expect(sentBody().visits).toEqual([{ page: '/a', startTime: 1, duration_s: 3 }]);
    expect(visit).toMatchObject({ sent: true });
  });

  it('stays below the keepalive limit and leaves the rest for the next save', async () => {
    for (let i = 0; i < 4; i++) outbox.add(attempt(`q${i}`, 'x'.repeat(25000)));
    await service.saveProgress();
    const body = fetchMock.mock.calls[0][1].body;
    expect(new Blob([body]).size).toBeLessThan(64 * 1024);
    expect(sentBody().attempts.length).toBe(2);
    expect(outbox.getAll().length).toBe(2);
  });

  it('sends mental-effort ratings with the batch and forgets them once confirmed', async () => {
    const effort = TestBed.inject(EffortRating);
    effort.rateThen('e2-damped-oscillations', () => {});
    effort.submit(4);
    await service.saveProgress();
    expect(sentBody().ratings).toEqual([expect.objectContaining({ unitId: 'e2-damped-oscillations', rating: 4 })]);
    expect(effort.getUnsent()).toEqual([]);
    expect(effort.isRated('e2-damped-oscillations')).toBe(true);
  });

  it('takes the units already rated from the saved progress', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ pageVisits: [], attempts: [], ratedUnits: ['e3-driven-oscillations'] }) });
    await service.loadProgress();
    expect(TestBed.inject(EffortRating).isRated('e3-driven-oscillations')).toBe(true);
  });

  const anchor = { exact: 'Der Drehimpuls $\\vec{L}$', prefix: '', suffix: '', pos: 0 };

  it('sends mark events and forgets them once the portal says it stores marks', async () => {
    const marks = TestBed.inject(Marks);
    const mark = marks.add('unclear', '/learning/p5-precession', '1', anchor);
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ok: true, accepted: ['visits', 'attempts', 'ratings', 'marks'] }) });
    await service.saveProgress();
    expect(sentBody().marks).toEqual([expect.objectContaining({ markId: mark.id, action: 'create', kind: 'unclear', anchor, eventId: expect.any(String) })]);
    expect(marks.getUnsent()).toEqual([]);
  });

  it('keeps mark events for an older portal that ignores them', async () => {
    const marks = TestBed.inject(Marks);
    marks.add('important', '/learning/p5-precession', '1', anchor);
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ok: true, skipped: 0 }) });
    await service.saveProgress();
    expect(marks.getUnsent().length).toBe(1);
  });

  it('takes the marks from the saved progress, and keeps them when the portal sends none', async () => {
    const marks = TestBed.inject(Marks);
    const server = {
      id: 'm-1', kind: 'unclear', route: '/learning/p2-rotation', page: '2', anchor,
      createdAt: '2026-11-27T10:00:00.000Z', resolvedAt: '2026-11-27T11:00:00.000Z',
    };
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ pageVisits: [], attempts: [], marks: [server] }) });
    await service.loadProgress();
    expect(marks.list()).toEqual([{ ...server, createdAt: Date.parse(server.createdAt), resolvedAt: Date.parse(server.resolvedAt) }]);

    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ pageVisits: [], attempts: [] }) });
    await service.loadProgress();
    expect(marks.list().length).toBe(1);
  });
  it('sends glossary views and forgets them only once the portal says it stores them', async () => {
    const views = TestBed.inject(GlossaryViews);
    const owner = {};
    views.start(owner, 'amplitude', 'link', false);
    views.end(owner);
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ok: true, accepted: ['visits', 'attempts', 'ratings', 'marks'] }) });
    await service.saveProgress();
    expect(sentBody().glossary).toEqual([expect.objectContaining({ term: 'amplitude', source: 'link', resumed: false })]);
    expect(views.getUnsent().length).toBe(1);        // an older portal: kept for the next save

    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ok: true, accepted: ['visits', 'attempts', 'ratings', 'marks', 'glossary'] }) });
    await service.saveProgress();
    expect(views.getUnsent()).toEqual([]);
  });

  it('ends a glossary view still open when the tab is hidden, so it goes out with that save', async () => {
    const views = TestBed.inject(GlossaryViews);
    views.start({}, 'hom-dgl', 'link', false);
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    hidden.mockRestore();
    // earlier tests' instances listen too; one of the saves carries the view
    const sentViews = () => fetchMock.mock.calls.flatMap(c => JSON.parse(c[1].body).glossary ?? []);
    await vi.waitFor(() => expect(sentViews()).toEqual([expect.objectContaining({ term: 'hom-dgl' })]));
  });
});

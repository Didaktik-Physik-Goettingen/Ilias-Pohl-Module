import { Injectable, Inject, PLATFORM_ID } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { Router } from '@angular/router';
import { Session } from './session';
import { STORAGE_PREFIX } from './storage-prefix';
import { newId } from './marks';



// How a view in the glossary overlay was reached: a term from a link in the page's text, from a link in
// „Im Text ansehen“ or from a card in the list; the list from the Glossar button or from „← Alle Begriffe“.
export type GlossarySource = 'link' | 'mark-context' | 'list' | 'button' | 'back';

// One view in the overlay, as glossary_views stores it (portal: api/schema.sql). A view ends when the student goes
// to another one, closes the overlay, leaves the page or hides the tab, so duration_s is time in front of it.
export interface GlossaryView {
    eventId: string;            // made here, so a view sent twice is stored once
    term: string | null;        // the term's slug; null for the list
    source: GlossarySource;
    searched: boolean;          // the search field held text (for a term from the list: when its card was picked)
    resumed: boolean;           // the tab came back with the overlay still open: the same view, counted again
    page: string;               // the page the overlay was opened on, '/learning/e1?page=2'
    openedAt: number;
    duration_s: number;
}

interface OpenView {
    owner: object;              // the dialog showing it; a dialog closing late can't end its successor's view
    term: string | null;
    source: GlossarySource;
    searched: boolean;
    resumed: boolean;
    page: string;
    openedAt: number;
}



// Which glossary terms students open, and for how long (Carlo, 2026-12-02). The views not yet confirmed by the
// server wait per student in localStorage, like the AttemptOutbox. Guests record nothing: none of theirs is sent.
// The search text is never kept (no free text), only whether there was one.
@Injectable({
    providedIn: 'root'
})
export class GlossaryViews {
    private static readonly MAX_UNSENT = 2000;   // a student who never gets online again: drop the oldest

    private readonly isBrowser: boolean;
    private current: OpenView | null = null;
    private paused: OpenView | null = null;      // the view a hidden tab ended, to go on when it comes back
    private loadedKey: string | null = null;
    private unsent: GlossaryView[] = [];


    constructor(
        @Inject(PLATFORM_ID) platformId: Object,
        private sessionService: Session,
        private router: Router
    ) {
        this.isBrowser = isPlatformBrowser(platformId);
        if (!this.isBrowser) return;
        // DataExport pauses before it saves, too, so the order of these listeners doesn't matter
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') this.pause();
            else this.resume();
        });
        window.addEventListener('pagehide', () => this.pause());
        window.addEventListener('pageshow', () => this.resume());
    }


    // A dialog shows a term (or the list, term null); ends the view shown before.
    start(owner: object, term: string | null, source: GlossarySource, searched: boolean): void {
        this.end(this.current?.owner ?? owner);
        this.paused = null;
        this.current = { owner, term, source, searched, resumed: false, page: this.router.url, openedAt: Date.now() };
    }


    // the search field got text while the list is shown
    searched(owner: object): void {
        if (this.current?.owner === owner) this.current.searched = true;
    }


    // The dialog's view ends (another view, or the dialog closes). Only the dialog's own.
    end(owner: object): void {
        if (this.paused?.owner === owner) this.paused = null;
        if (this.current?.owner !== owner) return;
        this.record(this.current);
        this.current = null;
    }


    // The tab is hidden or the page left: end the view now and go on with it if the tab comes back.
    pause(): void {
        if (!this.current) return;
        this.paused = this.current;
        this.record(this.current);
        this.current = null;
    }


    resume(): void {
        if (!this.paused || this.current || (this.isBrowser && document.visibilityState === 'hidden')) return;
        this.current = { ...this.paused, resumed: true, openedAt: Date.now() };
        this.paused = null;
    }


    getUnsent(): GlossaryView[] {
        this.load();
        return [...this.unsent];
    }


    markSent(sent: GlossaryView[]): void {
        this.load();
        const done = new Set(sent.map(v => v.eventId));
        this.unsent = this.unsent.filter(v => !done.has(v.eventId));
        this.save();
    }


    private record(view: OpenView): void {
        if (this.sessionService.isRogueUser()) return;
        this.load();
        const duration_s = Math.round(Math.max(0, Date.now() - view.openedAt) / 10) / 100;
        const { term, source, searched, resumed, page, openedAt } = view;
        this.unsent.push({ eventId: newId(), term, source, searched, resumed, page, openedAt, duration_s });
        if (this.unsent.length > GlossaryViews.MAX_UNSENT) this.unsent.splice(0, this.unsent.length - GlossaryViews.MAX_UNSENT);
        this.save();
    }


    private get storageKey(): string {
        return STORAGE_PREFIX + 'glossaryViews_' + (this.sessionService.sessionId() ?? 'unknown');
    }


    private load(): void {
        const key = this.storageKey;
        if (key === this.loadedKey) return;
        this.loadedKey = key;
        this.unsent = [];
        if (!this.isBrowser) return;
        try {
            const stored = JSON.parse(localStorage.getItem(key) ?? 'null');
            if (Array.isArray(stored)) this.unsent = stored;
        } catch { /* ignore corrupt data */ }
    }


    private save(): void {
        if (!this.isBrowser) return;
        try {
            localStorage.setItem(this.storageKey, JSON.stringify(this.unsent));
        } catch { /* storage full or blocked: the views still go out while the page stays open */ }
    }
}

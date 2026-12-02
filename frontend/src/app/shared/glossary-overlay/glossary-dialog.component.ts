import { Component, ElementRef, Inject, OnDestroy, ViewChild } from '@angular/core';
import { NgComponentOutlet } from '@angular/common';
import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { GLOSSARY_TERMS, GlossaryTerm, glossaryTerm } from '../../features/glossary/glossary-terms';
import { GlossarySource, GlossaryViews } from '../../core/services/glossary-views';



// The glossary as an overlay, with two views: the list of all terms (with search) and one term.
// Opened with a term from a link in the text, or with the list from the "Glossar" button; no routing either way.
// Every view (a term, or the list) is recorded with how it was reached and for how long (GlossaryViews).
@Component({
    selector: 'app-glossary-dialog',
    standalone: true,
    imports: [NgComponentOutlet],
    templateUrl: './glossary-dialog.component.html',
    styleUrl: './glossary-dialog.component.css',
})
export class GlossaryDialogComponent implements OnDestroy {
    readonly terms = GLOSSARY_TERMS;
    term: GlossaryTerm | null = null;
    missingSlug: string | null = null;
    search = '';

    @ViewChild('body') private body?: ElementRef<HTMLElement>;


    constructor(
        @Inject(DIALOG_DATA) data: { term: string | null; source?: GlossarySource },
        private dialogRef: DialogRef,
        private views: GlossaryViews
    ) {
        if (data.term) this.showTerm(data.term, data.source ?? 'link');
        else this.views.start(this, null, data.source ?? 'button', false);
    }


    get filteredTerms(): readonly GlossaryTerm[] {
        const q = this.search.trim().toLowerCase();
        if (!q) return this.terms;
        return this.terms.filter(t => t.title.toLowerCase().includes(q) || t.definition.toLowerCase().includes(q));
    }


    // source: a card in the list, unless the dialog was opened on this term
    showTerm(slug: string, source: GlossarySource = 'list'): void {
        this.views.start(this, slug, source, source === 'list' && this.hasSearch);
        this.term = glossaryTerm(slug) ?? null;
        this.missingSlug = this.term ? null : slug;
        this.scrollToTop();
    }


    showList(): void {
        this.views.start(this, null, 'back', this.hasSearch);
        this.term = null;
        this.missingSlug = null;
        this.scrollToTop();
    }


    onSearch(event: Event): void {
        this.search = (event.target as HTMLInputElement).value;
        if (this.hasSearch) this.views.searched(this);
    }


    close(): void {
        this.dialogRef.close();
    }


    // however it closes (✕, Esc, the backdrop, a page change, another term opened from the text)
    ngOnDestroy(): void {
        this.views.end(this);
    }


    private get hasSearch(): boolean {
        return this.search.trim() !== '';
    }


    private scrollToTop(): void {
        if (this.body) this.body.nativeElement.scrollTop = 0;
    }
}

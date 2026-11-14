'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Minus, Pencil, Plus, X } from 'lucide-react';

import { drawThumb } from '@/lib/flipreader/thumbs';
import type { ImageSource, PageItem } from '@/lib/flipreader/types';
import { documentToPages } from '@/lib/flipreader/docToBook';
import { pageToDocHtml } from '@/lib/flipreader/pageToDoc';
import { RichDocument, defaultMeta, type PageSettings } from '@/lib/editor/model/RichDocument';
import { StoryTextEditor, clearEditorDraft } from '@/components/Editor/StoryTextEditor';
import { MediconnectSpinner } from '@/components/ui/loaders/MediconnectSpinner';
import { CodeEdit } from './PageEditor';

/** the text of a page made from a code / text file (null for other pages) */
export const pageCode = (it: PageItem | undefined) => (it && it.type === 'image' && it.src.code ? it.src.code : null);

const ZOOM_MIN = 1;
const ZOOM_MAX = 4;
const ZOOM_STEP = 0.25;
/** the base drawing size (long side, CSS px); zoomed pages are drawn sharper, up to about 4096 device pixels */
const BASE_DRAW = 1100;

/** Book page width used when a PDF page is drawn again from its edited text. */
const PDF_EDIT_W = 1240;

/** A page whose content can be edited as a document right in the preview. */
interface DocEdit {
    itemId: string;
    slot: string;
    init: RichDocument;
    title: string;
    pageW: number;
    pageH: number;
    page?: PageSettings;
}

/**
 * A page of the book shown large (Space in the pages strip), in the same window as the Library preview. A page made
 * from a code / text file can be edited right here: its lines, with line numbers and colours; the page is drawn again
 * with the change (kept on Done, on going to another page and on closing). A page made from a document (the editor's
 * "Book" button), or a PDF page with text, opens in the document editor right here with "Edit page": only the page,
 * without toolbars; Save draws it again (a longer text adds pages after it). Other pages are shown as they are.
 */
export function PagePreview({ items, start, pageNo, onClose, onSaveCode, onSaveDoc }: { items: PageItem[]; start: number; pageNo: (it: PageItem) => number; onClose: () => void; onSaveCode: (it: PageItem, text: string) => void; /** a page edited as a document: replaced by these pages */ onSaveDoc?: (it: PageItem, srcs: ImageSource[]) => void }) {
    const [at, setAt] = useState(Math.max(0, Math.min(start, items.length - 1)));
    const it = items[at];
    const code = pageCode(it);
    const [draft, setDraft] = useState(code?.text ?? '');
    const draftRef = useRef(draft);
    draftRef.current = draft;

    // the text of this page as it was opened: saved only when it changed
    const flush = useCallback(() => {
        const c = pageCode(it);
        if (c && draftRef.current !== c.text) onSaveCode(it, draftRef.current);
    }, [it, onSaveCode]);
    const flushRef = useRef(flush);
    flushRef.current = flush;

    /** zoom of a drawn (PDF / picture) page: 1 = fit the window */
    const [zoom, setZoom] = useState(1);
    const zoomBy = (d: number) => setZoom((z) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round((z + d) / ZOOM_STEP) * ZOOM_STEP)));
    const zoomByRef = useRef(zoomBy);
    zoomByRef.current = zoomBy;

    const go = (d: -1 | 1) => {
        if (items.length < 2 || docEditRef.current) return;
        flush();
        const n = (at + d + items.length) % items.length;
        setZoom(1);
        setDocNote(null);
        setAt(n);
        setDraft(pageCode(items[n])?.text ?? '');
    };
    /** the page being edited as a document in this window (null = showing the page) */
    const [docEdit, setDocEdit] = useState<DocEdit | null>(null);
    const docEditRef = useRef(docEdit);
    docEditRef.current = docEdit;
    const docLatest = useRef<RichDocument | null>(null);
    const docWrapRef = useRef<HTMLDivElement>(null);
    const [docBusy, setDocBusy] = useState<'open' | 'save' | null>(null);
    const [docNote, setDocNote] = useState<string | null>(null);

    const startDocEdit = async () => {
        if (!it || docBusy) return;
        setDocNote(null);
        const slot = `book-page:${it.id}`;
        if (it.type === 'image' && it.src.doc) {
            const d = it.src.doc;
            const init = RichDocument.fromHtml(d.html, defaultMeta(d.title), d.page);
            docLatest.current = init;
            setDocEdit({ itemId: it.id, slot, init, title: d.title, pageW: it.src.width, pageH: it.src.height, page: d.page });
            return;
        }
        if (it.type !== 'pdf') return;
        setDocBusy('open');
        try {
            const html = await pageToDocHtml(it);
            if (!html) {
                setDocNote('This page has no text to edit (it is a picture or a scanned page).');
                return;
            }
            const c = canvasRef.current;
            const ratio = c && c.width ? c.height / c.width : 1.414;
            const title = `Page ${pageNo(it)}`;
            const init = RichDocument.fromHtml(html, defaultMeta(title));
            docLatest.current = init;
            setDocEdit({ itemId: it.id, slot, init, title, pageW: PDF_EDIT_W, pageH: Math.round(PDF_EDIT_W * ratio) });
        } catch {
            setDocNote('The text of this page could not be read.');
        } finally {
            setDocBusy(null);
        }
    };

    const cancelDocEdit = () => {
        const d = docEditRef.current;
        if (d) clearEditorDraft(d.slot);
        setDocEdit(null);
        setDocNote(null);
    };

    /** draws the edited document as the page again (and pages after it when it no longer fits) */
    const saveDocEdit = async (): Promise<void> => {
        const d = docEditRef.current;
        const pageEl = docWrapRef.current?.querySelector<HTMLElement>('.sr-page');
        if (!d || !pageEl || !it || it.id !== d.itemId) return;
        setDocBusy('save');
        setDocNote(null);
        try {
            await new Promise((r) => setTimeout(r, 220)); // the editor takes in the last keystrokes
            const latest = docLatest.current;
            const srcs = await documentToPages(pageEl, { title: d.title, pageW: d.pageW, pageH: d.pageH, background: latest?.page.background, page: latest?.page ?? d.page });
            onSaveDoc?.(it, srcs);
            clearEditorDraft(d.slot);
            setDocEdit(null);
            if (srcs.length > 1) setDocNote(`The text runs to ${srcs.length} pages: the other ${srcs.length === 2 ? 'page was' : `${srcs.length - 1} pages were`} added after this one.`);
        } catch (err) {
            setDocNote(err instanceof Error ? err.message : 'The page could not be drawn again.');
        } finally {
            setDocBusy(null);
        }
    };

    const close = () => {
        // a page being edited is saved first (the editor must still be on screen to draw it)
        if (docEditRef.current) {
            void saveDocEdit().then(() => onClose());
            return;
        }
        flush();
        onClose();
    };
    const closeRef = useRef(close);
    closeRef.current = close;
    const goRef = useRef(go);
    goRef.current = go;

    // Escape closes, ← / → step through the pages (not while typing in the text)
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const t = e.target as HTMLElement | null;
            const typing = !!t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable);
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopImmediatePropagation();
                if (!docEditRef.current) closeRef.current(); // while a page is edited, Escape never throws the work away
            } else if (!typing && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
                e.preventDefault();
                e.stopImmediatePropagation();
                goRef.current(e.key === 'ArrowLeft' ? -1 : 1);
            } else if (!typing && (e.key === '+' || e.key === '=' || e.key === '-' || e.key === '0')) {
                e.preventDefault();
                e.stopImmediatePropagation();
                if (e.key === '0') setZoom(1);
                else zoomByRef.current(e.key === '-' ? -ZOOM_STEP : ZOOM_STEP);
            } else if (!typing) e.stopImmediatePropagation(); // the book behind does not turn its pages
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, []);

    // any other page: drawn large, as it is (with what was put on it)
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const bodyRef = useRef<HTMLDivElement>(null);
    const [drawn, setDrawn] = useState(false);
    useEffect(() => {
        if (code || !canvasRef.current) return undefined;
        let cancelled = false;
        setDrawn(false);
        void drawThumb(it, canvasRef.current, BASE_DRAW, () => cancelled).then(() => !cancelled && setDrawn(true));
        return () => {
            cancelled = true;
        };
    }, [it, code]);

    // zoomed in: the page is drawn again, sharper (a moment after the zoom stops changing)
    useEffect(() => {
        if (code || zoom <= 1 || !canvasRef.current) return undefined;
        let cancelled = false;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const size = Math.min(BASE_DRAW * zoom, 4096 / dpr);
        const id = window.setTimeout(() => {
            if (canvasRef.current) void drawThumb(it, canvasRef.current, size, () => cancelled);
        }, 200);
        return () => {
            cancelled = true;
            window.clearTimeout(id);
        };
    }, [it, code, zoom]);

    // the size the page has when it fits the window; zooming multiplies it (the window then scrolls)
    const [fit, setFit] = useState<{ w: number; h: number } | null>(null);
    useEffect(() => {
        const body = bodyRef.current;
        const c = canvasRef.current;
        if (code || !body || !c || !drawn) return undefined;
        const measure = () => {
            const ratio = c.width && c.height ? c.height / c.width : 1.414;
            const bw = Math.max(1, body.clientWidth - 32);
            const bh = Math.max(1, body.clientHeight - 32);
            const w = Math.min(bw, bh / ratio);
            setFit({ w, h: w * ratio });
        };
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(body);
        return () => ro.disconnect();
    }, [code, drawn, it]);

    // Ctrl / Cmd + wheel (and a trackpad pinch) zooms the page
    useEffect(() => {
        const body = bodyRef.current;
        if (code || !body) return undefined;
        const onWheel = (e: WheelEvent) => {
            if (!e.ctrlKey && !e.metaKey) return;
            e.preventDefault();
            zoomByRef.current(e.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP);
        };
        body.addEventListener('wheel', onWheel, { passive: false });
        return () => body.removeEventListener('wheel', onWheel);
    }, [code]);
    const zoomed = !code && !docEdit && zoom > 1 && !!fit;
    /** a page that can be edited as a document: made from a document, or a PDF page (if it has text) */
    const canEditDoc = !!onSaveDoc && !code && !!it && ((it.type === 'image' && !!it.src.doc) || it.type === 'pdf');

    if (!it || typeof document === 'undefined') return null;
    const title = code ? `${code.name} · page ${pageNo(it)}` : `Page ${pageNo(it)}`;
    return createPortal(
        <div className="pe-preview-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
            <div className="ql" role="dialog" aria-modal="true" aria-label={`Preview: ${title}`}>
                <button type="button" className="ql-close" onClick={close} aria-label="Close preview" title="Close (Esc)">
                    <X size={26} strokeWidth={1.75} aria-hidden="true" />
                </button>
                <h2 className="ql-title" title={title}>
                    {title}
                </h2>
                <div className="ql-frame-box">
                    <div ref={bodyRef} className="ql-body" style={zoomed ? { display: 'block', overflow: 'auto' } : docEdit ? { display: 'block', overflow: 'hidden' } : undefined}>
                        {code ? (
                            <CodeEdit key={it.id} text={draft} name={code.name} firstLine={code.firstLine} onChange={setDraft} />
                        ) : (
                            <>
                                <canvas
                                    key={it.id}
                                    ref={canvasRef}
                                    className="ql-media"
                                    aria-label={title}
                                    hidden={!!docEdit}
                                    style={zoomed && fit ? { position: 'static', inset: 'auto', margin: '16px auto', width: fit.w * zoom, height: fit.h * zoom, maxWidth: 'none', maxHeight: 'none' } : undefined}
                                />
                                {docEdit && docEdit.itemId === it.id && (
                                    // the page's document, editable right here: only the page, no toolbars
                                    <div ref={docWrapRef} style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column' }}>
                                        <StoryTextEditor
                                            key={docEdit.slot}
                                            bare
                                            initial={docEdit.init}
                                            draftSlot={docEdit.slot}
                                            onChange={(d) => {
                                                docLatest.current = d;
                                            }}
                                            placeholder="Write this page…"
                                        />
                                    </div>
                                )}
                                {!drawn && !docEdit && (
                                    <span className="rd-page-loader" aria-hidden="true">
                                        <MediconnectSpinner label="Loading page" />
                                    </span>
                                )}
                            </>
                        )}
                    </div>
                </div>
                <div className="ql-foot">
                    {docNote && (
                        <p role="status" style={{ marginRight: 'auto', alignSelf: 'center', fontSize: 13, opacity: 0.75 }}>
                            {docNote}
                        </p>
                    )}
                    {items.length > 1 && !docEdit && (
                        <div className="ql-nav" role="group" aria-label="Pages">
                            <button type="button" className="ql-nav-btn" onClick={() => go(-1)} aria-label="Previous page" title="Previous (←)">
                                <ChevronLeft size={20} strokeWidth={1.75} aria-hidden="true" />
                            </button>
                            <span className="ql-nav-count">
                                {at + 1} / {items.length}
                            </span>
                            <button type="button" className="ql-nav-btn" onClick={() => go(1)} aria-label="Next page" title="Next (→)">
                                <ChevronRight size={20} strokeWidth={1.75} aria-hidden="true" />
                            </button>
                        </div>
                    )}
                    {!code && !docEdit && (
                        <div className="ql-nav" role="group" aria-label="Zoom" style={{ marginRight: docNote ? undefined : 'auto' }}>
                            <button type="button" className="ql-nav-btn" onClick={() => zoomBy(-ZOOM_STEP)} disabled={zoom <= ZOOM_MIN} aria-label="Zoom out" title="Zoom out (−)">
                                <Minus size={18} strokeWidth={1.75} aria-hidden="true" />
                            </button>
                            <button type="button" className="ql-nav-count" onClick={() => setZoom(1)} title="Fit to window (0)" aria-label={`Zoom ${Math.round(zoom * 100)}%, click to fit`} style={{ border: 0, background: 'transparent', cursor: 'pointer', font: 'inherit', color: 'inherit' }}>
                                {Math.round(zoom * 100)}%
                            </button>
                            <button type="button" className="ql-nav-btn" onClick={() => zoomBy(ZOOM_STEP)} disabled={zoom >= ZOOM_MAX} aria-label="Zoom in" title="Zoom in (+)">
                                <Plus size={18} strokeWidth={1.75} aria-hidden="true" />
                            </button>
                        </div>
                    )}
                    {canEditDoc && !docEdit && (
                        <button type="button" className="ql-action" style={{ marginRight: 10, display: 'inline-flex', alignItems: 'center', gap: 8 }} onClick={() => void startDocEdit()} disabled={!!docBusy}>
                            <Pencil size={16} strokeWidth={1.75} aria-hidden="true" /> {docBusy === 'open' ? 'Opening…' : 'Edit page'}
                        </button>
                    )}
                    {docEdit ? (
                        <>
                            <button type="button" className="ql-action" style={{ marginRight: 10 }} onClick={cancelDocEdit} disabled={!!docBusy}>
                                Cancel
                            </button>
                            <button type="button" className="ql-action" onClick={() => void saveDocEdit()} disabled={!!docBusy}>
                                {docBusy === 'save' ? 'Saving…' : 'Save'}
                            </button>
                        </>
                    ) : (
                        <button type="button" className="ql-action" onClick={close}>
                            {code && draft !== code.text ? 'Save' : 'Done'}
                        </button>
                    )}
                </div>
            </div>
        </div>,
        document.fullscreenElement ?? document.body
    );
}

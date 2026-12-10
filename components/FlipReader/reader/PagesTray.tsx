'use client';

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowRight, Copy, CornerDownRight, Minus, Plus, Rows3, FilePlus2, ImagePlus, Layers, SlidersHorizontal, Trash2, Wand2, X } from 'lucide-react';

import LiquidGlass from '@/components/FlipReader/ui/LiquidGlass';
import { ACCEPT_PAGES } from '@/lib/flipreader/loaders';
import { drawThumb } from '@/lib/flipreader/thumbs';
import type { ImageSource, PageItem, PagesDoc } from '@/lib/flipreader/types';
import { PagePreview } from './PagePreview';

export type InsertMode = 'before' | 'after' | 'end';

const PAGE_MIME = 'application/x-pacewise-page';

interface Props {
    doc: PagesDoc;
    selected: number;
    onSelect: (i: number) => void;
    insertMode: InsertMode;
    onInsertMode: (m: InsertMode) => void;
    onAddFiles: (files: File[]) => void;
    /** several files at once: they open in the drop box, to be put in order before they are added */
    onStage?: (files: File[]) => void;
    /** a white page, put where "Before / After page / At the end" says */
    onAddBlank?: () => void;
    onEdit: () => void;
    onAnnotate: () => void;
    onConvert: () => void;
    onDuplicate: () => void;
    onMove: (dir: -1 | 1) => void;
    /** drag a page to any place in the strip: the page at `from` goes to position `to` */
    onReorder?: (from: number, to: number) => void;
    onDelete: () => void;
    /** delete several pages at once (pages picked together, or dragged out of the strip) */
    onDeleteMany?: (indices: number[]) => void;
    /** the chosen pages moved to just after page `after` (1-based; 0 = the beginning) */
    onMoveMany?: (indices: number[], after: number) => void;
    /** a code / text page edited in the preview: drawn again with this text */
    onSaveCode?: (index: number, text: string) => void;
    /** a page edited as a document in the preview: replaced by these pages */
    onSaveDoc?: (index: number, srcs: ImageSource[]) => void;
    onUndo: () => void;
    /** pages shown across behind the tray, and whether that is the fitted size; − / + change it (null: fit) */
    stripN?: number;
    stripFit?: boolean;
    onStripN?: (n: number | null) => void;
    canUndo: boolean;
    onExport: () => void;
    exporting: { done: number; total: number } | null;
    onClose: () => void;
}

/** A small picture of a page, drawn only once it scrolls into view. */
/** "Move to…": a larger picture of the page the chosen pages will go after */
function MoveTarget({ item }: { item: PageItem }) {
    const ref = useRef<HTMLCanvasElement>(null);
    const [ready, setReady] = useState(false);
    useEffect(() => {
        const el = ref.current;
        if (!el) return undefined;
        let cancelled = false;
        setReady(false);
        void drawThumb(item, el, 520, () => cancelled).then(() => !cancelled && setReady(true));
        return () => {
            cancelled = true;
        };
    }, [item]);
    return <canvas ref={ref} className="rd-move-canvas" data-ready={ready || undefined} aria-hidden="true" />;
}

function Thumb({ item }: { item: PageItem }) {
    const ref = useRef<HTMLCanvasElement>(null);
    const [seen, setSeen] = useState(false);

    useEffect(() => {
        const el = ref.current;
        if (!el) return undefined;
        const io = new IntersectionObserver(
            ([entry]) => {
                if (entry.isIntersecting) {
                    setSeen(true);
                    io.disconnect();
                }
            },
            { rootMargin: '240px' }
        );
        io.observe(el);
        return () => io.disconnect();
    }, []);

    const edit = item.type === 'image' ? item.edit : null;
    useEffect(() => {
        if (!seen || !ref.current) return undefined;
        let cancelled = false;
        void drawThumb(item, ref.current, 110, () => cancelled);
        return () => {
            cancelled = true;
        };
    }, [seen, item.id, item.src, edit]); // eslint-disable-line react-hooks/exhaustive-deps

    return <canvas ref={ref} className="rd-thumb-canvas" aria-hidden="true" />;
}

/** The pages of the book as a strip: choose a page, then add, edit, move, duplicate or delete it. */
export function PagesTray(p: Props) {
    /** dragging a page thumbnail to a new place */
    const [dragFrom, setDragFrom] = useState<number | null>(null);
    const [dropAt, setDropAt] = useState<{ i: number; side: 'before' | 'after' } | null>(null);
    const fileRef = useRef<HTMLInputElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const trayRef = useRef<HTMLDivElement>(null);
    const item = p.doc.items[p.selected] as PageItem | undefined;
    const count = p.doc.items.length;

    /** pages picked together: drag a box over them, or Cmd / Ctrl / Shift + click (by page id) */
    const [picked, setPicked] = useState<string[]>([]);
    const pickedIdx = p.doc.items.map((it, i) => (picked.includes(it.id) ? i : -1)).filter((i) => i >= 0);
    const anchor = useRef<number | null>(null);
    const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
    const boxBase = useRef<string[]>([]);
    const startBox = (e: React.PointerEvent<HTMLDivElement>) => {
        // from the empty space around the pages, or the space above them (the header), never from a control
        if (e.button !== 0 || (e.target as HTMLElement).closest('.rd-thumb, button, input, label, a, .rd-zoomer')) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        boxBase.current = e.shiftKey || e.metaKey || e.ctrlKey ? picked : [];
        setBox({ x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY });
        if (!boxBase.current.length) setPicked([]);
    };
    const moveBox = (e: React.PointerEvent<HTMLDivElement>) => {
        if (!box) return;
        const b = { ...box, x1: e.clientX, y1: e.clientY };
        setBox(b);
        const l = Math.min(b.x0, b.x1);
        const r = Math.max(b.x0, b.x1);
        const t = Math.min(b.y0, b.y1);
        const btm = Math.max(b.y0, b.y1);
        const hit: string[] = [];
        listRef.current?.querySelectorAll<HTMLElement>('.rd-thumb').forEach((el, i) => {
            const rc = el.getBoundingClientRect();
            if (rc.right > l && rc.left < r && rc.bottom > t && rc.top < btm && p.doc.items[i]) hit.push(p.doc.items[i].id);
        });
        setPicked(Array.from(new Set([...boxBase.current, ...hit])));
        // near (or past) the strip's ends, it scrolls on — faster the further out — so pages further along can be reached
        const s = listRef.current;
        if (s) {
            const sr = s.getBoundingClientRect();
            const edge = 40;
            if (e.clientX > sr.right - edge) s.scrollLeft += Math.min(28, 4 + (e.clientX - (sr.right - edge)) / 3);
            else if (e.clientX < sr.left + edge) s.scrollLeft -= Math.min(28, 4 + (sr.left + edge - e.clientX) / 3);
        }
    };
    const endBox = () => setBox(null);

    /** the pages a drag carries: all picked pages when the dragged one is among them, else just that one */
    const dragSet = (from: number) => (pickedIdx.includes(from) && pickedIdx.length > 1 ? pickedIdx : [from]);
    /** a dragged page is over the page outside the strip: let go there to delete it */
    const [outside, setOutside] = useState(false);
    useEffect(() => {
        if (dragFrom === null) return undefined;
        const isOut = (e: DragEvent) => {
            const r = trayRef.current?.getBoundingClientRect();
            return !!r && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom);
        };
        const onOver = (e: DragEvent) => {
            if (!e.dataTransfer?.types.includes(PAGE_MIME)) return;
            const out = isOut(e);
            setOutside(out);
            if (out) {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
            }
        };
        const onDropOut = (e: DragEvent) => {
            if (!e.dataTransfer?.types.includes(PAGE_MIME) || !isOut(e)) return;
            e.preventDefault();
            e.stopPropagation();
            const gone = dragSet(dragFrom);
            setDragFrom(null);
            setDropAt(null);
            setOutside(false);
            setPicked([]);
            if (gone.length > 1 && p.onDeleteMany) p.onDeleteMany(gone);
            else if (gone.length === 1) {
                if (p.onDeleteMany) p.onDeleteMany(gone);
                else if (gone[0] === p.selected) p.onDelete();
            }
        };
        window.addEventListener('dragover', onOver, true);
        window.addEventListener('drop', onDropOut, true);
        return () => {
            window.removeEventListener('dragover', onOver, true);
            window.removeEventListener('drop', onDropOut, true);
            setOutside(false);
        };
    }, [dragFrom, picked, p.doc.items]); // eslint-disable-line react-hooks/exhaustive-deps
    const deleteCount = pickedIdx.length > 1 ? pickedIdx.length : 1;

    /** "Move to…": the chosen pages (or the selected one) go right after the page number typed */
    const [moveAsk, setMoveAsk] = useState(false);
    const [moveTo, setMoveTo] = useState('');
    const moveInput = useRef<HTMLInputElement>(null);
    const moveBtn = useRef<HTMLButtonElement>(null);
    /** the box floats above the tray (outside it, so nothing clips it), over its button */
    const [movePos, setMovePos] = useState<{ left: number; bottom: number } | null>(null);
    useLayoutEffect(() => {
        if (!moveAsk) return undefined;
        const place = () => {
            const r = moveBtn.current?.getBoundingClientRect();
            if (!r) return;
            const width = Math.min(moveSizeRef.current.w, window.innerWidth - 16);
            setMovePos({ left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)), bottom: window.innerHeight - r.top + 10 });
        };
        place();
        window.addEventListener('resize', place);
        window.addEventListener('scroll', place, true);
        return () => {
            window.removeEventListener('resize', place);
            window.removeEventListener('scroll', place, true);
        };
    }, [moveAsk]);
    /** the box can be resized (width, and the page preview's height) from its top-right corner; remembered */
    const MOVE_DEFAULT = { w: 555, h: 583 };
    const [moveSize, setMoveSize] = useState<{ w: number; h: number }>(() => {
        try {
            const v = JSON.parse(localStorage.getItem('reader.moveBox') || 'null') as { w?: number; h?: number } | null;
            if (v && typeof v.w === 'number' && typeof v.h === 'number') return { w: v.w, h: v.h };
        } catch {
            /* nothing saved */
        }
        return MOVE_DEFAULT;
    });
    const moveSizeRef = useRef(moveSize);
    moveSizeRef.current = moveSize;
    const saveMoveSize = (v: { w: number; h: number } | null) => {
        const next = v ?? MOVE_DEFAULT;
        setMoveSize(next);
        try {
            if (v) localStorage.setItem('reader.moveBox', JSON.stringify(v));
            else localStorage.removeItem('reader.moveBox');
        } catch {
            /* private mode */
        }
    };
    const moveW = Math.max(300, Math.min(moveSize.w, typeof window === 'undefined' ? moveSize.w : window.innerWidth - 16 - (movePos?.left ?? 8) + 8));
    const moveH = Math.max(140, Math.min(moveSize.h, typeof window === 'undefined' ? moveSize.h : window.innerHeight * 0.7));
    const startMoveResize = (e: React.PointerEvent<HTMLElement>) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        const x0 = e.clientX;
        const y0 = e.clientY;
        const s0 = { w: moveW, h: moveH };
        const onMove = (ev: PointerEvent) => {
            // the box grows from its bottom-left: right makes it wider, up makes the preview taller
            setMoveSize({ w: Math.max(300, Math.min(900, s0.w + ev.clientX - x0)), h: Math.max(140, Math.min(window.innerHeight * 0.7, s0.h - (ev.clientY - y0))) });
        };
        const onUp = () => {
            el.removeEventListener('pointermove', onMove);
            el.removeEventListener('pointerup', onUp);
            el.removeEventListener('pointercancel', onUp);
            saveMoveSize(moveSizeRef.current);
        };
        el.addEventListener('pointermove', onMove);
        el.addEventListener('pointerup', onUp);
        el.addEventListener('pointercancel', onUp);
    };
    /** the box can be dragged anywhere by its empty parts (kept while the tray is open) */
    const [moveOff, setMoveOff] = useState({ x: 0, y: 0 });
    const startMoveDrag = (e: React.PointerEvent<HTMLFormElement>) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest('input, button, label, .rd-move-resize')) return;
        e.preventDefault();
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        const x0 = e.clientX;
        const y0 = e.clientY;
        const o0 = moveOff;
        const r0 = el.getBoundingClientRect();
        const onMove = (ev: PointerEvent) => {
            // keep the whole box on screen
            const dx = Math.max(8 - r0.left, Math.min(window.innerWidth - 8 - r0.right, ev.clientX - x0));
            const dy = Math.max(8 - r0.top, Math.min(window.innerHeight - 8 - r0.bottom, ev.clientY - y0));
            setMoveOff({ x: o0.x + dx, y: o0.y + dy });
        };
        const onUp = () => {
            el.removeEventListener('pointermove', onMove);
            el.removeEventListener('pointerup', onUp);
            el.removeEventListener('pointercancel', onUp);
            el.removeAttribute('data-dragging');
        };
        el.setAttribute('data-dragging', '');
        el.addEventListener('pointermove', onMove);
        el.addEventListener('pointerup', onUp);
        el.addEventListener('pointercancel', onUp);
    };
    // a click outside the box (and its button) closes it
    const movePop = useRef<HTMLFormElement>(null);
    useEffect(() => {
        if (!moveAsk) return undefined;
        const onDown = (e: PointerEvent) => {
            const t = e.target as Node;
            if (movePop.current?.contains(t) || moveBtn.current?.contains(t)) return;
            setMoveAsk(false);
        };
        document.addEventListener('pointerdown', onDown, true);
        return () => document.removeEventListener('pointerdown', onDown, true);
    }, [moveAsk]);
    const moveSet = pickedIdx.length > 1 ? pickedIdx : item ? [p.selected] : [];
    const moveN = Number(moveTo);
    const moveOk = moveTo.trim() !== '' && Number.isInteger(moveN) && moveN >= 0 && moveN <= count;
    const openMove = () => {
        setMoveTo('');
        setMoveAsk(true);
        requestAnimationFrame(() => moveInput.current?.focus());
    };
    const doMove = () => {
        if (!moveOk || !moveSet.length || !p.onMoveMany) return;
        p.onMoveMany(moveSet, moveN);
        setMoveAsk(false);
    };

    /** Space: the selected page (or all picked pages) shown large, a code / text page editable there */
    const [previewIds, setPreviewIds] = useState<string[] | null>(null);
    /** how the last page was pressed: on a tablet / phone (no Space key) a tap on a page opens its preview */
    const lastPointer = useRef<string>('mouse');
    const spaceRef = useRef<(e: KeyboardEvent) => void>(() => undefined);
    spaceRef.current = (e) => {
        if (e.key !== ' ' || e.repeat || previewIds || e.ctrlKey || e.metaKey || e.altKey) return;
        const t = e.target as HTMLElement | null;
        if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
        if (document.querySelector('.rd-ied, .pe-preview-backdrop')) return; // the page editor or another preview is open
        const ids = pickedIdx.length > 1 ? pickedIdx.map((i) => p.doc.items[i].id) : item ? [item.id] : [];
        if (!ids.length) return;
        e.preventDefault();
        e.stopImmediatePropagation(); // not the book's own Space (turning the page)
        setPreviewIds(ids);
    };
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => spaceRef.current(e);
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, []);
    const previewItems = previewIds ? (previewIds.map((id) => p.doc.items.find((x) => x.id === id)).filter(Boolean) as PageItem[]) : [];


    useEffect(() => {
        // the strip follows the chosen page only when it is out of view (like Finder / Photos): no re-centring on
        // every choice, and only the strip scrolls (never the reader around it)
        const strip = listRef.current;
        const el = strip?.querySelector<HTMLElement>('[aria-selected="true"]');
        if (!strip || !el) return;
        const sr = strip.getBoundingClientRect();
        const er = el.getBoundingClientRect();
        const margin = 16;
        if (er.left < sr.left + margin) strip.scrollBy({ left: er.left - sr.left - margin, behavior: 'smooth' });
        else if (er.right > sr.right - margin) strip.scrollBy({ left: er.right - sr.right + margin, behavior: 'smooth' });
    }, [p.selected, count]);

    return (
        <div
            ref={trayRef}
            className="rd-tray"
            role="dialog"
            aria-label="Pages"
            data-dropout={outside || undefined}
            onDrop={(e) => {
                // several files dropped anywhere on the strip: into the drop box, to be put in order first
                const files = Array.from(e.dataTransfer.files ?? []);
                if (files.length < 2 || !p.onStage) return;
                e.preventDefault();
                e.stopPropagation();
                p.onStage(files);
            }}
        >
            <LiquidGlass width="100%" height="auto" radius={28} blur={6}>
                <div className="rd-tray-body">
                    <div className="rd-tray-head" onPointerDown={startBox} onPointerMove={moveBox} onPointerUp={endBox} onPointerCancel={endBox}>
                        <h2>
                            Pages <span>{count}</span>
                            {dragFrom !== null && <span className="rd-tray-hint">{outside ? `Let go to delete ${dragSet(dragFrom).length > 1 ? `${dragSet(dragFrom).length} pages` : 'the page'}` : 'Drop outside to delete'}</span>}
                            {dragFrom === null && pickedIdx.length > 1 && <span className="rd-tray-hint">{pickedIdx.length} selected</span>}
                        </h2>
                        <div className="rd-tray-actions">
                            {p.onStripN && p.stripN !== undefined && (
                                <div className="rd-zoomer" role="group" aria-label="Pages in view behind the tray">
                                    <button type="button" onClick={() => p.onStripN?.(p.stripN! - 1)} disabled={p.stripN <= 1} aria-label="Fewer, larger pages" title="Fewer, larger pages">
                                        <Minus size={14} strokeWidth={2.25} aria-hidden="true" />
                                    </button>
                                    <button
                                        type="button"
                                        className="rd-zoomer-n"
                                        onClick={() => p.onStripN?.(null)}
                                        title={p.stripFit ? 'Pages in view (fitted to the height)' : 'Click to fit the pages to the height again'}
                                        aria-label={`${p.stripN} pages in view${p.stripFit ? ', fitted' : '. Fit to height'}`}
                                    >
                                        <Rows3 size={13} strokeWidth={2} aria-hidden="true" style={{ transform: 'rotate(90deg)' }} />
                                        {p.stripN}
                                    </button>
                                    <button type="button" onClick={() => p.onStripN?.(p.stripN! + 1)} disabled={p.stripN >= 12} aria-label="More, smaller pages" title="More, smaller pages">
                                        <Plus size={14} strokeWidth={2.25} aria-hidden="true" />
                                    </button>
                                </div>
                            )}
                            <button type="button" className="rd-btn rd-wide" onClick={p.onUndo} disabled={!p.canUndo} aria-label="Undo the last change to the pages">
                                Undo
                            </button>
                            <button type="button" className="rd-btn rd-wide rd-accent" onClick={p.onExport} disabled={!!p.exporting || count === 0} aria-label="Download all pages as one PDF">
                                {p.exporting ? `Building ${p.exporting.done}/${p.exporting.total}` : 'Download PDF'}
                            </button>
                            <button type="button" className="rd-btn" onClick={p.onClose} aria-label="Close pages" title="Close">
                                <X size={18} strokeWidth={1.75} aria-hidden="true" />
                            </button>
                        </div>
                    </div>

                    <div ref={listRef} className="rd-strip" role="listbox" aria-label="Pages of the book" aria-multiselectable="true" onPointerDown={startBox} onPointerMove={moveBox} onPointerUp={endBox} onPointerCancel={endBox}>
                        {count === 0 && <p className="rd-empty">No pages left. Add images or PDFs below.</p>}
                        {p.doc.items.map((it, i) => (
                            <button
                                key={it.id}
                                type="button"
                                role="option"
                                aria-selected={i === p.selected}
                                className="rd-thumb"
                                data-drop={dropAt && dropAt.i === i ? dropAt.side : undefined}
                                data-dragging={(dragFrom !== null && dragSet(dragFrom).includes(i)) || undefined}
                                data-picked={(pickedIdx.length > 1 && pickedIdx.includes(i)) || undefined}
                                draggable={!!p.onReorder}
                                onDragStart={(e) => {
                                    setDragFrom(i);
                                    e.dataTransfer.effectAllowed = 'move';
                                    e.dataTransfer.setData(PAGE_MIME, String(i));
                                }}
                                onDragOver={(e) => {
                                    if (dragFrom === null) return;
                                    e.preventDefault();
                                    e.stopPropagation();
                                    const r = e.currentTarget.getBoundingClientRect();
                                    const side = e.clientX < r.left + r.width / 2 ? 'before' : 'after';
                                    if (!dropAt || dropAt.i !== i || dropAt.side !== side) setDropAt({ i, side });
                                }}
                                onDrop={(e) => {
                                    if (dragFrom === null) return;
                                    e.preventDefault();
                                    e.stopPropagation();
                                    const r = e.currentTarget.getBoundingClientRect();
                                    let to = e.clientX < r.left + r.width / 2 ? i : i + 1;
                                    if (dragFrom < to) to -= 1; // the dragged page leaves its old place first
                                    if (to !== dragFrom) p.onReorder?.(dragFrom, to);
                                    setDragFrom(null);
                                    setDropAt(null);
                                }}
                                onDragEnd={() => {
                                    setDragFrom(null);
                                    setDropAt(null);
                                }}
                                onPointerDown={(e) => {
                                    lastPointer.current = e.pointerType;
                                }}
                                onClick={(e) => {
                                    if (e.metaKey || e.ctrlKey) {
                                        // Cmd / Ctrl + click: add or take out this page (the one you clicked stays current)
                                        const base = picked.length ? picked : item ? [item.id] : [];
                                        setPicked(base.includes(it.id) ? base.filter((x) => x !== it.id) : [...base, it.id]);
                                    } else if (e.shiftKey) {
                                        // Shift + click: every page from the last one clicked to this one
                                        const a = anchor.current ?? p.selected;
                                        setPicked(p.doc.items.slice(Math.min(a, i), Math.max(a, i) + 1).map((x) => x.id));
                                    } else {
                                        setPicked([]);
                                        anchor.current = i;
                                        if (lastPointer.current === 'touch' || lastPointer.current === 'pen') setPreviewIds([it.id]);
                                    }
                                    p.onSelect(i);
                                }}
                                aria-label={`Page ${i + 1}, ${it.type === 'image' ? 'image' : 'PDF page'}`}
                            >
                                <Thumb item={it} />
                                <span className="rd-thumb-no">{i + 1}</span>
                                {it.type === 'image' && <span className="rd-thumb-tag">img</span>}
                                {it.overlays.length > 0 && <span className="rd-thumb-ovl" title="Pictures or text added on this page">+{it.overlays.length}</span>}
                            </button>
                        ))}
                    </div>

                    <div className="rd-tray-tools" role="toolbar" aria-label="Selected page">
                        <button type="button" className="rd-btn rd-wide rd-accent" onClick={p.onAnnotate} disabled={!item} title="Place pictures and text on this page, and move, resize or turn them">
                            <Layers size={15} strokeWidth={1.9} aria-hidden="true" /> Add to page
                        </button>
                        <button type="button" className="rd-btn rd-wide" onClick={p.onEdit} disabled={item?.type !== 'image'} title="Crop, rotate, adjust colours">
                            <SlidersHorizontal size={15} strokeWidth={1.9} aria-hidden="true" /> Edit image
                        </button>
                        {item?.type === 'pdf' && (
                            <button type="button" className="rd-btn rd-wide" onClick={p.onConvert} title="Turn this PDF page into a picture you can crop and adjust (its text is no longer searchable)">
                                <Wand2 size={15} strokeWidth={1.9} aria-hidden="true" /> Make editable
                            </button>
                        )}
                        <span className="rd-tsep" aria-hidden="true" />
                        <button type="button" className="rd-btn rd-wide" onClick={() => p.onMove(-1)} disabled={!item || p.selected === 0} aria-label="Move page earlier">
                            <ArrowLeft size={15} strokeWidth={1.9} aria-hidden="true" /> Move
                        </button>
                        <button type="button" className="rd-btn rd-wide" onClick={() => p.onMove(1)} disabled={!item || p.selected >= count - 1} aria-label="Move page later">
                            Move <ArrowRight size={15} strokeWidth={1.9} aria-hidden="true" />
                        </button>
                        {p.onMoveMany && (
                            <span className="rd-move">
                                <button
                                    ref={moveBtn}
                                    type="button"
                                    className="rd-btn rd-wide"
                                    onClick={() => (moveAsk ? setMoveAsk(false) : openMove())}
                                    disabled={!moveSet.length || count < 2}
                                    aria-expanded={moveAsk}
                                    aria-haspopup="dialog"
                                    title="Move the chosen pages to right after a page number"
                                >
                                    <CornerDownRight size={15} strokeWidth={1.9} aria-hidden="true" /> {moveSet.length > 1 ? `Move ${moveSet.length} to…` : 'Move to…'}
                                </button>
                                {moveAsk && movePos && createPortal(
                                    <form
                                        ref={movePop}
                                        onPointerDown={startMoveDrag}
                                        style={{ left: movePos.left + moveOff.x, bottom: movePos.bottom - moveOff.y, width: moveW, ['--move-thumb-h' as string]: `${moveH}px` }}
                                        className="rd-move-pop"
                                        role="dialog"
                                        aria-label="Move pages"
                                        onSubmit={(e) => {
                                            e.preventDefault();
                                            doMove();
                                        }}
                                        onKeyDown={(e) => {
                                            e.stopPropagation();
                                            if (e.key === 'Escape') {
                                                e.preventDefault();
                                                setMoveAsk(false);
                                            }
                                        }}
                                    >
                                        <span
                                            className="rd-move-resize"
                                            role="separator"
                                            aria-label="Resize"
                                            title="Drag to resize · double-click to reset"
                                            onPointerDown={startMoveResize}
                                            onDoubleClick={() => saveMoveSize(null)}
                                        />
                                        {moveOk && (
                                            <div className="rd-move-prev" aria-live="polite">
                                                {moveN >= 1 ? (
                                                    <>
                                                        <span className="rd-move-thumb">
                                                            <MoveTarget item={p.doc.items[moveN - 1]} />
                                                            <span className="rd-move-no">{moveN}</span>
                                                        </span>
                                                    </>
                                                ) : (
                                                    <span className="rd-move-what">
                                                        <strong>At the very beginning</strong>
                                                        <small>{moveSet.length > 1 ? `${moveSet.length} pages become the first pages` : `Page ${p.selected + 1} becomes the first page`}</small>
                                                    </span>
                                                )}
                                            </div>
                                        )}
                                        <label className="rd-move-row">
                                            <span>{moveSet.length > 1 ? `Move ${moveSet.length} pages after page` : `Move page ${p.selected + 1} after page`}</span>
                                            <span className="rd-move-num">
                                                <button
                                                    className="rd-move-stepbtn"
                                                    type="button"
                                                    tabIndex={-1}
                                                    aria-label="Previous page number"
                                                    disabled={moveTo === '' || moveN <= 0}
                                                    onClick={() => {
                                                        setMoveTo(String(Math.max(0, Math.ceil(moveN) - 1)));
                                                        moveInput.current?.focus();
                                                    }}
                                                >
                                                    <Minus size={14} strokeWidth={2.25} aria-hidden="true" />
                                                </button>
                                            <input
                                                ref={moveInput}
                                                type="number"
                                                inputMode="numeric"
                                                min={0}
                                                max={count}
                                                value={moveTo}
                                                onChange={(e) => setMoveTo(e.target.value)}
                                                placeholder={`0–${count}`}
                                                aria-label="Page number to move after"
                                            />
                                                <button
                                                    className="rd-move-stepbtn"
                                                    type="button"
                                                    tabIndex={-1}
                                                    aria-label="Next page number"
                                                    disabled={moveTo !== '' && moveN >= count}
                                                    onClick={() => {
                                                        setMoveTo(String(moveTo === '' || !Number.isFinite(moveN) ? 1 : Math.min(count, Math.floor(moveN) + 1)));
                                                        moveInput.current?.focus();
                                                    }}
                                                >
                                                    <Plus size={14} strokeWidth={2.25} aria-hidden="true" />
                                                </button>
                                            </span>
                                        </label>
                                        <p className="rd-move-hint">{moveTo && !moveOk ? `Type a page number from 0 to ${count}.` : '0 puts them at the very beginning.'}</p>
                                        <div className="rd-move-cta">
                                            <button type="button" className="rd-btn rd-wide" onClick={() => setMoveAsk(false)}>
                                                Cancel
                                            </button>
                                            <button type="submit" className="rd-btn rd-wide rd-accent" disabled={!moveOk}>
                                                Move
                                            </button>
                                        </div>
                                    </form>,
                                    (moveBtn.current?.closest('.reader') as HTMLElement | null) ?? document.body
                                )}
                            </span>
                        )}
                        <span className="rd-tsep" aria-hidden="true" />
                        <button type="button" className="rd-btn rd-wide" onClick={p.onDuplicate} disabled={!item}>
                            <Copy size={15} strokeWidth={1.9} aria-hidden="true" /> Duplicate
                        </button>
                        <button
                            type="button"
                            className="rd-btn rd-wide rd-danger"
                            onClick={() => {
                                if (pickedIdx.length > 1 && p.onDeleteMany) {
                                    p.onDeleteMany(pickedIdx);
                                    setPicked([]);
                                } else p.onDelete();
                            }}
                            disabled={!item}
                            aria-label={deleteCount > 1 ? `Delete ${deleteCount} pages` : 'Delete this page'}
                        >
                            <Trash2 size={15} strokeWidth={1.9} aria-hidden="true" /> {deleteCount > 1 ? `Delete ${deleteCount}` : 'Delete'}
                        </button>
                        <button
                            type="button"
                            className="rd-btn rd-wide rd-danger"
                            onClick={() => {
                                if (!p.onDeleteMany || count === 0) return;
                                if (!window.confirm(`Delete all ${count} page${count === 1 ? '' : 's'}? You can undo this.`)) return;
                                p.onDeleteMany(p.doc.items.map((_, i) => i));
                                setPicked([]);
                            }}
                            disabled={count === 0 || !p.onDeleteMany}
                            aria-label="Delete all pages"
                            title="Delete every page (Undo brings them back)"
                        >
                            Delete all
                        </button>
                    </div>

                    <div className="rd-tray-add">
                        <span className="rd-label">Add images, PDFs or code</span>
                        <div className="rd-seg" role="radiogroup" aria-label="Where to add">
                            {(['before', 'after', 'end'] as const).map((m) => (
                                <button key={m} type="button" role="radio" aria-checked={p.insertMode === m} data-on={p.insertMode === m} className="rd-btn rd-wide" onClick={() => p.onInsertMode(m)} disabled={m !== 'end' && count === 0}>
                                    {m === 'before' ? 'Before page' : m === 'after' ? 'After page' : 'At the end'}
                                </button>
                            ))}
                        </div>
                        <span className="rd-tsep" aria-hidden="true" />
                        <button type="button" className="rd-btn rd-wide rd-accent" onClick={() => fileRef.current?.click()}>
                            <ImagePlus size={15} strokeWidth={1.9} aria-hidden="true" /> Choose files…
                        </button>
                        {p.onAddBlank && (
                            <button type="button" className="rd-btn rd-wide" onClick={p.onAddBlank} title="Add a blank white page">
                                <FilePlus2 size={15} strokeWidth={1.9} aria-hidden="true" /> Blank page
                            </button>
                        )}
                        <input
                            ref={fileRef}
                            type="file"
                            multiple
                            accept={ACCEPT_PAGES}
                            hidden
                            onChange={(e) => {
                                const files = Array.from(e.target.files ?? []);
                                e.target.value = '';
                                if (files.length > 1 && p.onStage) p.onStage(files);
                                else if (files.length) p.onAddFiles(files);
                            }}
                        />
                    </div>
                </div>
            </LiquidGlass>
            {previewIds && previewItems.length > 0 && (
                <PagePreview
                    items={previewItems}
                    start={Math.max(0, previewItems.findIndex((x) => x.id === item?.id))}
                    pageNo={(x) => p.doc.items.findIndex((y) => y.id === x.id) + 1}
                    onClose={() => setPreviewIds(null)}
                    onSaveDoc={(x, srcs) => {
                        const i = p.doc.items.findIndex((y) => y.id === x.id);
                        if (i >= 0) p.onSaveDoc?.(i, srcs);
                    }}
                    onSaveCode={(x, text) => {
                        const i = p.doc.items.findIndex((y) => y.id === x.id);
                        if (i >= 0) p.onSaveCode?.(i, text);
                    }}
                />
            )}
            {box && (
                <div
                    className="rd-tray-box"
                    aria-hidden="true"
                    style={{ left: Math.min(box.x0, box.x1) - (trayRef.current?.getBoundingClientRect().left ?? 0), top: Math.min(box.y0, box.y1) - (trayRef.current?.getBoundingClientRect().top ?? 0), width: Math.abs(box.x1 - box.x0), height: Math.abs(box.y1 - box.y0) }}
                />
            )}
        </div>
    );
}

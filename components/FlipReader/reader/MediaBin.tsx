'use client';

import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { MediconnectSpinner } from '@/components/ui/loaders/MediconnectSpinner';
import { ArrowDownAZ, FileCode2, FileText, Image as ImageIcon, Plus, Upload, X } from 'lucide-react';

// the same files the pages strip accepts
import { ACCEPT_PAGES as ACCEPT, openPdfSource } from '@/lib/flipreader/loaders';

const BIN_MIME = 'application/x-pacewise-bin';

interface Staged {
    id: string;
    file: File;
    /** a picture of an image file, while it is in the box */
    url: string | null;
}

export interface MediaBinHandle {
    /** puts files in the box (after the ones already there) */
    add: (files: File[]) => void;
}

interface Props {
    /** the files the box opens with */
    initial: File[];
    /** the box closes: after Insert, Clear, Cancel / Escape, or when its last file is removed */
    onClose: () => void;
    /** where the files will go: "Before page", "After page" or "At the end" */
    where: string;
    onInsert: (files: File[]) => void;
}

let seq = 0;
const kindOf = (f: File): 'pdf' | 'image' | 'code' => {
    const n = f.name.toLowerCase();
    if (f.type === 'application/pdf' || n.endsWith('.pdf')) return 'pdf';
    if (f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|avif)$/.test(n)) return 'image';
    return 'code';
};
const stageFiles = (files: File[]): Staged[] => files.map((file) => ({ id: `bin-${++seq}`, file, url: kindOf(file) === 'image' ? URL.createObjectURL(file) : null }));
const extOf = (f: File) => (f.name.includes('.') ? f.name.split('.').pop()!.toUpperCase().slice(0, 5) : 'FILE');
const sizeOf = (b: number) => (b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${Math.round(b / 1024)} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`);

/** PDF first pages are drawn one at a time, so several big PDFs do not all load at once */
let pdfQueue: Promise<unknown> = Promise.resolve();
const THUMB_W = 280;

/** A picture of a PDF's first page, like Finder's icon preview (null when it cannot be drawn). */
function pdfThumb(file: File): Promise<string | null> {
    const run = async () => {
        let src: Awaited<ReturnType<typeof openPdfSource>> | null = null;
        try {
            src = await openPdfSource(file);
            const page = await src.pdf.getPage(1);
            const base = page.getViewport({ scale: 1 });
            const scale = (THUMB_W * Math.min(window.devicePixelRatio || 1, 2)) / base.width;
            const vp = page.getViewport({ scale });
            const c = document.createElement('canvas');
            c.width = Math.floor(vp.width);
            c.height = Math.floor(vp.height);
            const ctx = c.getContext('2d');
            if (!ctx) return null;
            ctx.fillStyle = '#fff';
            ctx.fillRect(0, 0, c.width, c.height);
            await page.render({ canvasContext: ctx, canvas: c, viewport: vp } as any).promise;
            const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.85));
            return blob ? URL.createObjectURL(blob) : null;
        } catch {
            return null;
        } finally {
            void src?.pdf.destroy();
        }
    };
    const next = pdfQueue.then(run, run);
    pdfQueue = next.catch(() => null);
    return next;
}

/** What a file looks like inside: an image, a PDF's first page, or the first lines of a code / text file. */
function Preview({ file, kind, url, onReady }: { file: File; kind: 'pdf' | 'image' | 'code'; url: string | null; onReady: () => void }) {
    const [pdfUrl, setPdfUrl] = useState<string | null>(null);
    const [text, setText] = useState<string | null>(null);
    const [failed, setFailed] = useState(false);
    /** width / height of the picture, so the sheet takes its shape (a page, a slide, a photo) */
    const [ar, setAr] = useState<number | null>(null);

    // ready once the picture is drawn, the text is read, or it could not be (the icon shows instead)
    const onReadyRef = useRef(onReady);
    onReadyRef.current = onReady;
    useEffect(() => {
        if (ar !== null || failed || text !== null) onReadyRef.current();
    }, [ar, failed, text]);

    useEffect(() => {
        if (kind !== 'pdf') return undefined;
        let alive = true;
        let made: string | null = null;
        void pdfThumb(file).then((u) => {
            made = u;
            if (!alive) {
                if (u) URL.revokeObjectURL(u);
                return;
            }
            if (u) setPdfUrl(u);
            else setFailed(true);
        });
        return () => {
            alive = false;
            if (made) URL.revokeObjectURL(made);
        };
    }, [file, kind]);

    useEffect(() => {
        if (kind !== 'code') return undefined;
        let alive = true;
        file
            .slice(0, 4000)
            .text()
            .then((t) => alive && setText(t.split(/\r?\n/).slice(0, 40).join('\n')))
            .catch(() => alive && setFailed(true));
        return () => {
            alive = false;
        };
    }, [file, kind]);

    const shown = kind === 'image' ? url : kind === 'pdf' ? pdfUrl : null;
    // Like Finder: the file drawn as a small sheet in the middle of the tile, in its own shape; documents get a folded corner
    if (shown && !failed) {
        const r = ar ?? 0.75;
        return (
            <span className="rd-bin-sheetbox">
                <span className="rd-bin-sheet" data-doc={kind !== 'image' || undefined} data-wide={r >= 1 || undefined} style={{ aspectRatio: String(r), visibility: ar ? undefined : 'hidden' }}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={shown} alt="" draggable={false} onLoad={(e) => setAr(e.currentTarget.naturalWidth / Math.max(1, e.currentTarget.naturalHeight))} onError={() => setFailed(true)} />
                </span>
            </span>
        );
    }
    if (kind === 'code' && text !== null && !failed) {
        return (
            <span className="rd-bin-sheetbox">
                <span className="rd-bin-sheet" data-doc style={{ aspectRatio: '0.75' }}>
                    <pre className="rd-bin-text" aria-hidden="true">
                        {text}
                    </pre>
                </span>
            </span>
        );
    }
    return kind === 'pdf' ? (
        <FileText size={34} strokeWidth={1.25} aria-hidden="true" />
    ) : kind === 'image' ? (
        <ImageIcon size={34} strokeWidth={1.25} aria-hidden="true" />
    ) : (
        <FileCode2 size={34} strokeWidth={1.25} aria-hidden="true" />
    );
}

/**
 * Drop box for files, like a media pool in a video editor (DaVinci Resolve, Filmora): drop several files, drag the
 * clips into the order you want, then insert them all at once.
 */
export const MediaBin = forwardRef<MediaBinHandle, Props>(function MediaBin({ initial, onClose, where, onInsert }, ref) {
    const [items, setItems] = useState<Staged[]>(() => stageFiles(initial));
    const [over, setOver] = useState(false);
    /** files whose preview is ready: until every one is, a loader shows and the box stays hidden */
    const [ready, setReady] = useState<Set<string>>(() => new Set());
    const markReady = (id: string) => setReady((cur) => (cur.has(id) ? cur : new Set(cur).add(id)));
    const readyCount = items.filter((x) => ready.has(x.id)).length;
    /** never wait forever on a preview: after a while the box shows anyway */
    const [waitedOut, setWaitedOut] = useState(false);
    const loading = !waitedOut && readyCount < items.length;
    useEffect(() => {
        setWaitedOut(false); // new files: wait for their previews too
        const t = setTimeout(() => setWaitedOut(true), 20000);
        return () => clearTimeout(t);
    }, [items.length]);
    /** the clip being dragged, and the gap it (or dropped files) would go into */
    const [dragId, setDragId] = useState<string | null>(null);
    const [gap, setGap] = useState<number | null>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const itemsRef = useRef(items);
    itemsRef.current = items;


    const stage = stageFiles;

    // nothing left in the box (inserted, cleared or every file removed): it goes away
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;
    useEffect(() => {
        if (items.length === 0) onCloseRef.current();
    }, [items.length]);

    /** Cancel / Escape: the box closes without adding anything (its pictures are freed) */
    const close = () => {
        itemsRef.current.forEach((it) => it.url && URL.revokeObjectURL(it.url));
        onCloseRef.current();
    };
    const closeRef = useRef(close);
    closeRef.current = close;

    // Escape closes the box (before the reader's own Escape)
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.stopImmediatePropagation();
            closeRef.current();
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, []);

    const addFiles = (files: File[], at?: number) => {
        if (!files.length) return;
        const add = stage(files);
        setItems((cur) => {
            const i = at === undefined ? cur.length : Math.max(0, Math.min(cur.length, at));
            return [...cur.slice(0, i), ...add, ...cur.slice(i)];
        });
    };

    useImperativeHandle(ref, () => ({ add: (files: File[]) => addFiles(files) }));

    const remove = (id: string) =>
        setItems((cur) => {
            const it = cur.find((x) => x.id === id);
            if (it?.url) URL.revokeObjectURL(it.url);
            return cur.filter((x) => x.id !== id);
        });

    const clear = () => {
        items.forEach((it) => it.url && URL.revokeObjectURL(it.url));
        setItems([]);
    };

    const nudge = (id: string, dir: -1 | 1) =>
        setItems((cur) => {
            const i = cur.findIndex((x) => x.id === id);
            const j = i + dir;
            if (i < 0 || j < 0 || j >= cur.length) return cur;
            const next = cur.slice();
            [next[i], next[j]] = [next[j], next[i]];
            return next;
        });

    const sortByName = () => setItems((cur) => cur.slice().sort((a, b) => a.file.name.localeCompare(b.file.name, undefined, { numeric: true, sensitivity: 'base' })));

    const insert = () => {
        if (!items.length) return;
        onInsert(items.map((x) => x.file));
        clear();
    };

    /** the gap under the pointer: before the clip it is over (left half) or after it (right half) */
    const gapAt = (clientX: number, clientY: number) => {
        const tiles = Array.from(listRef.current?.querySelectorAll<HTMLElement>('.rd-bin-clip') ?? []);
        for (let i = 0; i < tiles.length; i++) {
            const r = tiles[i].getBoundingClientRect();
            if (clientY < r.top - 6) return i; // a row above
            if (clientY <= r.bottom + 6 && clientX < r.left + r.width / 2) return i;
        }
        return tiles.length;
    };

    const isFiles = (e: React.DragEvent) => e.dataTransfer.types.includes('Files');
    const isClip = (e: React.DragEvent) => e.dataTransfer.types.includes(BIN_MIME);

    const onDragOver = (e: React.DragEvent) => {
        if (!isFiles(e) && !isClip(e)) return;
        e.preventDefault();
        e.stopPropagation(); // not the reader's own "drop files here"
        e.dataTransfer.dropEffect = isClip(e) ? 'move' : 'copy';
        setOver(true);
        setGap(items.length ? gapAt(e.clientX, e.clientY) : null);
    };

    const onDrop = (e: React.DragEvent) => {
        if (!isFiles(e) && !isClip(e)) return;
        e.preventDefault();
        e.stopPropagation();
        const at = items.length ? gapAt(e.clientX, e.clientY) : 0;
        setOver(false);
        setGap(null);
        if (isClip(e)) {
            const id = e.dataTransfer.getData(BIN_MIME) || dragId;
            setDragId(null);
            setItems((cur) => {
                const from = cur.findIndex((x) => x.id === id);
                if (from < 0) return cur;
                const next = cur.slice();
                const [it] = next.splice(from, 1);
                next.splice(at > from ? at - 1 : at, 0, it);
                return next;
            });
            return;
        }
        addFiles(Array.from(e.dataTransfer.files ?? []), at);
    };

    const pick = useRef<HTMLInputElement>(null);

    return (
        <div
            className="rd-bin-backdrop"
            onDragOver={onDragOver}
            onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setOver(false);
                    setGap(null);
                }
            }}
            onDrop={onDrop}
        >
        {loading && (
            <div className="rd-bin-loading" role="status" aria-live="polite">
                <span className="rd-bin-spin">
                    <MediconnectSpinner label="Preparing your files" />
                </span>
                <p className="rd-bin-loading-h">Preparing your files…</p>
                <p className="rd-bin-loading-sub">
                    {readyCount} of {items.length} ready
                </p>
                <span className="rd-bin-bar" aria-hidden="true">
                    <span style={{ width: `${items.length ? Math.round((readyCount / items.length) * 100) : 0}%` }} />
                </span>
            </div>
        )}
        <div className="rd-bin" data-loading={loading || undefined} aria-hidden={loading || undefined} data-over={over || undefined} data-empty={!items.length || undefined} role="dialog" aria-modal="true" aria-label="Drop box: arrange files before adding them">
            {!items.length ? (
                <button type="button" className="rd-bin-empty" onClick={() => pick.current?.click()}>
                    <Upload size={18} strokeWidth={1.75} aria-hidden="true" />
                    <span>
                        <strong>Drop box</strong> — drop several files here, drag them into order, then insert
                    </span>
                </button>
            ) : (
                <>
                    <button type="button" className="rd-bin-close" onClick={close} aria-label="Close without adding" title="Close (Esc)">
                        <X size={16} strokeWidth={2} aria-hidden="true" />
                    </button>
                    <header className="rd-bin-hero">
                        <p className="rd-bin-eyebrow">Drop box</p>
                        <h2 className="rd-bin-h">Arrange your files.</h2>
                        <p className="rd-bin-sub">
                            Drag to set the order. They go in {where === 'At the end' ? 'at the end of the book' : where === 'Before page' ? 'before the current page' : 'after the current page'}, one after another.
                        </p>
                        <div className="rd-bin-links">
                            <button type="button" className="rd-bin-link" onClick={() => pick.current?.click()} title="Add more files to the box">
                                Add files <Plus size={15} strokeWidth={2} aria-hidden="true" />
                            </button>
                            <button type="button" className="rd-bin-link" onClick={sortByName} disabled={items.length < 2} title="Put the files in order by name">
                                Sort by name <ArrowDownAZ size={15} strokeWidth={2} aria-hidden="true" />
                            </button>
                            <button type="button" className="rd-bin-link rd-bin-link-quiet" onClick={clear} title="Empty the box">
                                Clear all
                            </button>
                        </div>
                    </header>
                    <div className="rd-bin-list" ref={listRef} role="list">
                        {items.map((it, i) => {
                            const k = kindOf(it.file);
                            return (
                                <React.Fragment key={it.id}>
                                    <div
                                        className="rd-bin-clip"
                                        role="listitem"
                                        draggable
                                        data-dragging={dragId === it.id || undefined}
                                        data-gap={gap === i ? 'before' : gap === items.length && i === items.length - 1 ? 'after' : undefined}
                                        data-kind={k}
                                        tabIndex={0}
                                        aria-label={`${i + 1}. ${it.file.name}. Alt and arrow keys move it.`}
                                        onDragStart={(e) => {
                                            e.stopPropagation();
                                            e.dataTransfer.setData(BIN_MIME, it.id);
                                            e.dataTransfer.effectAllowed = 'move';
                                            setDragId(it.id);
                                        }}
                                        onDragEnd={() => {
                                            setDragId(null);
                                            setGap(null);
                                            setOver(false);
                                        }}
                                        onKeyDown={(e) => {
                                            if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
                                                e.preventDefault();
                                                e.stopPropagation();
                                                nudge(it.id, e.key === 'ArrowLeft' ? -1 : 1);
                                            } else if (e.key === 'Delete' || e.key === 'Backspace') {
                                                e.preventDefault();
                                                e.stopPropagation();
                                                remove(it.id);
                                            }
                                        }}
                                    >
                                        <div className="rd-bin-thumb">
                                            <Preview file={it.file} kind={k} url={it.url} onReady={() => markReady(it.id)} />
                                            <span className="rd-bin-no">{i + 1}</span>
                                            <button
                                                type="button"
                                                className="rd-bin-x"
                                                onClick={() => remove(it.id)}
                                                aria-label={`Remove ${it.file.name} from the box`}
                                                title="Remove from the box"
                                            >
                                                <X size={12} strokeWidth={2} aria-hidden="true" />
                                            </button>
                                        </div>
                                        <span className="rd-bin-name" title={it.file.name}>
                                            {it.file.name}
                                        </span>
                                        <span className="rd-bin-size">
                                            {extOf(it.file)} · {sizeOf(it.file.size)}
                                        </span>
                                    </div>
                                </React.Fragment>
                            );
                        })}
                    </div>
                    <footer className="rd-bin-foot">
                        <span className="rd-bin-total">
                            {items.length} {items.length === 1 ? 'file' : 'files'} · {sizeOf(items.reduce((t, x) => t + x.file.size, 0))}
                        </span>
                        <div className="rd-bin-cta">
                            <button type="button" className="rd-bin-pill rd-bin-pill-2" onClick={close} title="Close without adding (Esc)">
                                Cancel
                            </button>
                            <button type="button" className="rd-bin-pill" onClick={insert} title={`Add these files to the book (${where.toLowerCase()})`}>
                                Insert {items.length} {items.length === 1 ? 'file' : 'files'}
                            </button>
                        </div>
                    </footer>
                </>
            )}
            <input
                ref={pick}
                type="file"
                multiple
                accept={ACCEPT}
                hidden
                onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    e.target.value = '';
                    addFiles(files);
                }}
            />
        </div>
        </div>
    );
});

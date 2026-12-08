'use client';

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
    BookOpen,
    Check,
    ChevronLeft,
    ChevronRight,
    Code2,
    FileImage,
    FileText,
    FileType,
    Hash,
    Image as ImageIcon,
    SlidersHorizontal,
    Type,
    X,
} from 'lucide-react';

import { MediconnectSpinner } from '@/components/ui/loaders/MediconnectSpinner';
import type { ExportQuality } from '@/lib/flipreader/exportpdf';
import { estimateSize, formatBytes } from '@/lib/flipreader/exportEstimate';
import { drawThumb } from '@/lib/flipreader/thumbs';
import type { PagesDoc } from '@/lib/flipreader/types';

export type ExportFormat = 'pdf' | 'docx' | 'html' | 'md' | 'txt' | 'png' | 'jpeg';
export type QualityId = 'original' | '4320' | '2160' | '1440' | '1080' | '720' | '480';

export interface ExportChoice {
    name: string;
    format: ExportFormat;
    quality: ExportQuality;
    covers: boolean;
}

type FormatInfo = { id: ExportFormat; label: string; short: string; ext: string; note: string; icon: typeof FileText; group: 'Documents' | 'Pictures'; kind: string };

const FORMATS: FormatInfo[] = [
    { id: 'pdf', label: 'PDF document', short: 'PDF', ext: '.pdf', note: 'Every page in one document, as it looks', icon: FileText, group: 'Documents', kind: 'PDF document' },
    { id: 'docx', label: 'Word document', short: 'Word', ext: '.docx', note: 'Editable text, headings, lists, tables and pictures', icon: FileType, group: 'Documents', kind: 'Microsoft Word (.docx)' },
    { id: 'html', label: 'Web page', short: 'HTML', ext: '.html', note: 'One page that opens in any browser, pictures included', icon: Code2, group: 'Documents', kind: 'HTML web page' },
    { id: 'md', label: 'Markdown (README)', short: 'Markdown', ext: '.md', note: 'README.md for GitHub and notes apps; with pictures, a .zip', icon: Hash, group: 'Documents', kind: 'Markdown README' },
    { id: 'txt', label: 'Plain text', short: 'Text', ext: '.txt', note: 'Text only, no formatting or pictures', icon: Type, group: 'Documents', kind: 'Plain text (UTF-8)' },
    { id: 'png', label: 'PNG images', short: 'PNG', ext: '.zip', note: 'One lossless picture per page, in a .zip', icon: FileImage, group: 'Pictures', kind: 'PNG pictures in a .zip' },
    { id: 'jpeg', label: 'JPEG images', short: 'JPEG', ext: '.zip', note: 'One smaller picture per page, in a .zip', icon: ImageIcon, group: 'Pictures', kind: 'JPEG pictures in a .zip' },
];

/**
 * Like a video's resolutions: the long side of every page in pixels, and how strongly it is compressed. Only the
 * ones this device can make are offered (see `deviceMaxSide`).
 */
const QUALITIES: { id: QualityId; label: string; badge?: string; value: ExportQuality; note: string }[] = [
    { id: 'original', label: 'Original', value: null, note: 'Pages kept as they are · PDF text stays selectable' },
    { id: '4320', label: '4320p', badge: '8K', value: { longSide: 4320, jpeg: 0.92 }, note: 'Highest resolution' },
    { id: '2160', label: '2160p', badge: '4K', value: { longSide: 2160, jpeg: 0.92 }, note: 'Very sharp · posters and prints' },
    { id: '1440', label: '1440p', badge: 'HD', value: { longSide: 1440, jpeg: 0.9 }, note: 'Sharp prints' },
    { id: '1080', label: '1080p', badge: 'HD', value: { longSide: 1080, jpeg: 0.88 }, note: 'Sharp on any screen' },
    { id: '720', label: '720p', badge: 'HD', value: { longSide: 720, jpeg: 0.85 }, note: 'Smaller file' },
    { id: '480', label: '480p', value: { longSide: 480, jpeg: 0.75 }, note: 'Smallest file, for sharing quickly' },
];

let deviceMax: number | null = null;
/**
 * The largest page (long side, px) this device can make without running out of memory: from the memory it reports
 * (Chrome / Edge), its processor cores, and a real test of the largest picture its browser can draw (Safari on
 * iPhone / iPad limits pictures to about 16 million pixels). Measured once.
 */
function deviceMaxSide(): number {
    if (deviceMax !== null) return deviceMax;
    const nav = navigator as Navigator & { deviceMemory?: number };
    const mem = nav.deviceMemory ?? 4; // GB; not reported by Safari / Firefox: assume a mid-range device
    const cores = nav.hardwareConcurrency || 4;
    let max = mem >= 8 ? 4320 : mem >= 4 ? 2160 : mem >= 2 ? 1440 : 1080;
    if (cores <= 2) max = Math.min(max, 1440);
    // can this browser really draw a page that large? (a page is about 1 : 1.414)
    for (const side of [4320, 2160, 1440, 1080]) {
        if (side > max) continue;
        try {
            const c = document.createElement('canvas');
            c.width = Math.round(side / 1.414);
            c.height = side;
            const ctx = c.getContext('2d');
            if (!ctx) throw new Error('no canvas');
            ctx.fillStyle = '#123456';
            ctx.fillRect(c.width - 1, c.height - 1, 1, 1);
            const ok = ctx.getImageData(c.width - 1, c.height - 1, 1, 1).data[2] === 0x56;
            c.width = 0;
            c.height = 0;
            if (ok) break;
        } catch {
            /* too large: try the next size down */
        }
        max = side === 4320 ? 2160 : side === 2160 ? 1440 : side === 1440 ? 1080 : 720;
    }
    deviceMax = max;
    return max;
}

/** A quality's name with YouTube's small mark (HD, 4K, 8K) */
const QualityName = ({ label, hd }: { label: string; hd?: string }) => (
    <>
        {label}
        {hd && <sup className="rd-exp-hd">{hd}</sup>}
    </>
);

/** the estimated file size of every format / quality / covers choice, kept while the sheet is open */
type Sizes = Record<string, number | null>;
const sizeKey = (format: ExportFormat, quality: QualityId, covers: boolean) => `${format}|${quality}|${covers ? 1 : 0}`;

/** 0.8 s · 12 s · 1 min 5 s · 1 h 2 min */
function formatDuration(ms: number): string {
    if (ms < 10000) return `${Math.max(0.1, ms / 1000).toFixed(1)} s`;
    const sec = Math.round(ms / 1000);
    if (sec < 60) return `${sec} s`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min} min${sec % 60 ? ` ${sec % 60} s` : ''}`;
    return `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
}

/** the space between two pages while they are dragged or turned (px) */
const PAGE_GAP = 40;

/** One page of the preview, drawn once and sized to fit the room whole (never cropped) */
function PreviewPage({ item, ratio, room, label, onReady }: { item: PagesDoc['items'][number]; ratio: number; room: { w: number; h: number }; label: string; onReady?: () => void }) {
    const [ready, setReady] = useState(false);
    /** the drawn page's height / width (until drawn: the book's) */
    const [aspect, setAspect] = useState(ratio);
    const ref = useRef<HTMLCanvasElement>(null);
    const onReadyRef = useRef(onReady);
    onReadyRef.current = onReady;

    useEffect(() => {
        const canvas = ref.current;
        if (!canvas) return;
        let cancelled = false;
        setReady(false);
        void drawThumb(item, canvas, 1400, () => cancelled).then(() => {
            if (cancelled) return;
            if (canvas.width > 1 && canvas.height > 1) setAspect(canvas.height / canvas.width);
            setReady(true);
            onReadyRef.current?.();
        });
        return () => {
            cancelled = true;
        };
    }, [item]);

    const pw = Math.floor(Math.min(room.w, room.h / aspect));
    const ph = Math.floor(pw * aspect);
    return (
        <div className="rd-exp-paper" style={{ width: pw, height: ph }} data-ready={ready || undefined}>
            <canvas ref={ref} aria-label={label} draggable={false} />
            {!ready && (
                <span className="rd-exp-spin rd-exp-paper-spin">
                    <MediconnectSpinner label="Drawing the page" />
                </span>
            )}
        </div>
    );
}

/**
 * The page preview: one page large. Every page can be dragged (mouse, touch or a trackpad's sideways swipe) to the
 * next or previous one, like Photos; the arrows and the arrow keys do the same.
 */
function Preview({ items, ratio, onReady }: { items: PagesDoc['items']; ratio: number; onReady: () => void }) {
    const [at, setAt] = useState(0);
    /** the room a page has inside the stage */
    const [room, setRoom] = useState({ w: 0, h: 0 });
    /** how far the pages are being dragged sideways (px), or null when not dragging */
    const [drag, setDrag] = useState<number | null>(null);
    const stageRef = useRef<HTMLDivElement>(null);
    const start = useRef<{ x: number; y: number; t: number; id: number; moved: boolean } | null>(null);
    const wheel = useRef({ sum: 0, lock: 0 });
    /** the last press was a drag, not a click (so it does not also open the page under it) */
    const dragged = useRef(false);
    const n = items.length;
    const i = Math.min(at, Math.max(0, n - 1));
    const go = (to: number) => setAt(Math.max(0, Math.min(n - 1, to)));

    useEffect(() => {
        const el = stageRef.current;
        if (!el) return;
        const measure = () => {
            const cs = getComputedStyle(el);
            const w = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
            const h = el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
            setRoom({ w: Math.max(0, w), h: Math.max(0, h) });
        };
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    // a trackpad's sideways swipe turns one page per swipe
    useEffect(() => {
        const el = stageRef.current;
        if (!el) return;
        const onWheel = (e: WheelEvent) => {
            if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
            e.preventDefault();
            const now = performance.now();
            if (now < wheel.current.lock) return;
            wheel.current.sum += e.deltaX;
            if (Math.abs(wheel.current.sum) > 60) {
                const dirn = wheel.current.sum > 0 ? 1 : -1;
                wheel.current = { sum: 0, lock: now + 450 };
                setAt((a) => Math.max(0, Math.min(n - 1, a + dirn)));
            }
        };
        el.addEventListener('wheel', onWheel, { passive: false });
        return () => el.removeEventListener('wheel', onWheel);
    }, [n]);

    const onPointerDown = (e: React.PointerEvent) => {
        if (n < 2 || e.button !== 0) return;
        dragged.current = false;
        if (e.pointerType === 'mouse') {
            e.preventDefault(); // no text selection or the browser's own picture dragging
            (e.currentTarget as HTMLElement).focus({ preventScroll: true });
        }
        start.current = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId, moved: false };
    };
    const onPointerMove = (e: React.PointerEvent) => {
        const s0 = start.current;
        if (!s0 || s0.id !== e.pointerId) return;
        let dx = e.clientX - s0.x;
        if (!s0.moved) {
            if (Math.abs(dx) < 6 || Math.abs(dx) < Math.abs(e.clientY - s0.y)) return;
            s0.moved = true;
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        }
        // past the first or last page the pages resist, like iOS
        if ((i === 0 && dx > 0) || (i === n - 1 && dx < 0)) dx /= 3;
        setDrag(dx);
    };
    const onPointerEnd = (e: React.PointerEvent) => {
        const s0 = start.current;
        start.current = null;
        if (!s0 || s0.id !== e.pointerId || !s0.moved) return;
        dragged.current = true;
        const dx = e.clientX - s0.x;
        const speed = dx / Math.max(1, performance.now() - s0.t); // px per ms
        const w = room.w || 1;
        if (dx < -w * 0.2 || speed < -0.5) go(i + 1);
        else if (dx > w * 0.2 || speed > 0.5) go(i - 1);
        setDrag(null);
    };

    // neighbours sit one page width plus a fixed gap away (like Photos / Preview), not a whole screen away
    const pageW = Math.floor(Math.min(room.w, room.h / ratio));
    const slot = pageW + PAGE_GAP;
    /** how many pages each side are drawn: those on screen, plus one to slide in */
    const reach = slot > 0 ? Math.min(6, Math.ceil((room.w + 112) / 2 / slot) + 1) : 1;
    return (
        <aside className="rd-exp-preview" aria-label="Preview">
            <div
                className="rd-exp-stage"
                ref={stageRef}
                data-drag={n > 1 ? (drag !== null ? 'on' : 'ready') : undefined}
                tabIndex={n > 1 ? 0 : undefined}
                aria-roledescription="carousel"
                onKeyDown={(e) => {
                    if (e.key === 'ArrowRight') go(i + 1);
                    else if (e.key === 'ArrowLeft') go(i - 1);
                    else return;
                    e.preventDefault();
                }}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerEnd}
                onPointerCancel={onPointerEnd}
                onDragStart={(e) => e.preventDefault()}
            >
                {n === 0 ? (
                    <p className="rd-exp-note">No pages to export.</p>
                ) : (
                    // every page that fits on screen beside the current one (plus one more each side to slide in)
                    Array.from({ length: reach * 2 + 1 }, (_, j) => i - reach + j)
                        .filter((k) => k >= 0 && k < n)
                        .map((k) => (
                            <div
                                key={items[k].id}
                                className="rd-exp-slide"
                                aria-hidden={k !== i || undefined}
                                data-side={k !== i || undefined}
                                onClick={() => k !== i && !dragged.current && go(k)}
                                style={{ transform: `translateX(${(k - i) * slot + (drag ?? 0)}px)`, transition: drag !== null ? 'none' : undefined }}
                            >
                                <PreviewPage item={items[k]} ratio={ratio} room={room} label={`Page ${k + 1}`} onReady={k === i ? onReady : undefined} />
                            </div>
                        ))
                )}
            </div>
            {n > 0 && (
                <div className="rd-exp-pager">
                    <button type="button" onClick={() => go(i - 1)} disabled={i === 0} aria-label="Previous page">
                        <ChevronLeft size={18} strokeWidth={2} aria-hidden="true" />
                    </button>
                    <span>
                        Page {i + 1} of {n}
                    </span>
                    <button type="button" onClick={() => go(i + 1)} disabled={i >= n - 1} aria-label="Next page">
                        <ChevronRight size={18} strokeWidth={2} aria-hidden="true" />
                    </button>
                </div>
            )}
        </aside>
    );
}

interface Props {
    /** the book: for the preview and the estimated file sizes */
    doc: PagesDoc;
    /** the book's title: the file name to start from */
    defaultName: string;
    pageCount: number;
    /** the book has covers: offer to put them first and last */
    hasCovers: boolean;
    /** while exporting: pages done of all pages (the sheet shows a loader and a progress line) */
    progress: { done: number; total: number } | null;
    /** the file has been made and handed to the browser to download */
    finished: boolean;
    /** the made file's real size and name (once finished) */
    result?: { size: number; name: string } | null;
    onCancel: () => void;
    /** closes the download card and goes back to the export page (stops an export that is still running) */
    onDismiss: () => void;
    onExport: (choice: ExportChoice) => void;
}

/**
 * Export window, like the render page of a video editor (DaVinci Resolve's Deliver page, Filmora's Export): the
 * settings and details on the left (file name, format, quality with each one's file size, covers), a preview of the
 * pages on the right. The export runs here, with a loader and a progress line, and the file downloads from here.
 */
export function ExportSheet({ doc, defaultName, pageCount, hasCovers, progress, finished, result, onCancel, onDismiss, onExport }: Props) {
    const [name, setName] = useState(defaultName.replace(/\.(pdf|zip|docx|html?|md|txt)$/i, ''));
    const [format, setFormat] = useState<ExportFormat>('pdf');
    const [quality, setQuality] = useState<QualityId>('original');
    const [covers, setCovers] = useState(hasCovers);
    /** a setting's list of choices, open in a floating window over its row (like YouTube's settings menu) */
    const [menu, setMenu] = useState<'format' | 'quality' | null>(null);
    const [sizes, setSizes] = useState<Sizes>({});
    const nameRef = useRef<HTMLInputElement>(null);
    const fmt = FORMATS.find((f) => f.id === format)!;
    /** the resolutions this device can make (Original is always offered) */
    // measured after the window (and its loader) is on screen: the canvas test can take a moment
    const [maxSide, setMaxSide] = useState<number | null>(deviceMax);
    useEffect(() => {
        if (maxSide !== null) return;
        const t = window.setTimeout(() => setMaxSide(deviceMaxSide()), 30);
        return () => window.clearTimeout(t);
    }, [maxSide]);
    const qualities = QUALITIES.filter((x) => !x.value || x.value.longSide <= (maxSide ?? 0));
    /** the first page drawn in the preview */
    const [previewReady, setPreviewReady] = useState(false);
    /** never keep the loader up for long, even if a page cannot be measured */
    const [waitedOut, setWaitedOut] = useState(false);
    useEffect(() => {
        const t = window.setTimeout(() => setWaitedOut(true), 12000);
        return () => window.clearTimeout(t);
    }, []);
    const q = QUALITIES.find((x) => x.id === quality)!;
    const fileName = (name.trim() || 'Book').replace(/[\\/:*?"<>|]+/g, '_');
    const withCovers = hasCovers && covers;
    const total = pageCount + (withCovers ? 2 : 0);
    const working = !!progress || finished;

    // how long the export takes: started when it starts, stopped when the file is ready (ticks while it runs)
    const [startedAt, setStartedAt] = useState<number | null>(null);
    const [endedAt, setEndedAt] = useState<number | null>(null);
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (!working) {
            setStartedAt(null);
            setEndedAt(null);
            return;
        }
        setStartedAt((t) => t ?? Date.now());
    }, [working]);
    useEffect(() => {
        if (finished) setEndedAt((t) => t ?? Date.now());
    }, [finished]);
    useEffect(() => {
        if (!working || finished) return;
        const t = window.setInterval(() => setNow(Date.now()), 250);
        return () => window.clearInterval(t);
    }, [working, finished]);
    const hasQuality = format !== 'txt'; // plain text has no pictures
    const isDoc = fmt.group === 'Documents' && format !== 'pdf';
    const items = doc.items.filter((it) => !it.hidden);

    /** the row a floating list of choices opens from (like YouTube's settings menu) */
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    const popRef = useRef<HTMLDivElement>(null);
    const [popAt, setPopAt] = useState<React.CSSProperties | null>(null);
    const open = (m: 'format' | 'quality', from: HTMLElement) => {
        setAnchor(from);
        setPopAt(null);
        setMenu(m);
    };
    // place the floating list over its row, kept whole on screen (it scrolls inside if the screen is short)
    useLayoutEffect(() => {
        if (!menu || !anchor) return;
        const place = () => {
            const pop = popRef.current;
            if (!pop) return;
            const r = anchor.getBoundingClientRect();
            const vw = window.innerWidth;
            const vh = window.innerHeight;
            const width = Math.min(Math.max(r.width, 380), vw - 24);
            const left = Math.max(12, Math.min(r.right - width, vw - width - 12));
            const maxHeight = vh - 24;
            const h = Math.min(pop.scrollHeight, maxHeight);
            const top = Math.max(12, Math.min(r.top - 6, vh - h - 12));
            setPopAt({ left, top, width, maxHeight, transformOrigin: `${r.left + r.width / 2 - left}px ${r.top + r.height / 2 - top}px` });
        };
        place();
        window.addEventListener('resize', place);
        return () => window.removeEventListener('resize', place);
    }, [menu, anchor, sizes, maxSide]);
    // focus the chosen option when the list opens, and give focus back to its row when it closes
    useEffect(() => {
        if (!menu || !popAt) return;
        popRef.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
    }, [menu, popAt !== null]); // eslint-disable-line react-hooks/exhaustive-deps
    const back = () => {
        setMenu(null);
        anchor?.focus({ preventScroll: true });
    };

    useEffect(() => {
        nameRef.current?.focus();
        nameRef.current?.select();
    }, []);

    // the file size of every resolution for this format, measured in the background (the chosen one first)
    const sizesRef = useRef(sizes);
    sizesRef.current = sizes;
    useEffect(() => {
        if (working || maxSide === null) return;
        let cancelled = false;
        const order: QualityId[] = format === 'txt' ? ['original'] : [quality, ...qualities.map((x) => x.id).filter((id) => id !== quality)];
        void (async () => {
            for (const id of order) {
                const key = sizeKey(format, id, withCovers);
                if (key in sizesRef.current) continue;
                const value = QUALITIES.find((x) => x.id === id)!.value;
                const bytes = await estimateSize(doc, format, value, withCovers, () => cancelled).catch(() => null);
                if (cancelled) return;
                setSizes((s) => ({ ...s, [key]: bytes }));
            }
        })();
        return () => {
            cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [doc, format, withCovers, working, maxSide]);

    const sizeOf = (id: QualityId): string | null => {
        const key = sizeKey(format, format === 'txt' ? 'original' : id, withCovers); // text: the same at every resolution
        if (!(key in sizes)) return null;
        const v = sizes[key];
        return v === null ? '—' : `≈ ${formatBytes(v)}`;
    };
    const chosenSize = sizeOf(quality);
    /** the window is ready once the first page is drawn and the file size of the chosen settings is known */
    const preparing = !working && !waitedOut && items.length > 0 && (!previewReady || maxSide === null || chosenSize === null);

    // Esc goes back from a list of choices, then cancels (before the reader's own Escape); while exporting it stops
    const menuRef = useRef(menu);
    menuRef.current = menu;
    const cancelRef = useRef(onCancel);
    cancelRef.current = onCancel;
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.stopImmediatePropagation();
            if (menuRef.current) setMenu(null);
            else cancelRef.current();
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, []);

    const submit = (e?: React.FormEvent) => {
        e?.preventDefault();
        if (working) return;
        onExport({ name: fileName, format, quality: hasQuality ? q.value : null, covers: withCovers });
    };

    const elapsed = startedAt ? (endedAt ?? now) - startedAt : 0;
    /** time left, from the pace so far (only once a page is done, so it is not a guess) */
    const left = progress && progress.done > 0 && progress.total > progress.done ? (elapsed / progress.done) * (progress.total - progress.done) : null;
    const pct = progress && progress.total ? Math.round((progress.done / progress.total) * 100) : finished ? 100 : 0;
    const what = fmt.group === 'Pictures' ? 'pictures' : fmt.short === 'PDF' ? 'PDF' : `${fmt.short} file`;
    const ext = format === 'md' ? '.md' : fmt.ext;
    const FmtIcon = fmt.icon;

    const details: [string, React.ReactNode][] = [
        ['Kind', fmt.kind],
        ['Pages', `${total}${withCovers ? ' (with covers)' : ''}`],
        ['Resolution', hasQuality ? <QualityName key="q" label={q.value ? `${q.label} · ${q.value.longSide} px long side` : 'Original'} hd={q.badge} /> : 'Not used (text only)'],
        ['Estimated size', chosenSize ?? 'Calculating…'],
        [
            'Text',
            format === 'pdf'
                ? q.value
                    ? 'Saved as pictures (not selectable)'
                    : 'Selectable where the source has text'
                : fmt.group === 'Pictures'
                  ? 'Pictures only'
                  : 'Editable text',
        ],
    ];

    return (
        <div className="rd-exp-backdrop" onPointerDown={(e) => e.target === e.currentTarget && !working && onCancel()}>
            <form className="rd-exp rd-exp-wide" role="dialog" aria-modal="true" aria-labelledby="rd-exp-h" onSubmit={submit} onKeyDown={(e) => e.stopPropagation()}>
                <button type="button" className="rd-exp-close" onClick={onCancel} aria-label={working ? 'Stop exporting' : 'Cancel'} title={working ? 'Stop (Esc)' : 'Cancel (Esc)'}>
                    <X size={16} strokeWidth={2} aria-hidden="true" />
                </button>

                <Preview items={items} ratio={doc.ratio || 1.414} onReady={() => setPreviewReady(true)} />

                <section className="rd-exp-side">
                    <div className="rd-exp-scroll">
                        <header className="rd-exp-hero">
                            <p className="rd-exp-eyebrow">Export</p>
                            <h2 className="rd-exp-h" id="rd-exp-h">
                                Export your book.
                            </h2>
                            <p className="rd-exp-sub">
                                Choose a name, a format and a quality.
                            </p>
                        </header>

                        {(
                            <>
                                <label className="rd-exp-group">
                                    <span className="rd-exp-label">File name</span>
                                    <span className="rd-exp-field">
                                        <input ref={nameRef} value={name} onChange={(e) => setName(e.target.value)} placeholder="Book" spellCheck={false} autoComplete="off" maxLength={120} aria-label="File name" />
                                        <span className="rd-exp-ext" aria-hidden="true">
                                            {ext}
                                        </span>
                                    </span>
                                </label>

                                <div className="rd-exp-menu">
                                        <div key="main" className="rd-exp-pane" role="menu" aria-label="Export settings">
                                            <button type="button" role="menuitem" className="rd-exp-item" onClick={(e) => open('format', e.currentTarget)} aria-haspopup="menu" aria-expanded={menu === 'format'}>
                                                <FmtIcon size={22} strokeWidth={1.75} aria-hidden="true" />
                                                <span className="rd-exp-item-label">Format</span>
                                                <span className="rd-exp-item-value">{fmt.short}</span>
                                                <ChevronRight size={18} strokeWidth={2} aria-hidden="true" />
                                            </button>
                                            {hasQuality && (
                                                <button type="button" role="menuitem" className="rd-exp-item" onClick={(e) => open('quality', e.currentTarget)} aria-haspopup="menu" aria-expanded={menu === 'quality'}>
                                                    <SlidersHorizontal size={22} strokeWidth={1.75} aria-hidden="true" />
                                                    <span className="rd-exp-item-label">{isDoc ? 'Picture quality' : 'Quality'}</span>
                                                    <span className="rd-exp-item-value">
                                                        <QualityName label={q.label} hd={q.badge} />
                                                    </span>
                                                    <ChevronRight size={18} strokeWidth={2} aria-hidden="true" />
                                                </button>
                                            )}
                                            {hasCovers && (
                                                <label className="rd-exp-item">
                                                    <BookOpen size={22} strokeWidth={1.75} aria-hidden="true" />
                                                    <span className="rd-exp-item-label">Include covers</span>
                                                    <input type="checkbox" role="switch" className="rd-exp-switch" checked={covers} onChange={(e) => setCovers(e.target.checked)} aria-label="Include covers" />
                                                </label>
                                            )}
                                        </div>
                                </div>

                                {menu && (
                                    <div className="rd-exp-pop-layer" onPointerDown={(e) => e.target === e.currentTarget && back()}>
                                        <div ref={popRef} className="rd-exp-pop" style={popAt ?? { visibility: 'hidden' }} role="menu" aria-label={menu === 'format' ? 'Format' : 'Quality'}>
                                            <button type="button" className="rd-exp-back" onClick={back}>
                                                <ChevronLeft size={20} strokeWidth={2} aria-hidden="true" />
                                                {menu === 'format' ? 'Format' : isDoc ? 'Picture quality' : 'Quality'}
                                            </button>
                                            {menu === 'format'
                                                ? (['Documents', 'Pictures'] as const).map((group) => (
                                                      <div key={group} className="rd-exp-sect" role="group" aria-label={group}>
                                                          <p className="rd-exp-sect-h">{group}</p>
                                                          {FORMATS.filter((f) => f.group === group).map((f) => {
                                                              const Icon = f.icon;
                                                              return (
                                                                  <button key={f.id} type="button" role="menuitemradio" aria-checked={format === f.id} className="rd-exp-choice rd-exp-choice-ic" onClick={() => { setFormat(f.id); back(); }}>
                                                                      <span className="rd-exp-tick">{format === f.id && <Check size={18} strokeWidth={2.25} aria-hidden="true" />}</span>
                                                                      <Icon size={20} strokeWidth={1.75} aria-hidden="true" className="rd-exp-choice-icon" />
                                                                      <span className="rd-exp-choice-text">
                                                                          <span>{f.label}</span>
                                                                          <small>{f.note}</small>
                                                                      </span>
                                                                      <span className="rd-exp-choice-ext">{f.id === 'md' ? '.md' : f.ext}</span>
                                                                  </button>
                                                              );
                                                          })}
                                                      </div>
                                                  ))
                                                : qualities.map((x) => {
                                                      const size = sizeOf(x.id);
                                                      return (
                                                          <button key={x.id} type="button" role="menuitemradio" aria-checked={quality === x.id} className="rd-exp-choice rd-exp-choice-sz" onClick={() => { setQuality(x.id); back(); }}>
                                                              <span className="rd-exp-tick">{quality === x.id && <Check size={18} strokeWidth={2.25} aria-hidden="true" />}</span>
                                                              <span className="rd-exp-choice-text">
                                                                  <span>
                                                                      <QualityName label={x.label} hd={x.badge} />
                                                                  </span>
                                                                  <small>{x.note}</small>
                                                              </span>
                                                              <span className="rd-exp-size" data-wait={size ? undefined : true}>
                                                                  {size ?? 'Measuring…'}
                                                              </span>
                                                          </button>
                                                      );
                                                  })}
                                            {menu === 'quality' && (
                                                <p className="rd-exp-note">
                                                    Up to {maxSide ?? 0}p on this device. Sizes are estimates.
                                                    {format === 'pdf' ? ' At a chosen resolution, PDF pages are saved as pictures of that size: their text is no longer selectable.' : ''}
                                                    {isDoc ? ' Used for pages and parts kept as pictures; text stays text.' : ''}
                                                </p>
                                            )}
                                        </div>
                                    </div>
                                )}

                                <dl className="rd-exp-details" aria-label="Details">
                                    {details.map(([k, v]) => (
                                        <div key={k}>
                                            <dt>{k}</dt>
                                            <dd>{v}</dd>
                                        </div>
                                    ))}
                                </dl>
                            </>
                        )}
                    </div>

                    <footer className="rd-exp-foot">
                        <span className="rd-exp-summary">
                            {total} {total === 1 ? 'page' : 'pages'} · {fileName}
                            {ext}
                            {!working && chosenSize ? ` · ${chosenSize}` : ''}
                        </span>
                        <div className="rd-exp-cta">
                            {finished ? (
                                <button type="button" className="rd-exp-pill" onClick={onCancel}>
                                    Done
                                </button>
                            ) : working ? (
                                <button type="button" className="rd-exp-pill rd-exp-pill-2" onClick={onCancel}>
                                    Stop
                                </button>
                            ) : (
                                <>
                                    <button type="button" className="rd-exp-pill rd-exp-pill-2" onClick={onCancel}>
                                        Cancel
                                    </button>
                                    <button type="submit" className="rd-exp-pill" disabled={!items.length}>
                                        Export
                                    </button>
                                </>
                            )}
                        </div>
                    </footer>
                </section>

                {working && (
                    <div className="rd-exp-boot rd-exp-dl-layer">
                        <div className="rd-exp-dl" role="alertdialog" aria-modal="true" aria-labelledby="rd-exp-dl-h" aria-describedby="rd-exp-dl-file">
                            <button type="button" className="rd-exp-close rd-exp-dl-close" onClick={onDismiss} aria-label={finished ? 'Close' : 'Stop and go back'} title={finished ? 'Close' : 'Stop and go back'}>
                                <X size={15} strokeWidth={2.25} aria-hidden="true" />
                            </button>
                            <span className="rd-exp-dl-icon" data-done={finished || undefined}>
                                {finished ? <Check size={28} strokeWidth={2.5} aria-hidden="true" /> : <span className="rd-exp-spin"><MediconnectSpinner label={`Making your ${what}`} /></span>}
                            </span>
                            <h3 className="rd-exp-dl-h" id="rd-exp-dl-h">
                                {finished ? 'Download complete' : `Exporting your ${what}…`}
                            </h3>
                            <p className="rd-exp-dl-file" id="rd-exp-dl-file">
                                <FmtIcon size={16} strokeWidth={1.75} aria-hidden="true" />
                                <span>{finished && result ? result.name : `${fileName}${ext}`}</span>
                            </p>

                            <div className="rd-exp-dl-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Export progress">
                                <span style={{ width: `${pct}%` }} data-done={finished || undefined} />
                            </div>
                            <p className="rd-exp-dl-line" aria-live="polite">
                                <span>{finished ? `${total} ${total === 1 ? 'page' : 'pages'}` : progress ? `${progress.done} of ${progress.total} pages` : 'Starting…'}</span>
                                <span>{pct}%</span>
                            </p>

                            <dl className="rd-exp-dl-stats">
                                <div>
                                    <dt>{finished ? 'Downloaded in' : 'Time elapsed'}</dt>
                                    <dd>{formatDuration(elapsed)}</dd>
                                </div>
                                <div>
                                    <dt>{finished ? 'Finished at' : 'Time left'}</dt>
                                    <dd>{finished ? new Date(endedAt ?? now).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : left !== null ? `≈ ${formatDuration(left)}` : 'Estimating…'}</dd>
                                </div>
                                <div>
                                    <dt>{finished ? 'File size' : 'Estimated size'}</dt>
                                    <dd>{finished && result ? formatBytes(result.size) : chosenSize ?? '—'}</dd>
                                </div>
                                <div>
                                    <dt>Quality</dt>
                                    <dd>{hasQuality ? <QualityName label={q.label} hd={q.badge} /> : 'Text only'}</dd>
                                </div>
                            </dl>

                            <p className="rd-exp-dl-note">{finished ? 'Saved to your Downloads folder.' : 'Keep this window open until the export finishes.'}</p>

                            <div className="rd-exp-dl-cta">
                                {finished ? (
                                    <button type="button" className="rd-exp-pill" onClick={onCancel} autoFocus>
                                        Done
                                    </button>
                                ) : (
                                    <button type="button" className="rd-exp-pill rd-exp-pill-2" onClick={onCancel}>
                                        Stop export
                                    </button>
                                )}
                            </div>
                        </div>
                    </div>
                )}

                {preparing && (
                    <div className="rd-exp-boot" role="status" aria-live="polite">
                        <div className="rd-exp-boot-card">
                            <span className="rd-exp-spin">
                                <MediconnectSpinner label="Preparing export" />
                            </span>
                            <p className="rd-exp-boot-h">Preparing export…</p>
                            <p className="rd-exp-boot-sub">{!previewReady ? 'Drawing the preview' : maxSide === null ? 'Checking this device' : 'Measuring the file size'}</p>
                        </div>
                    </div>
                )}
            </form>
        </div>
    );
}

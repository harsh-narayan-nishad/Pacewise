'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { MediconnectSpinner } from '@/components/ui/loaders/MediconnectSpinner';
import { ChevronsLeft, ChevronsRight, EyeOff, FileText, FolderOpen, LayoutGrid, Maximize2, Minimize2, Plus, Search, Shapes, X } from 'lucide-react';

import HTMLFlipBook, { FlipBookHandle, HoldData, IFlipEvent, LayoutMode, TapData } from '@/components/FlipReader/flip-book';
import { CoverDesign, defaultDesign, loadDesign, saveDesign } from '@/lib/flipreader/cover';
import { HoldFlipper, HoldHud, SkipHud, TapSkipper } from '@/lib/flipreader/gestures';
import { downloadBlob, exportMergedPdf, exportPageImages } from '@/lib/flipreader/exportpdf';
import { exportDocument } from '@/lib/flipreader/exportdoc';
import { takePendingFiles } from '@/lib/flipreader/handoff';
import { loadSavedBook, saveBook } from '@/lib/flipreader/bookStore';
import { sessionManager } from '@/lib/session/composition';
import { ACCEPT, getPageWords, loadFiles, loadPagesFromFiles } from '@/lib/flipreader/loaders';
import { duplicateItem, imageItem, insertAt, moveItem, newId, removeAt, withItems } from '@/lib/flipreader/pages';
import { codeTextToPages } from '@/lib/flipreader/codePages';
import { pdfPageToBlob } from '@/lib/flipreader/thumbs';
import { buildIndex, getIndex, Hit, SearchIndex } from '@/lib/flipreader/search';
import type { BookDoc, ImageEdit, ImageItem, ImageSource, Overlay, PageItem, Source } from '@/lib/flipreader/types';
import { CoverEditor } from './CoverEditor';
import LiquidGlass from '@/components/FlipReader/ui/LiquidGlass';
import { BlankPage, CoverBack, CoverFront } from './covers';
import { coverPictures } from './coverPictures';
import { ImageEditor } from './ImageEditor';
import { PageEditor } from './PageEditor';
import { Island, ShowBar, ThemeChoice } from './Island';
import { InsertMode, PagesTray } from './PagesTray';
import { MediaBin, MediaBinHandle } from './MediaBin';
import { ExportChoice, ExportSheet } from './ExportSheet';
import { HiddenPage, HighlightTarget, ImagePage, PdfPage, TextPage } from './pages';
import { SearchPanel } from './SearchPanel';
import { ScrollReader, ScrollReaderHandle } from './ScrollReader';
import { useZoom } from './useZoom';
import { useFlipbookTimeLog } from './useFlipbookTimeLog';

const PREFS_KEY = 'reader.prefs';

type FsDocument = Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => void };
type FsElement = HTMLDivElement & { webkitRequestFullscreen?: () => void };

const fullscreenElement = () => {
    const d = document as FsDocument;
    return d.fullscreenElement || d.webkitFullscreenElement || null;
};

/*
 * Page layout of the book when covers are on (a = absolute page index in the flip book):
 *   a=0            front cover (outside)
 *   a=1            inside of the front cover (blank)
 *   a=2 ...        the real pages of the file
 *   (one blank page is added after the last page if the count is odd, so the book ends on a full spread)
 *   next-to-last   inside of the back cover (blank)
 *   last           back cover (outside)
 * With covers off, the book is just the pages of the file.
 */
const LEAD = 2;

/** Releases the PDF files a book was using. */
function releaseSources(doc: BookDoc | null) {
    if (doc?.kind === 'pages') doc.sources.forEach((s) => s.kind === 'pdf' && void s.pdf.destroy());
}

export default function Reader() {
    const readerRef = useRef<HTMLDivElement>(null);
    const bookRef = useRef<FlipBookHandle>(null);
    const boxRef = useRef<HTMLDivElement>(null);
    const layerRef = useRef<HTMLDivElement>(null);
    const fileRef = useRef<HTMLInputElement>(null);
    const docRef = useRef<BookDoc | null>(null);

    const [doc, setDoc] = useState<BookDoc | null>(null);
    /** the files the open book was made from (a text / EPUB book is saved as these) */
    const openedFilesRef = useRef<File[]>([]);
    const [design, setDesign] = useState<CoverDesign>(() => defaultDesign());
    const [editing, setEditing] = useState(false);
    const [busy, setBusy] = useState<{ msg: string; p?: number } | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [dragOver, setDragOver] = useState(false);
    // the dashed "drop files here" outline never stays behind: any drop or drag that ends anywhere clears it
    useEffect(() => {
        if (!dragOver) return undefined;
        const clear = () => setDragOver(false);
        const onLeave = (e: DragEvent) => {
            if (!e.relatedTarget) clear(); // left the window
        };
        window.addEventListener('drop', clear, true);
        window.addEventListener('dragend', clear, true);
        window.addEventListener('dragleave', onLeave, true);
        window.addEventListener('pointerdown', clear, true);
        return () => {
            window.removeEventListener('pointerdown', clear, true);
            window.removeEventListener('drop', clear, true);
            window.removeEventListener('dragend', clear, true);
            window.removeEventListener('dragleave', onLeave, true);
        };
    }, [dragOver]);

    const [current, setCurrent] = useState(0);
    const [visible, setVisible] = useState<number[]>([0]);
    const [playing, setPlaying] = useState(false);
    // Time spent reading this book goes into Profile → Time spent, as reading.
    useFlipbookTimeLog(doc?.key ?? null, doc?.title ?? null, playing);
    const [wpm, setWpm] = useState(200);
    const [hidden, setHidden] = useState(false);
    const [mode, setMode] = useState<LayoutMode>('double'); // both pages of the spread are shown, like a dual-screen phone
    /** book: pages flip like a book; scroll: pages one after another, scrolled like a PDF in Preview (no book) */
    const [view, setView] = useState<'book' | 'scroll'>('book');
    const viewRef = useRef(view);
    viewRef.current = view;
    const scrollRef = useRef<ScrollReaderHandle>(null);
    /** back to the book from the scroll view: it opens on the page that was being read */
    const bookReturn = useRef<number | null>(null);
    const [rotation, setRotation] = useState(0); // 0 / 90 / 180 / 270
    const [zoomed, setZoomed] = useState(false);
    const [mounted, setMounted] = useState(false);
    const [box, setBox] = useState({ w: 0, h: 0 });
    const [tick, setTick] = useState(0);
    const [delay, setDelay] = useState<number | null>(null);
    const [reduceMotion, setReduceMotion] = useState(false);

    // pinch zoom (the transform is applied straight to the DOM by the hook)
    const zoomRef = useRef<HTMLDivElement>(null);
    const { scale: zoomScale, reset: resetZoom, zoomBy, panTo } = useZoom(boxRef, zoomRef);
    // the round "reset zoom" button shows while you zoom, then fades to clear; a touch or click brings it back for a moment
    const [zoomBtnAwake, setZoomBtnAwake] = useState(false);
    const zoomBtnTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const wakeZoomBtn = () => {
        setZoomBtnAwake(true);
        if (zoomBtnTimer.current) clearTimeout(zoomBtnTimer.current);
        zoomBtnTimer.current = setTimeout(() => setZoomBtnAwake(false), 2200);
    };
    useEffect(() => {
        if (zoomScale > 1.01) wakeZoomBtn();
        else {
            setZoomBtnAwake(false);
            if (zoomBtnTimer.current) clearTimeout(zoomBtnTimer.current);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [zoomScale]);
    useEffect(() => () => {
        if (zoomBtnTimer.current) clearTimeout(zoomBtnTimer.current);
    }, []);

    // search
    const [searchOpen, setSearchOpen] = useState(false);
    const [query, setQuery] = useState('');
    const [wantIndex, setWantIndex] = useState(false);
    const [indexInfo, setIndexInfo] = useState({ filled: 0, total: 0, done: false });
    const indexRef = useRef<SearchIndex | null>(null);
    const [highlight, setHighlight] = useState<(HighlightTarget & { page: number }) | null>(null);
    const highlightToken = useRef(0);

    // navigation + gestures
    const [pending, setPending] = useState<number | null>(null); // page a flip is heading to
    const [holdHud, setHoldHud] = useState<HoldHud | null>(null);
    const [skipHud, setSkipHud] = useState<SkipHud | null>(null);

    // day / night and eye comfort
    const [theme, setTheme] = useState<ThemeChoice>('auto');
    const [systemLight, setSystemLight] = useState(false);
    const [comfort, setComfort] = useState(false);
    const [comfortLevel, setComfortLevel] = useState(40);
    const [comfortAuto, setComfortAuto] = useState(false);
    const [invertPages, setInvertPages] = useState(true);
    const [flipBlur, setFlipBlur] = useState(true);
    const [hour, setHour] = useState(12);

    // pages tray, image editor and edits to the page list
    const [trayOpen, setTrayOpen] = useState(false);
    const [imageEditing, setImageEditing] = useState(false);
    const [annotating, setAnnotating] = useState(false);
    /** the pages of the page editor's window: the page it was opened on and every page added from it (Canva-style stack) */
    const [annotIds, setAnnotIds] = useState<string[]>([]);
    /** the book as it was when the page editor opened: Cancel goes back to it, so nothing from the window reaches the PDF */
    const annotStart = useRef<{ items: PageItem[]; history: number; sel: number } | null>(null);
    const [sel, setSel] = useState(0); // selected page (0-based, pages of the file only)
    const selRef = useRef(0);
    selRef.current = sel;
    const [insertMode, setInsertMode] = useState<InsertMode>('after');
    /** several files added to an open book: the drop box opens in the middle of the screen, to put them in order first */
    const [binFiles, setBinFiles] = useState<File[] | null>(null);
    const binRef = useRef<MediaBinHandle>(null);
    const stageFiles = (files: File[]) => {
        if (!files.length) return;
        if (binRef.current) binRef.current.add(files); // already open: more files join it
        else setBinFiles(files);
    };
    const [exporting, setExporting] = useState<{ done: number; total: number } | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [undoCount, setUndoCount] = useState(0);
    const historyRef = useRef<PageItem[][]>([]);
    const focusRef = useRef<number | null>(null);

    const editingRef = useRef(false);
    const editorOpenRef = useRef(false); // an image or page editor is open (it handles its own Escape)
    useEffect(() => {
        editingRef.current = editing || searchOpen || trayOpen || imageEditing || annotating || !!binFiles; // while a panel is open, page shortcuts stay quiet
        editorOpenRef.current = imageEditing || annotating;
    }, [editing, searchOpen, trayOpen, imageEditing, annotating, binFiles]);

    /* ---------- derived page numbers ---------- */
    const covers = !!doc && design.covers;
    const lead = covers ? LEAD : 0;
    const count = doc?.pageCount ?? 0; // real pages
    const pad = covers && count % 2 === 1 ? 1 : 0;
    const total = !doc ? 0 : covers ? lead + count + pad + 2 : count;

    /* ---------- remembered preferences ---------- */
    useEffect(() => {
        try {
            const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
            if (typeof p.wpm === 'number') setWpm(Math.min(1000, Math.max(1, Math.round(p.wpm))));
            if (typeof p.hidden === 'boolean') setHidden(p.hidden);
            if (p.modeV2 === 'auto' || p.modeV2 === 'single' || p.modeV2 === 'double') setMode(p.modeV2);
            if (p.theme === 'auto' || p.theme === 'day' || p.theme === 'night') setTheme(p.theme);
            if (typeof p.comfort === 'boolean') setComfort(p.comfort);
            if (typeof p.comfortLevel === 'number') setComfortLevel(Math.min(100, Math.max(0, Math.round(p.comfortLevel))));
            if (typeof p.comfortAuto === 'boolean') setComfortAuto(p.comfortAuto);
            if (typeof p.invertPages === 'boolean') setInvertPages(p.invertPages);
            if (typeof p.flipBlur === 'boolean') setFlipBlur(p.flipBlur);
            if (p.view === 'book' || p.view === 'scroll') setView(p.view);
        } catch {
            /* ignore */
        }
        setMounted(true);
    }, []);

    useEffect(() => {
        if (!mounted) return;
        try {
            localStorage.setItem(PREFS_KEY, JSON.stringify({ wpm, hidden, modeV2: mode, theme, comfort, comfortLevel, comfortAuto, invertPages, flipBlur, view }));
        } catch {
            /* ignore */
        }
    }, [wpm, hidden, mode, theme, comfort, comfortLevel, comfortAuto, invertPages, flipBlur, view, mounted]);

    /* ---------- day / night ---------- */
    useEffect(() => {
        const mq = window.matchMedia('(prefers-color-scheme: light)');
        const update = () => setSystemLight(mq.matches);
        update();
        mq.addEventListener('change', update);
        return () => mq.removeEventListener('change', update);
    }, []);

    // 'auto' follows the Pacewise theme (data-theme on <html>: dark / light / sepia) so the book matches the app
    const [appTheme, setAppTheme] = useState<string | null>(null);
    useEffect(() => {
        const html = document.documentElement;
        const update = () => setAppTheme(html.dataset.theme ?? null);
        update();
        const mo = new MutationObserver(update);
        mo.observe(html, { attributes: true, attributeFilter: ['data-theme'] });
        return () => mo.disconnect();
    }, []);
    const autoNight = appTheme ? appTheme === 'dark' : !systemLight;
    const sepia = theme === 'auto' && appTheme === 'sepia';

    const night = theme === 'night' || (theme === 'auto' && autoNight);

    // the colours switch on the reader's own container, so the rest of Pacewise keeps its own theme
    useEffect(() => {
        if (readerRef.current) readerRef.current.dataset.rtheme = night ? 'night' : sepia ? 'sepia' : 'day';
    }, [night, sepia]);

    /* ---------- eye comfort: manual, or automatic from 7 pm to 7 am ---------- */
    useEffect(() => {
        const tick = () => setHour(new Date().getHours());
        tick();
        const t = setInterval(tick, 60_000);
        return () => clearInterval(t);
    }, []);
    const comfortActive = comfort || (comfortAuto && (hour >= 19 || hour < 7));
    const warm = `rgba(255, ${Math.round(200 - comfortLevel * 0.9)}, ${Math.round(150 - comfortLevel * 1.2)}, ${(0.25 + 0.55 * (comfortLevel / 100)).toFixed(2)})`;

    /* ---------- remember the cover design of each book ---------- */
    useEffect(() => {
        if (!doc) return undefined;
        const t = setTimeout(() => saveDesign(doc.key, design), 400);
        return () => clearTimeout(t);
    }, [design, doc]);

    /* ---------- accessibility: shorter flip for people who prefer reduced motion ---------- */
    useEffect(() => {
        const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
        const update = () => setReduceMotion(mq.matches);
        update();
        mq.addEventListener('change', update);
        return () => mq.removeEventListener('change', update);
    }, []);

    /* ---------- free the PDF when leaving the page ---------- */
    useEffect(
        () => () => {
            const d = docRef.current;
            releaseSources(d);
        },
        []
    );

    /* ---------- size of the reading surface ---------- */
    useEffect(() => {
        const el = boxRef.current;
        if (!el) return undefined;
        const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    /* ---------- zoom (full screen) ---------- */
    const zoomedRef = useRef(false);
    useEffect(() => {
        zoomedRef.current = zoomed;
    }, [zoomed]);

    const toggleZoom = useCallback(async () => {
        const el = readerRef.current as FsElement | null;
        if (!el) return;

        if (zoomedRef.current || fullscreenElement()) {
            setZoomed(false);
            try {
                const d = document as FsDocument;
                if (document.fullscreenElement) await document.exitFullscreen();
                else if (d.webkitFullscreenElement) d.webkitExitFullscreen?.();
            } catch {
                /* ignore */
            }
            return;
        }

        // The CSS "fill the whole window" state is the fallback where the Fullscreen API
        // is missing (iPhone Safari) or refused.
        setZoomed(true);
        try {
            if (el.requestFullscreen) await el.requestFullscreen();
            else el.webkitRequestFullscreen?.();
        } catch {
            /* keep the CSS fallback */
        }
    }, []);

    const toggleZoomRef = useRef(toggleZoom);
    useEffect(() => {
        toggleZoomRef.current = toggleZoom;
    }, [toggleZoom]);

    useEffect(() => {
        // the user left full screen with Esc or a browser gesture
        const onChange = () => {
            if (!fullscreenElement()) setZoomed(false);
        };
        document.addEventListener('fullscreenchange', onChange);
        document.addEventListener('webkitfullscreenchange', onChange);
        return () => {
            document.removeEventListener('fullscreenchange', onChange);
            document.removeEventListener('webkitfullscreenchange', onChange);
        };
    }, []);

    /* ---------- rotation ---------- */
    const rotate = (dir: -1 | 1) => {
        resetZoom();
        setRotation((r) => (((r + dir * 90) % 360) + 360) % 360);
    };

    /* ---------- opening files (several images and PDFs make one book) ---------- */
    const openFiles = useCallback(
        async (files: File[]) => {
            if (files.length === 0) return;
            setError(null);
            setNotice(null);
            setPlaying(false);
            setEditing(false);
            setSearchOpen(false);
            setQuery('');
            setWantIndex(false);
            setHighlight(null);
            setPending(null);
            setTrayOpen(false);
            setImageEditing(false);
            setAnnotating(false);
            flipperRef.current?.stop();
            skipperRef.current?.cancel();
            resetZoom();
            setBusy({ msg: 'Opening…' });
            try {
                const { doc: loaded, warnings } = await loadFiles(files, (msg, p) => setBusy({ msg, p }));
                openedFilesRef.current = files; // a text / EPUB book is saved as its files (see the saving below)
                const old = docRef.current;
                docRef.current = loaded;
                historyRef.current = [];
                setUndoCount(0);
                setCurrent(0);
                setVisible([0]);
                setSel(0);
                setDesign(loadDesign(loaded.key, loaded.title) ?? defaultDesign(loaded.title));
                setDoc(loaded);
                if (warnings.length) setNotice(`Skipped: ${warnings.join(' ')}`);
                setTimeout(() => releaseSources(old), 800);
            } catch (e) {
                setError(e instanceof Error ? e.message : 'Could not open these files.');
            } finally {
                setBusy(null);
            }
        },
        [resetZoom]
    );

    const router = useRouter();
    const startedRef = useRef(false);
    // a PDF added from elsewhere in Pacewise arrives here and opens straight away as a flip book
    useEffect(() => {
        if (startedRef.current) return; // once (development runs effects twice; the files are already taken)
        startedRef.current = true;
        const files = takePendingFiles();
        if (files.length) {
            void openFiles(files);
            return;
        }
        // nothing new to open (e.g. the page was refreshed): the book saved in this browser opens again, as it was
        void (async () => {
            setBusy({ msg: 'Opening…' });
            try {
                const saved = await loadSavedBook(Date.now());
                if (saved && 'files' in saved) {
                    setBusy(null);
                    await openFiles(saved.files);
                    return;
                }
                if (saved && 'doc' in saved) {
                    const loaded = saved.doc;
                    docRef.current = loaded;
                    historyRef.current = [];
                    setUndoCount(0);
                    setCurrent(0);
                    setVisible([0]);
                    setSel(0);
                    setDesign(loadDesign(loaded.key, loaded.title) ?? defaultDesign(loaded.title));
                    setDoc(loaded);
                    // the page editor that was open before the refresh opens again (in its document editor if it was)
                    try {
                        const open = JSON.parse(localStorage.getItem(`reader.editing.${sessionManager.activeUserId()}`) || 'null') as { itemId?: string; doc?: boolean } | null;
                        const at = open?.itemId ? loaded.items.findIndex((x) => x.id === open.itemId) : -1;
                        if (at >= 0) {
                            setSel(at);
                            setAnnotIds([loaded.items[at].id]);
                            annotStart.current = { items: loaded.items, history: 0, sel: at };
                            setResumeDoc(!!open?.doc);
                            setAnnotating(true);
                        }
                    } catch {
                        /* nothing to reopen */
                    }
                    return;
                }
            } catch {
                /* the saved book could not be read: as before, back to the home page */
            } finally {
                setBusy(null);
            }
            router.replace('/'); // nothing to open: the flip book has no start page of its own, Pacewise's home is it
        })();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // The open book is kept in this browser after every change, so a refresh reopens it (lib/flipreader/bookStore.ts).
    useEffect(() => {
        if (!doc) return undefined;
        const t = setTimeout(() => {
            void saveBook(doc, openedFilesRef.current).catch(() => undefined);
        }, 600);
        return () => clearTimeout(t);
    }, [doc]);

    // No book (the files could not be opened): back to Pacewise's home page, after the error has been read.
    useEffect(() => {
        if (doc || busy || !error) return undefined;
        const t = setTimeout(() => router.replace('/'), 3000);
        return () => clearTimeout(t);
    }, [doc, busy, error, router]);

    /**
     * Files chosen with the folder button (or dropped on the book). When a book with pages is open they are added
     * after its last page, so nothing that is already in the book is lost; otherwise they open as a new book.
     */
    const addOrOpen = async (files: File[]) => {
        if (files.length === 0) return;
        const cur = docRef.current;
        if (!cur || cur.kind !== 'pages' || cur.items.length === 0) {
            await openFiles(files);
            return;
        }
        if (files.length > 1) {
            // several files: the drop box opens with them, to be put in order, then inserted
            stageFiles(files);
            return;
        }
        setError(null);
        setNotice(null);
        setBusy({ msg: 'Adding pages…' });
        try {
            const { items: add, sources, warnings } = await loadPagesFromFiles(files, (msg, p) => setBusy({ msg, p }));
            if (warnings.length) setNotice(`Skipped: ${warnings.join(' ')}`);
            if (add.length === 0) return;
            const at = cur.items.length; // continues from the next page
            editPages((items) => insertAt(items, items.length, add), sources, at); // and the book turns to the first new page
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Could not add these files.');
        } finally {
            setBusy(null);
        }
    };

    const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(e.target.files ?? []);
        e.target.value = ''; // allow choosing the same file again
        void addOrOpen(files);
    };

    const onDrop = (e: React.DragEvent) => {
        e.preventDefault();
        setDragOver(false);
        void addOrOpen(Array.from(e.dataTransfer.files ?? []));
    };

    const pickFile = () => fileRef.current?.click();

    /* ---------- cover editing ---------- */
    const patchDesign = (patch: Partial<CoverDesign>) => setDesign((d) => ({ ...d, ...patch }));
    const resetDesign = () => doc && setDesign(defaultDesign(doc.title));

    /* ---------- navigation ---------- */
    const api = () => bookRef.current?.pageFlip();
    /** scroll view: the page in view (0-based, pages of the file only) */
    const scrollPage = () => Math.min(Math.max(0, current - lead), Math.max(0, count - 1));
    const goNext = () => (view === 'scroll' ? scrollRef.current?.scrollToPage(scrollPage() + 1) : void api()?.flipNext());
    const goPrev = () => (view === 'scroll' ? scrollRef.current?.scrollToPage(scrollPage() - 1) : void api()?.flipPrev());
    // the page box counts real pages only (covers are not numbered)
    const gotoPage = (n: number) => (view === 'scroll' ? scrollRef.current?.scrollToPage(n - 1) : api()?.flip(n - 1 + lead));

    /* ---------- go to any page (whole-book index). Far jumps animate only the last sheet. ---------- */
    const navigate = (abs: number) => {
        if (view === 'scroll') {
            scrollRef.current?.scrollToPage(abs - lead);
            return;
        }
        const target = Math.min(Math.max(0, abs), Math.max(0, total - 1));
        setPending(target); // start drawing the destination right away
        bookRef.current?.pageFlip().flip(target);
    };

    useEffect(() => {
        if (pending !== null && visible.includes(pending)) setPending(null);
    }, [visible, pending]);

    /* ---------- search ---------- */
    const openSearch = () => {
        if (!doc) return;
        setSearchOpen(true);
        setWantIndex(true); // starts reading the text of every page
    };

    useEffect(() => {
        if (!doc || !wantIndex) return undefined;
        const index = getIndex(doc);
        indexRef.current = index;
        setIndexInfo({ filled: index.filled, total: index.total, done: index.done });
        const signal = { cancelled: false };
        let last = 0;
        void buildIndex(doc, index, signal, (filled, totalPages) => {
            const now = performance.now();
            if (filled >= totalPages || now - last > 150) {
                last = now;
                setIndexInfo({ filled, total: totalPages, done: filled >= totalPages });
            }
        });
        return () => {
            signal.cancelled = true;
        };
    }, [doc, wantIndex]);

    /**
     * Brings a search match into view, like Preview / Books: waits for the page turn (or scroll) to finish and the
     * match to be drawn, then (zoomed in) glides it to the middle of the free part of the screen — not under the
     * search panel — or (a scrolling view) scrolls just enough to show it there. A newer result cancels an older one.
     */
    const revealRun = useRef(0);
    const zoomScaleRef = useRef(zoomScale);
    zoomScaleRef.current = zoomScale;
    const revealHit = (token: number) => {
        const run = ++revealRun.current;
        const until = performance.now() + 6000;
        let last: DOMRect | null = null;
        let still = 0;
        const step = () => {
            if (run !== revealRun.current) return; // a newer result was opened
            if (performance.now() > until) return;
            const state = viewRef.current !== 'scroll' ? api()?.getState() : 'read';
            const flipping = state === 'flipping' || state === 'user_fold';
            const mark = Array.from(boxRef.current?.querySelectorAll<HTMLElement>(`[data-token="${token}"]`) ?? []).find((m) => m.getBoundingClientRect().width > 0);
            if (!mark || flipping) {
                last = null;
                still = 0;
                requestAnimationFrame(step);
                return;
            }
            // wait until the match has stopped moving (page turn, smooth scroll and drawing all finished)
            const r = mark.getBoundingClientRect();
            if (last && Math.abs(r.left - last.left) < 0.5 && Math.abs(r.top - last.top) < 0.5) still++;
            else still = 0;
            last = r;
            if (still < 4) {
                requestAnimationFrame(step);
                return;
            }
            bring(mark, r);
        };
        requestAnimationFrame(step);
    };
    /** the free part of the reader: the whole reader, minus the search panel when it covers one side */
    const freeArea = () => {
        const box = boxRef.current?.getBoundingClientRect();
        if (!box) return null;
        let { left, right } = box;
        const panel = boxRef.current?.querySelector('.rd-search')?.getBoundingClientRect();
        if (panel && panel.width > 0 && panel.right > left && panel.left < right) {
            // use the wider side next to the panel
            if (panel.left - left >= right - panel.right) right = Math.max(left + 120, panel.left - 12);
            else left = Math.min(right - 120, panel.right + 12);
        }
        return { left, right, top: box.top, bottom: box.bottom, cx: (left + right) / 2, cy: (box.top + box.bottom) / 2 };
    };
    const bring = (mark: HTMLElement, r: DOMRect) => {
        const area = freeArea();
        if (!area) return;
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const shown = r.left >= area.left + 16 && r.right <= area.right - 16 && r.top >= area.top + 24 && r.bottom <= area.bottom - 24;
        // scroll mode: one move straight to the match, from where it sits on its page
        const pageEl = viewRef.current === 'scroll' ? mark.closest<HTMLElement>('.rd-scroll-page') : null;
        const scroller = pageEl?.closest<HTMLElement>('.rd-scroll');
        if (pageEl && scroller && zoomScaleRef.current <= 1.01) {
            if (shown) return;
            const p = pageEl.getBoundingClientRect();
            const v = scroller.getBoundingClientRect();
            const i = Number(pageEl.dataset.page) - 1;
            scrollRef.current?.scrollToPoint(i, cx - p.left, cy - p.top, Math.min(Math.max(area.cx - v.left, 60), v.width - 60), v.height / 2);
            return;
        }
        // zoomed in: glide the match into the free area
        if (zoomScaleRef.current > 1.01) {
            if (!shown) panTo(cx, cy, area.cx, area.cy);
            return;
        }
        if (shown) return;
        // a scrolling view (scroll mode, a long text page): scroll only that area, never the reader's fixed frames
        let sc: HTMLElement | null = mark.parentElement;
        while (sc && sc !== boxRef.current) {
            const cs = getComputedStyle(sc);
            if (/(auto|scroll)/.test(cs.overflowY + cs.overflowX) && (sc.scrollHeight > sc.clientHeight + 1 || sc.scrollWidth > sc.clientWidth + 1)) break;
            sc = sc.parentElement;
        }
        if (!sc || sc === boxRef.current) return;
        const v = sc.getBoundingClientRect();
        const tx = Math.max(v.left, area.left) / 2 + Math.min(v.right, area.right) / 2;
        const ty = (v.top + v.bottom) / 2;
        const needX = r.left < Math.max(v.left, area.left) || r.right > Math.min(v.right, area.right);
        sc.scrollBy({ top: cy - ty, left: needX ? cx - tx : 0, behavior: 'smooth' });
    };

    const openHit = (hit: Hit) => {
        setPlaying(false);
        const token = ++highlightToken.current;
        setHighlight({ page: hit.page, q: hit.q, occurrence: hit.occurrence, token });
        // scroll mode: no scrolling yet — the match's page is drawn where it is, the match measured, then one move
        // straight to it (going to the page's top first made the view jump up and then down to the match)
        if (view !== 'scroll') navigate(hit.page + lead);
        revealHit(token);
        if (window.innerWidth < 760) setSearchOpen(false); // small screens: get the panel out of the way
    };

    /* ---------- editing the page list (image and PDF books) ---------- */
    const pagesDoc = doc?.kind === 'pages' ? doc : null;

    /** Applies a change to the page list, remembering the old list so it can be undone. */
    const editPages = (build: (items: PageItem[]) => PageItem[], extra: Source[] = [], focus?: number) => {
        const cur = docRef.current;
        if (!cur || cur.kind !== 'pages') return;
        const items = build(cur.items);
        if (items === cur.items) return;
        historyRef.current.push(cur.items);
        if (historyRef.current.length > 40) historyRef.current.shift();
        setUndoCount(historyRef.current.length);
        const next = withItems(cur, items, extra);
        docRef.current = next;
        if (focus !== undefined) focusRef.current = Math.min(Math.max(0, focus), Math.max(0, items.length - 1));
        setHighlight(null); // match positions refer to the old page list
        // in the page editor, its page moves with the new list in the same render (not one render later, which briefly
        // opened the editor on another page and reloaded it, e.g. after deleting a page above it)
        if (annotating && focusRef.current !== null) setSel(focusRef.current);
        setDoc(next);
    };

    // once the book shows the new page list, go to the page that was just added / moved
    useEffect(() => {
        const f = focusRef.current;
        if (f === null) return;
        focusRef.current = null;
        setSel(f);
        navigate(f + lead);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [doc && doc.kind === 'pages' ? doc.rev : -1]);

    const pageDelete = () => editPages((items) => removeAt(items, sel), [], Math.min(sel, (docRef.current?.pageCount ?? 1) - 2));
    /**
     * A code / text page edited in the preview: drawn again from its text (keeping its line numbers, what was put on
     * it and its place); if it no longer fits on one page, the rest goes on new pages right after it. All text removed:
     * the page goes.
     */
    const pageSaveCode = async (index: number, text: string) => {
        const it = docRef.current?.kind === 'pages' ? docRef.current.items[index] : undefined;
        if (!it || it.type !== 'image' || !it.src.code) return;
        const code = it.src.code;
        const id = it.id;
        if (!text.trim()) {
            editPages((items) => items.filter((x) => x.id !== id), [], index < sel ? sel - 1 : sel);
            return;
        }
        const srcs = await codeTextToPages(text, code.name, code.firstLine);
        const [first, ...rest] = srcs;
        const added = rest.map((src) => imageItem(src));
        editPages(
            (items) => {
                const at = items.findIndex((x) => x.id === id);
                if (at < 0) return items;
                const next = items.slice();
                next.splice(at, 1, { ...imageItem(first), id, overlays: it.overlays, hidden: it.hidden }, ...added);
                return next;
            },
            srcs,
            index < sel ? sel + added.length : sel
        );
    };
    /** a document page edited in the page preview: replaced by its new picture(s), a longer text adds pages after it */
    const pageSaveDoc = (index: number, srcs: ImageSource[]) => {
        const it = docRef.current?.kind === 'pages' ? docRef.current.items[index] : undefined;
        if (!it || srcs.length === 0) return;
        const id = it.id;
        const [first, ...rest] = srcs;
        const added = rest.map((src) => imageItem(src));
        editPages(
            (items) => {
                const at = items.findIndex((x) => x.id === id);
                if (at < 0) return items;
                const next = items.slice();
                next.splice(at, 1, { ...imageItem(first), id, overlays: it.overlays, hidden: it.hidden }, ...added);
                return next;
            },
            srcs,
            index < sel ? sel + added.length : sel
        );
    };
    /** after a refresh: the page editor reopens in its document editor (it was open there) */
    const [resumeDoc, setResumeDoc] = useState(false);
    useEffect(() => {
        if (!annotating) setResumeDoc(false);
    }, [annotating]);
    /** Which editor "+" opens: the canvas page editor, or straight into its document editor. Remembered. */
    const [addMode, setAddMode] = useState<'canvas' | 'doc'>(() => {
        try {
            return typeof window !== 'undefined' && localStorage.getItem('reader.addMode') === 'doc' ? 'doc' : 'canvas';
        } catch {
            return 'canvas';
        }
    });
    const toggleAddMode = () =>
        setAddMode((m) => {
            const next = m === 'doc' ? 'canvas' : 'doc';
            try {
                localStorage.setItem('reader.addMode', next);
            } catch {
                /* storage blocked: the choice lasts for this visit */
            }
            return next;
        });
    /** Add to page (the pages strip's button, or the + at the bottom right): the page editor on the selected page */
    const openAnnotate = () => {
        const it = pagesDoc?.items[sel];
        setAnnotIds(it ? [it.id] : []);
        annotStart.current = pagesDoc ? { items: pagesDoc.items, history: historyRef.current.length, sel } : null;
        setAnnotating(true);
    };
    /** several pages at once (picked together in the pages strip, or dragged out of it): one step to undo */
    const pageDeleteMany = (indices: number[]) => {
        const gone = new Set(indices);
        if (!gone.size) return;
        const before = indices.filter((i) => i < sel).length;
        editPages((items) => items.filter((_, i) => !gone.has(i)), [], sel - before);
    };
    /**
     * The chosen pages (in their order) moved to just after page `after` (1-based; 0 = to the very beginning).
     * If that page is one of the moved ones, they go after the nearest page before it that stays. One step to undo.
     */
    const pageMoveMany = (indices: number[], after: number) => {
        const moving = new Set(indices);
        if (!moving.size) return;
        const cur = docRef.current;
        if (!cur || cur.kind !== 'pages') return;
        let anchor = Math.min(after, cur.items.length) - 1; // index of the page they go after (-1: the beginning)
        while (anchor >= 0 && moving.has(anchor)) anchor--;
        const anchorId = anchor >= 0 ? cur.items[anchor].id : null;
        const picked = cur.items.filter((_, i) => moving.has(i));
        const rest = cur.items.filter((_, i) => !moving.has(i));
        const at = anchorId ? rest.findIndex((it) => it.id === anchorId) + 1 : 0;
        editPages((items) => {
            if (items !== cur.items) return items;
            const next = rest.slice();
            next.splice(at, 0, ...picked);
            return next.every((it, i) => it === items[i]) ? items : next;
        }, [], at);
    };
    /** while editing, how many pages fill the width behind the tray (null: as large as the height allows) */
    const [stripN, setStripN] = useState<number | null>(() => {
        if (typeof window === 'undefined') return null;
        const n = Number(localStorage.getItem('reader.stripPages'));
        return Number.isInteger(n) && n >= 1 && n <= 12 ? n : null;
    });
    const setStrip = (n: number | null) => {
        const v = n === null ? null : Math.max(1, Math.min(12, n));
        setStripN(v);
        try {
            if (v === null) localStorage.removeItem('reader.stripPages');
            else localStorage.setItem('reader.stripPages', String(v));
        } catch {
            /* private mode: not remembered */
        }
    };
    /** how many pages show across when fitted to the height */
    const stripAuto = Math.max(1, Math.min(12, Math.round((box.w - 48 + 16) / (Math.max(120, box.h - 48) / ((doc && 'ratio' in doc && doc.ratio) || 1.414) + 16))));
    const pageMove = (dir: -1 | 1) => editPages((items) => moveItem(items, sel, dir), [], sel + dir);
    /** pages tray: a page dragged to any place */
    const pageReorder = (from: number, to: number) =>
        editPages(
            (items) => {
                const next = items.slice();
                const [it] = next.splice(from, 1);
                next.splice(Math.max(0, Math.min(next.length, to)), 0, it);
                return next;
            },
            [],
            to
        );
    const pageDuplicate = () => editPages((items) => insertAt(items, sel + 1, [duplicateItem(items[sel])]), [], sel + 1);
    const pageEditApply = (edit: ImageEdit) => {
        editPages((items) => items.map((it, i) => (i === sel && it.type === 'image' ? { ...it, edit } : it)), [], sel);
        setImageEditing(false);
    };

    /* The page editor's handlers read the page it is on from `selRef`, not `sel`: the editor may call one from an
       earlier render (e.g. Apply after its document was baked), and the page can have moved since (a kept blank page). */
    /** This page's layers, plus any pages a document written on it runs on to (added right after it). */
    const withAnnotation = (items: PageItem[], overlays: Overlay[], extraPages: ImageSource[]) => {
        const next = items.map((it, i) => (i === selRef.current ? { ...it, overlays } : it));
        if (!extraPages.length) return next;
        const added = extraPages.map((src) => imageItem(src));
        addToWindow(added.map((a) => a.id)); // pages a document runs on to belong to the editor's window too
        return insertAt(next, selRef.current + 1, added);
    };
    const addToWindow = (ids: string[]) => setAnnotIds((cur) => [...cur, ...ids.filter((id) => !cur.includes(id))]);

    const pageAnnotateApply = (overlays: Overlay[], extraPages: ImageSource[] = []) => {
        editPages((items) => withAnnotation(items, overlays, extraPages), extraPages, selRef.current);
        annotStart.current = null; // applied: the window's pages are now part of the PDF
        setAnnotating(false);
    };

    /** Keep what was added to this page, then open the previous (-1) or next (+1) page in the editor. */
    const pageAnnotateGo = (overlays: Overlay[], delta: number, extraPages: ImageSource[] = []) => {
        const n = (pagesDoc?.items.length ?? 0) + extraPages.length;
        const to = selRef.current + delta;
        if (to < 0 || to >= n) return;
        editPages((items) => withAnnotation(items, overlays, extraPages), extraPages, to);
    };

    /**
     * From the page editor: keep this page's work, put a new page right after it (after any pages its document runs on
     * to) and open that page in the editor, like Canva's add / duplicate page. `blank` is a white page; without it the
     * current page is copied with everything on it.
     */
    const pageAnnotateInsert = (overlays: Overlay[], extraPages: ImageSource[] = [], blank?: ImageSource) => {
        const at = selRef.current + 1 + extraPages.length;
        editPages(
            (items) => {
                const next = withAnnotation(items, overlays, extraPages);
                const added = blank ? imageItem(blank) : duplicateItem(next[selRef.current]);
                addToWindow([added.id]);
                return insertAt(next, at, [added]);
            },
            blank ? [...extraPages, blank] : extraPages,
            at
        );
    };

    /** From the page editor: code / text files become pages (as many as they need) right after this page, in the window. */
    const pageAnnotateInsertPages = (overlays: Overlay[], extraPages: ImageSource[] = [], srcs: ImageSource[]) => {
        if (srcs.length === 0) return;
        const at = selRef.current + 1 + extraPages.length;
        editPages(
            (items) => {
                const next = withAnnotation(items, overlays, extraPages);
                const added = srcs.map((src) => imageItem(src));
                addToWindow(added.map((a) => a.id));
                return insertAt(next, at, added);
            },
            [...extraPages, ...srcs],
            selRef.current // the editor stays on its page (no reload of the window); the new pages show up after it
        );
    };

    /** From the page editor's page bar: keep this page's work and hide / show the page (left out of the book and the PDF). */
    const pageAnnotateHide = (overlays: Overlay[], hidden: boolean) => {
        editPages((items) => items.map((it, i) => (i === selRef.current ? { ...it, overlays, hidden } : it)), [], selRef.current);
    };

    /**
     * From a page in the page editor's stack (not the one being edited): hide / show it, lock / unlock everything on it,
     * duplicate it, delete it or add a blank page after it. The editor stays on its own page (only its number may move).
     */
    const pageWindowOp = (op: 'hide' | 'show' | 'lock' | 'unlock' | 'duplicate' | 'delete' | 'blank', index: number, blank?: ImageSource) => {
        const cur = docRef.current;
        if (!cur || cur.kind !== 'pages' || !cur.items[index] || index === sel) return;
        const target = cur.items[index];
        const after = index < sel ? sel + 1 : sel; // the edited page's place once a page is added before it
        if (op === 'hide' || op === 'show') {
            editPages((items) => items.map((it, i) => (i === index ? { ...it, hidden: op === 'hide' } : it)), [], sel);
        } else if (op === 'lock' || op === 'unlock') {
            editPages((items) => items.map((it, i) => (i === index ? { ...it, overlays: it.overlays.map((o) => ({ ...o, locked: op === 'lock' })) } : it)), [], sel);
        } else if (op === 'duplicate') {
            const copy = duplicateItem(target);
            addToWindow([copy.id]);
            editPages((items) => insertAt(items, index + 1, [copy]), [], after);
        } else if (op === 'blank' && blank) {
            const page = imageItem(blank);
            addToWindow([page.id]);
            editPages((items) => insertAt(items, index + 1, [page]), [blank], after);
        } else if (op === 'delete' && cur.items.length > 1) {
            editPages((items) => removeAt(items, index), [], index < sel ? sel - 1 : sel);
        }
    };

    /**
     * Cancel in the page editor: the window is separate from the PDF until Apply, so everything done in it (new and
     * duplicated pages, hidden / locked pages, edits on any of its pages) is dropped and the book is as it was.
     */
    /** Deleting the page being edited: go to the nearest other page of the window (never into the rest of the PDF). */
    const pageAnnotateDelete = () => {
        const cur = docRef.current;
        if (!cur || cur.kind !== 'pages' || cur.items.length <= 1) return;
        const gone = cur.items[sel].id;
        const rest = cur.items.map((it, i) => ({ id: it.id, i })).filter((w) => w.id !== gone && annotIds.includes(w.id));
        if (rest.length === 0) {
            // the window's only page: delete it and close the editor, as before
            annotStart.current = null;
            setAnnotating(false);
            pageDelete();
            return;
        }
        const next = rest.find((w) => w.i > sel) ?? rest[rest.length - 1];
        setAnnotIds((ids) => ids.filter((id) => id !== gone));
        editPages((items) => removeAt(items, sel), [], next.i > sel ? next.i - 1 : next.i);
    };

    /** Document mode, leaving it: the written page becomes the page being edited (same page, its layers kept). */
    const pageAnnotateReplace = (src: ImageSource) => {
        const sel = selRef.current; // the page the editor is on now (see selRef)
        const cur = docRef.current?.kind === 'pages' ? docRef.current.items[sel] : undefined;
        if (cur?.type === 'image' && cur.src.spacer && cur.overlays.length === 0) {
            // a blank page from the pages strip stays: the document goes on a new page right after it (the editor
            // stays on the document, which keeps this item's id; the blank page comes back before it as a new item)
            editPages(
                (items) => {
                    const it = items[sel];
                    const written = { ...imageItem(src), id: it.id, overlays: it.overlays, hidden: it.hidden };
                    const kept = imageItem(cur.src);
                    return [...items.slice(0, sel), kept, written, ...items.slice(sel + 1)];
                },
                [src],
                sel + 1
            );
            selRef.current = sel + 1; // before the next render: an Apply already under way goes to the document's page
            return;
        }
        editPages((items) => items.map((it, i) => (i === sel ? { ...imageItem(src), id: it.id, overlays: it.overlays, hidden: it.hidden } : it)), [src], sel);
    };

    const pageAnnotateCancel = () => {
        const start = annotStart.current;
        const cur = docRef.current;
        annotStart.current = null;
        setAnnotating(false);
        if (!start || !cur || cur.kind !== 'pages' || cur.items === start.items) return;
        historyRef.current.length = Math.min(historyRef.current.length, start.history);
        setUndoCount(historyRef.current.length);
        const next = withItems(cur, start.items);
        docRef.current = next;
        focusRef.current = Math.min(start.sel, start.items.length - 1);
        setHighlight(null);
        setDoc(next);
    };

    const undoPages = () => {
        const prev = historyRef.current.pop();
        const cur = docRef.current;
        if (!prev || !cur || cur.kind !== 'pages') return;
        setUndoCount(historyRef.current.length);
        const next = withItems(cur, prev);
        docRef.current = next;
        focusRef.current = Math.min(sel, prev.length - 1);
        setHighlight(null);
        setDoc(next);
    };

    const pageAdd = async (files: File[]) => {
        const cur = docRef.current;
        if (!cur || cur.kind !== 'pages') return;
        setBusy({ msg: 'Adding pages…' });
        try {
            const { items: add, sources, warnings } = await loadPagesFromFiles(files, (msg, p) => setBusy({ msg, p }));
            if (warnings.length) setNotice(`Skipped: ${warnings.join(' ')}`);
            if (add.length === 0) return;
            const at = insertMode === 'end' || cur.items.length === 0 ? cur.items.length : insertMode === 'before' ? sel : sel + 1;
            editPages((items) => insertAt(items, at, add), sources, at);
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Could not add these files.');
        } finally {
            setBusy(null);
        }
    };

    /** Pages strip: a white page the shape of the book's pages, put where "Before / After page / At the end" says. */
    /** the blank page added last: the next one goes right after it (the book turning to show it must not split them) */
    const lastBlank = useRef<string | null>(null);
    const pageAddBlank = async () => {
        const cur = docRef.current;
        if (!cur || cur.kind !== 'pages') return;
        // where it goes is decided now, from the page chosen at the click (not after the picture is made)
        const chosen = selRef.current;
        const prev = lastBlank.current ? cur.items.findIndex((it) => it.id === lastBlank.current) : -1;
        // adding blank pages one after another: keep them together, even when the page shown moved next to the last one
        const chain = insertMode !== 'end' && prev >= 0 && Math.abs(chosen - prev) <= 1;
        const at = insertMode === 'end' || cur.items.length === 0 ? cur.items.length : chain ? prev + 1 : insertMode === 'before' ? chosen : chosen + 1;
        try {
            const c = document.createElement('canvas');
            c.width = 1240;
            c.height = Math.max(1, Math.round(1240 * (cur.ratio || 1754 / 1240)));
            const ctx = c.getContext('2d');
            if (!ctx) return;
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, c.width, c.height);
            const blob: Blob = await new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('The blank page could not be made.'))), 'image/png'));
            const src: ImageSource = { id: newId(), kind: 'image', name: 'Blank page', blob, width: c.width, height: c.height, spacer: true };
            const item = imageItem(src);
            const latest = docRef.current?.kind === 'pages' ? docRef.current.items : cur.items;
            const place = Math.min(at + (latest.length - cur.items.length), latest.length); // another add finished meanwhile
            lastBlank.current = item.id;
            selRef.current = place;
            editPages((items) => insertAt(items, place, [item]), [src], place);
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Could not add a blank page.');
        }
    };

    /** Turns a PDF page into a picture, so it can be cropped and adjusted like any image. */
    const pageConvert = async () => {
        const cur = docRef.current;
        const item = cur?.kind === 'pages' ? cur.items[sel] : undefined;
        if (!item || item.type !== 'pdf') return;
        setBusy({ msg: 'Converting page…' });
        try {
            const { blob, width, height } = await pdfPageToBlob(item);
            const src: ImageSource = { id: newId(), kind: 'image', name: `${item.src.name} p.${item.index + 1}`, blob, width, height };
            editPages((items) => items.map((it, i) => (i === sel ? { ...imageItem(src), overlays: it.overlays } : it)), [src], sel);
        } catch {
            setError('Could not convert this page.');
        } finally {
            setBusy(null);
        }
    };

    /** Download: the export sheet asks for the file name, the format (PDF by default) and, with covers, whether to include them */
    const [exportAsk, setExportAsk] = useState(false);
    /** the export runs inside the sheet: its progress, and whether the file is done (downloading) */
    const [exportProg, setExportProg] = useState<{ done: number; total: number } | null>(null);
    const [exportDone, setExportDone] = useState(false);
    /** the made file's real size and name, shown when the export is done */
    const [exportResult, setExportResult] = useState<{ size: number; name: string } | null>(null);
    /** Stop / Esc while exporting: the next progress step ends the export */
    const exportStop = useRef(false);
    const pageExport = async () => {
        const cur = docRef.current;
        if (!cur || cur.kind !== 'pages') return;
        exportStop.current = false;
        setExportProg(null);
        setExportDone(false);
        setExportAsk(true);
    };
    const closeExport = () => {
        exportStop.current = true; // stops an export that is still running
        setExportAsk(false);
        setExportProg(null);
        setExportDone(false);
    };
    const exportBook = async ({ name, format, quality, covers: withCovers }: ExportChoice) => {
        const cur = docRef.current;
        if (!cur || cur.kind !== 'pages') return;
        exportStop.current = false;
        setExportDone(false);
        setExportResult(null);
        setExportProg({ done: 0, total: cur.items.filter((it) => !it.hidden).length + (withCovers ? 2 : 0) });
        try {
            const coverPics = withCovers ? await coverPictures(design, cur.ratio || 1.414) : undefined;
            const progress = (done: number, total: number) => {
                if (exportStop.current) throw new Error('stopped');
                setExportProg({ done, total });
            };
            const { blob, ext } =
                format === 'pdf'
                    ? { blob: await exportMergedPdf(cur, progress, coverPics, quality), ext: 'pdf' }
                    : format === 'png' || format === 'jpeg'
                      ? { blob: await exportPageImages(cur, format, name, progress, coverPics, quality), ext: 'zip' }
                      : await exportDocument(cur, format, name, progress, coverPics, quality);
            if (exportStop.current) return;
            downloadBlob(blob, `${name}.${ext}`);
            setExportResult({ size: blob.size, name: `${name}.${ext}` });
            setExportProg(null);
            setExportDone(true);
        } catch (e) {
            if (exportStop.current) return; // stopped by the reader
            setExportAsk(false);
            setExportProg(null);
            setError(e instanceof Error ? e.message : format === 'pdf' ? 'Could not build the PDF.' : format === 'png' || format === 'jpeg' ? 'Could not build the pictures.' : 'Could not build the document.');
        }
    };

    /* ---------- gestures: hold to fast-flip, repeated taps to skip ---------- */
    const visibleRef = useRef(visible);
    const totalRef = useRef(total);
    const navRef = useRef(navigate);
    const openSearchRef = useRef(openSearch);
    useEffect(() => {
        visibleRef.current = visible;
        totalRef.current = total;
        navRef.current = navigate;
        openSearchRef.current = openSearch;
    });

    const flipperRef = useRef<HoldFlipper | null>(null);
    const skipperRef = useRef<TapSkipper | null>(null);
    useEffect(() => {
        const flipper = new HoldFlipper(
            () => bookRef.current?.pageFlip(),
            (dir) => {
                const v = visibleRef.current;
                return dir === 1 ? v.includes(totalRef.current - 1) : v.includes(0);
            },
            setHoldHud
        );
        const skipper = new TapSkipper({
            getBase: (dir) => {
                const v = visibleRef.current;
                return dir === 1 ? Math.max(...v) : Math.min(...v);
            },
            getTotal: () => totalRef.current,
            go: (abs) => navRef.current(abs),
            onHud: setSkipHud,
        });
        flipperRef.current = flipper;
        skipperRef.current = skipper;

        // a held press must never outlive the window or tab
        const stop = () => flipper.stop();
        const onHidden = () => {
            if (document.hidden) flipper.stop();
        };
        window.addEventListener('blur', stop);
        document.addEventListener('visibilitychange', onHidden);
        return () => {
            window.removeEventListener('blur', stop);
            document.removeEventListener('visibilitychange', onHidden);
            flipper.stop();
            skipper.cancel();
        };
    }, []);

    /** A tap on the left/right side. Returns true when it was absorbed into a multi-page skip. */
    const onTap = (e: IFlipEvent<TapData>) => skipperRef.current?.tap(e.data.dir) === true;

    const onHold = (e: IFlipEvent<HoldData>) => {
        if (e.data.phase === 'start') {
            skipperRef.current?.cancel();
            setPlaying(false);
            flipperRef.current?.start(e.data.dir);
        } else {
            flipperRef.current?.stop();
        }
    };

    /* ---------- auto flip: time per spread = words on screen / WPM ---------- */
    useEffect(() => {
        if (!playing || !doc) return undefined;
        if (view === 'scroll') {
            // scroll view: one page at a time, then on to the next page
            const i = Math.min(Math.max(0, current - lead), Math.max(0, count - 1));
            if (i >= count - 1) {
                setPlaying(false);
                return undefined;
            }
            let stop = false;
            let t: ReturnType<typeof setTimeout> | undefined;
            (async () => {
                let words = 0;
                try {
                    words = await getPageWords(doc, i);
                } catch {
                    /* use the default delay */
                }
                if (stop) return;
                const ms = words > 0 ? Math.max(600, (words / wpm) * 60000) : 3000;
                setDelay(ms);
                t = setTimeout(() => scrollRef.current?.scrollToPage(i + 1), ms);
            })();
            return () => {
                stop = true;
                if (t) clearTimeout(t);
            };
        }
        const book = bookRef.current?.pageFlip();
        if (!book) return undefined;

        let cancelled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;

        (async () => {
            const shown = book.getVisiblePages();
            if (shown.includes(total - 1)) {
                setPlaying(false); // reached the end
                return;
            }
            // covers and blank pages have no words
            const real = shown.map((a) => a - lead).filter((i) => i >= 0 && i < count);
            let words = 0;
            try {
                const counts = await Promise.all(real.map((i) => getPageWords(doc, i)));
                words = counts.reduce((a, b) => a + b, 0);
            } catch {
                /* use the default delay */
            }
            if (cancelled) return;

            // pages without text (covers, scans, pictures) get a fixed 3 seconds
            const ms = words > 0 ? Math.max(600, (words / wpm) * 60000) : 3000;
            setDelay(ms);
            timer = setTimeout(() => {
                if (!book.flipNext()) setTick((t) => t + 1); // refused (e.g. user is dragging): retry
            }, ms);
        })();

        return () => {
            cancelled = true;
            if (timer) clearTimeout(timer);
        };
        // `current` changes after each completed flip, which schedules the next one
    }, [playing, wpm, current, tick, doc, total, lead, count, view]);

    useEffect(() => {
        if (!playing) setDelay(null);
    }, [playing]);

    /* ---------- keyboard ---------- */
    const goNextRef = useRef(goNext);
    goNextRef.current = goNext;
    const goPrevRef = useRef(goPrev);
    goPrevRef.current = goPrev;
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F')) {
                if (docRef.current) {
                    e.preventDefault();
                    openSearchRef.current();
                }
                return;
            }
            if (editingRef.current) {
                if (e.key === 'Escape') {
                    setEditing(false);
                    setSearchOpen(false);
                    if (!editorOpenRef.current) setTrayOpen(false); // an open editor handles its own Escape and keeps the pages panel
                }
                return;
            }
            const t = e.target as HTMLElement | null;
            if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
            if (t && t.tagName === 'BUTTON' && e.key === ' ') return;
            const book = bookRef.current?.pageFlip();
            const scrolling = viewRef.current === 'scroll';
            switch (e.key) {
                case 'ArrowRight':
                case 'PageDown':
                    if (scrolling) {
                        e.preventDefault();
                        goNextRef.current();
                    } else book?.flipNext();
                    break;
                case 'ArrowLeft':
                case 'PageUp':
                    if (scrolling) {
                        e.preventDefault();
                        goPrevRef.current();
                    } else book?.flipPrev();
                    break;
                case ' ':
                    e.preventDefault();
                    if (docRef.current) setPlaying((p) => !p);
                    break;
                case 'h':
                case 'H':
                    setHidden((h) => !h);
                    break;
                case 'f':
                case 'F':
                    void toggleZoomRef.current();
                    break;
                case '/':
                    e.preventDefault();
                    openSearchRef.current();
                    break;
                case 'p':
                case 'P':
                    if (docRef.current?.kind === 'pages') setTrayOpen((o) => !o);
                    break;
                case 'e':
                case 'E':
                    if (docRef.current) setEditing(true);
                    break;
                case 'Escape':
                    // real full screen is left by the browser itself; this covers the CSS fallback
                    if (zoomedRef.current && !fullscreenElement()) setZoomed(false);
                    break;
                default:
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);

    /* ---------- what is on screen, for the page box and progress bar ---------- */
    const realVisible = visible.map((a) => a - lead).filter((i) => i >= 0 && i < count);
    let pageLabel = '';
    if (doc) {
        if (realVisible.length) pageLabel = String(realVisible[0] + 1);
        else if (covers && visible.includes(0)) pageLabel = 'Cover';
        else if (covers && visible.includes(total - 1)) pageLabel = 'Back';
    }
    const progress = total ? (Math.max(...visible) + 1) / total : 0;

    const syncVisible = (book: { getVisiblePages: () => number[] }) => setVisible(book.getVisiblePages());

    // keep the selected page in the tray on a page that is on screen (unless it is already on screen)
    useEffect(() => {
        if (realVisible.length && !realVisible.includes(sel)) setSel(realVisible[0]);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [visible]);

    /* ---------- render ---------- */
    const ratio = doc?.kind === 'pages' ? doc.ratio : 800 / 600;
    const baseW = doc?.kind === 'pages' ? 1000 : 600;

    // When rotated by 90 / 270 degrees the book is laid out in the swapped space and
    // then turned, so it still fills the screen.
    const sideways = rotation % 180 !== 0;
    const surfaceW = sideways ? box.h : box.w;
    const surfaceH = sideways ? box.w : box.h;

    // while fast-flipping, don't draw pages that will be gone a moment later
    const renderOn = !(holdHud && holdHud.pps >= 4);
    const quality = Math.min(4, Math.ceil(zoomScale * 2) / 2); // draw sharper while zoomed in
    const hl = (i: number) => (highlight && highlight.page === i ? highlight : null);

    const contentPages = !doc
        ? []
        : doc.kind === 'pages'
          ? doc.items.map((it, i) => {
                const active = renderOn && (Math.abs(i + lead - current) <= 4 || (pending !== null && Math.abs(i + lead - pending) <= 2));
                const q = realVisible.includes(i) ? quality : 1;
                return it.hidden ? (
                    <HiddenPage key={it.id} night={night} />
                ) : it.type === 'pdf' ? (
                    <PdfPage key={it.id} pdf={it.src.pdf} index={it.index} active={active} quality={q} highlight={hl(i)} dark={night && invertPages} overlays={it.overlays} />
                ) : (
                    <ImagePage key={it.id} item={it} active={active} quality={q} night={night} invert={night && invertPages} />
                );
            })
          : doc.pages.map((p, i) => <TextPage key={i} data={p} index={i} highlight={hl(i)} night={night} />);

    /** scroll view: one page of the file, drawn while it is near the view */
    const renderScrollPage = (i: number, active: boolean) => {
        if (!doc) return null;
        if (doc.kind !== 'pages') return <TextPage data={doc.pages[i]} index={i} highlight={hl(i)} night={night} />;
        const it = doc.items[i];
        if (!it) return null;
        if (it.hidden) return <HiddenPage night={night} />;
        return it.type === 'pdf' ? (
            <PdfPage pdf={it.src.pdf} index={it.index} active={active} quality={quality} highlight={hl(i)} dark={night && invertPages} overlays={it.overlays} />
        ) : (
            <ImagePage item={it} active={active} quality={quality} night={night} invert={night && invertPages} />
        );
    };
    const switchView = (v: 'book' | 'scroll') => {
        if (v === view) return;
        setPlaying(false);
        resetZoom();
        if (v === 'book') bookReturn.current = current;
        setView(v);
    };

    const bookPages = !covers
        ? contentPages
        : [
              <CoverFront key="cover-front" design={design} />,
              <BlankPage key="inside-front" />,
              ...contentPages,
              ...(pad ? [<BlankPage key="pad" />] : []),
              <BlankPage key="inside-back" />,
              <CoverBack key="cover-back" design={design} />,
          ];

    return (
        <div
            ref={readerRef}
            className="reader"
            data-zoom={zoomed}
            data-dragover={dragOver}
            onPointerDown={() => {
                if (zoomScale > 1.01) wakeZoomBtn();
            }}
            onDragOver={(e) => {
                // the dashed "drop files here" outline only for files from the computer, not for a page dragged in
                // the pages strip (dragged out to delete it)
                if (!e.dataTransfer.types.includes('Files')) return;
                e.preventDefault();
                setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
        >
            <input ref={fileRef} type="file" accept={ACCEPT} multiple hidden onChange={onPick} />

            <div className="rd-box" ref={boxRef} role="region" aria-label={doc ? `Book: ${doc.title}` : 'Book reader'}>
                <div className="rd-zoom" ref={zoomRef}>
                {doc && box.w > 0 && view === 'scroll' && (
                    <ScrollReader
                        key={doc.id}
                        ref={scrollRef}
                        count={count}
                        ratio={ratio}
                        box={box}
                        horizontal={trayOpen || annotating || imageEditing || editing}
                        night={night}
                        current={Math.min(Math.max(0, current - lead), Math.max(0, count - 1))}
                        renderPage={renderScrollPage}
                        keep={highlight ? highlight.page : null}
                        perView={stripN}
                        motionBlur={reduceMotion || !flipBlur || zoomScale > 1.01 ? 0 : 1}
                        onPage={(i) => {
                            setCurrent(i + lead);
                            setVisible([i + lead]);
                        }}
                    />
                )}
                {doc && box.w > 0 && view === 'book' && (
                    <div
                        className="rd-rot"
                        style={{
                            width: surfaceW,
                            height: surfaceH,
                            transform: `translate(-50%, -50%) rotate(${rotation}deg)`,
                        }}
                    >
                        <HTMLFlipBook
                            key={`${doc.id}-${covers ? 'covers' : 'plain'}`}
                            ref={bookRef}
                            size="stretch"
                            layoutMode={mode}
                            rotation={rotation}
                            zoom={zoomScale}
                            onTap={onTap}
                            onHold={onHold}
                            width={baseW}
                            height={Math.round(baseW * ratio)}
                            minWidth={260}
                            maxWidth={4000}
                            maxHeight={Math.max(200, surfaceH)}
                            showCover
                            paperColor={night ? '#141518' : sepia ? '#f4ecd8' : '#fbfbfa'}
                            motionBlur={reduceMotion || !flipBlur || zoomScale > 1.01 ? 0 : 1}
                            flippingTime={reduceMotion ? 120 : 800}
                            maxShadowOpacity={0.8}
                            mobileScrollSupport={false}
                            onInit={(e) => {
                                const back = bookReturn.current;
                                bookReturn.current = null;
                                if (back !== null && back > 0) {
                                    // back from the scroll view: open on the page that was being read
                                    setTimeout(() => {
                                        const b = bookRef.current?.pageFlip();
                                        if (!b) return;
                                        b.turnToPage(back);
                                        setCurrent(back);
                                        syncVisible(b);
                                    }, 0);
                                    return;
                                }
                                setCurrent(e.data.page);
                                syncVisible(e.object);
                            }}
                            onUpdate={(e) => {
                                setCurrent(e.data.page);
                                syncVisible(e.object);
                            }}
                            onFlip={(e) => {
                                setCurrent(e.data);
                                syncVisible(e.object);
                            }}
                            onChangeOrientation={() => setTick((t) => t + 1)}
                            onChangeState={(e) => {
                                // phones and tablets: the glass stops refracting while pages move (see globals.css)
                                const r = readerRef.current;
                                if (r) r.dataset.flipping = String(e.data === 'flipping' || e.data === 'user_fold');
                            }}
                        >
                            {bookPages}
                        </HTMLFlipBook>
                    </div>
                )}
                </div>
            </div>

            {doc && (
                <p className="rd-sr" aria-live="polite">
                    {pageLabel ? (/^\d+$/.test(pageLabel) ? `Page ${pageLabel} of ${count}` : pageLabel) : ''}
                </p>
            )}

            {/* no start page of its own: until the book is open, Mediconnect's loader (with no book, it goes to Pacewise's home) */}
            {!doc && !busy && !error && (
                <div className="rd-page-loader" aria-hidden="true">
                    <MediconnectSpinner label="Opening the book" />
                </div>
            )}

            {doc && count === 0 && !covers && !busy && (
                <div className="rd-card">
                    <h1>No pages</h1>
                    <p>Every page was removed. Add images or PDFs to continue, or undo the last change.</p>
                    <button className="rd-primary" onClick={() => setTrayOpen(true)}>
                        Open pages
                    </button>
                </div>
            )}

            {busy && (
                <div className="rd-card" role="status" aria-live="polite">
                    <div className="rd-spinner" aria-hidden="true" />
                    <p>{busy.msg}</p>
                    {busy.p !== undefined && (
                        <div className="rd-progress">
                            <span style={{ width: `${Math.round(busy.p * 100)}%` }} />
                        </div>
                    )}
                </div>
            )}

            {error && (
                <div className="rd-toast" role="alert">
                    <span>{error}</span>
                    <button onClick={() => setError(null)}>Dismiss</button>
                </div>
            )}

            {notice && (
                <div className="rd-toast" data-kind="info" role="status">
                    <span>{notice}</span>
                    <button onClick={() => setNotice(null)}>Dismiss</button>
                </div>
            )}

            {holdHud && (
                <div className="rd-hud" data-side={holdHud.dir === 1 ? 'right' : 'left'} role="status">
                    <span aria-hidden="true">{holdHud.dir === 1 ? <ChevronsRight size={18} strokeWidth={1.75} /> : <ChevronsLeft size={18} strokeWidth={1.75} />}</span>
                    <span>{holdHud.mult.toFixed(1)}×</span>
                    <small>fast flip</small>
                </div>
            )}

            {skipHud && (
                <div className="rd-hud rd-hud-glass" data-side={skipHud.dir === 1 ? 'right' : 'left'} role="status">
                    {/* the same liquid glass as the controls bar */}
                    <span className="rd-hud-lg" aria-hidden="true">
                        <LiquidGlass width="100%" height="100%" radius={26} blur={4} />
                    </span>
                    <span aria-hidden="true">{skipHud.dir === 1 ? <ChevronsRight size={18} strokeWidth={1.75} /> : <ChevronsLeft size={18} strokeWidth={1.75} />}</span>
                    <span>{skipHud.label}</span>
                </div>
            )}

            {zoomScale > 1.01 && (
                <button
                    className="rd-zoomchip"
                    data-faded={!zoomBtnAwake}
                    onClick={() => {
                        // a faded button first wakes up; tapping it while it shows resets the zoom
                        if (zoomBtnAwake) resetZoom();
                        else wakeZoomBtn();
                    }}
                    aria-label="Reset zoom"
                    title="Reset zoom"
                >
                    <X size={18} strokeWidth={1.75} aria-hidden="true" />
                </button>
            )}

            {mounted && (
                <div ref={layerRef} style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 40 }}>
                    <Island
                        boundsRef={layerRef}
                        hidden={hidden}
                        away={searchOpen || editing || trayOpen || imageEditing || annotating}
                        hasBook={!!doc}
                        pageLabel={pageLabel}
                        pageTotal={count}
                        playing={playing}
                        wpm={wpm}
                        seconds={delay === null ? null : delay / 1000}
                        mode={mode}
                        zoomed={zoomed}
                        searchOpen={searchOpen}
                        pagesOpen={trayOpen}
                        canEditPages={!!pagesDoc}
                        theme={theme}
                        night={night}
                        onTheme={setTheme}
                        comfort={comfort}
                        comfortLevel={comfortLevel}
                        comfortAuto={comfortAuto}
                        comfortActive={comfortActive}
                        onComfort={setComfort}
                        onComfortLevel={setComfortLevel}
                        onComfortAuto={setComfortAuto}
                        invertPages={invertPages}
                        onInvertPages={setInvertPages}
                        flipBlur={flipBlur}
                        onFlipBlur={setFlipBlur}
                        onPrev={goPrev}
                        onNext={goNext}
                        onGoto={gotoPage}
                        onTogglePlay={() => setPlaying((p) => !p)}
                        onWpm={setWpm}
                        onMode={setMode}
                        view={view}
                        onView={switchView}
                        onRotate={rotate}
                        onZoom={() => void toggleZoom()}
                        zoomScale={zoomScale}
                        onZoomIn={() => zoomBy(1.4)}
                        onZoomOut={() => zoomBy(1 / 1.4)}
                        onSearch={() => (searchOpen ? setSearchOpen(false) : openSearch())}
                        onPages={() => setTrayOpen((o) => !o)}
                        onEditCover={() => setEditing(true)}
                        onOpen={pickFile}
                        onHide={() => setHidden(true)}
                    />
                    <ShowBar hidden={hidden} progress={progress} onShow={() => setHidden(false)} />
                    {/* Full screen and Open files together in one glass capsule, just left of Search */}
                    <div className="rd-corner-pill" role="group" aria-label="Full screen, files and hide controls" data-hidden={hidden || undefined}>
                        <span className="rd-corner-lg" aria-hidden="true">
                            <LiquidGlass width="100%" height="100%" radius={26} blur={4} />
                        </span>
                        <button type="button" className="rd-corner-in" data-on={zoomed} aria-pressed={zoomed} onClick={() => void toggleZoom()} aria-label={zoomed ? 'Exit full screen' : 'Full screen'} title={zoomed ? 'Exit full screen (F)' : 'Full screen (F)'}>
                            {zoomed ? <Minimize2 size={20} strokeWidth={1.75} aria-hidden="true" /> : <Maximize2 size={20} strokeWidth={1.75} aria-hidden="true" />}
                        </button>
                        <span className="rd-corner-sep" aria-hidden="true" />
                        <button type="button" className="rd-corner-in" onClick={pickFile} aria-label="Open files" title="Open files (images, PDF, EPUB, TXT)">
                            <FolderOpen size={20} strokeWidth={1.75} aria-hidden="true" />
                        </button>
                        <span className="rd-corner-sep" aria-hidden="true" />
                        {/* the same as the controls' own "Hide controls": hides them all, these corner buttons too */}
                        <button type="button" className="rd-corner-in" onClick={() => setHidden(true)} aria-label="Hide controls" title="Hide controls">
                            <EyeOff size={20} strokeWidth={1.75} aria-hidden="true" />
                        </button>
                    </div>
                    {/* Search at the top right, Pages at the bottom right: round buttons in the controls' liquid glass */}
                    <button
                        type="button"
                        className="rd-corner rd-corner-top"
                        data-hidden={hidden || undefined}
                        data-on={searchOpen}
                        aria-pressed={searchOpen}
                        onClick={() => (searchOpen ? setSearchOpen(false) : openSearch())}
                        disabled={!doc}
                        aria-label="Search in book"
                        title="Search in book (Ctrl/Cmd+F or /)"
                    >
                        <span className="rd-corner-lg" aria-hidden="true">
                            <LiquidGlass width="100%" height="100%" radius={26} blur={4} />
                        </span>
                        <Search size={20} strokeWidth={1.75} aria-hidden="true" />
                    </button>
                    {/* Add to page (+) and Pages together in one glass capsule at the bottom right */}
                    {/* stays on screen when the controls are hidden */}
                    <div className="rd-corner-pill rd-corner-pill-bottom" role="group" aria-label="Add to page and pages">
                        <span className="rd-corner-lg" aria-hidden="true">
                            <LiquidGlass width="100%" height="100%" radius={26} blur={4} />
                        </span>
                        <button type="button" className="rd-corner-in" onClick={openAnnotate} disabled={!pagesDoc || pagesDoc.items.length === 0} aria-label="Add to page" title={addMode === 'doc' ? 'Write on this page (document editor)' : 'Place pictures and text on this page'}>
                            <Plus size={20} strokeWidth={1.75} aria-hidden="true" />
                        </button>
                        <span className="rd-corner-sep" aria-hidden="true" />
                        {/* which editor + opens (remembered): the canvas editor or the document editor */}
                        <button
                            type="button"
                            className="rd-corner-in"
                            onClick={toggleAddMode}
                            aria-label={addMode === 'doc' ? '+ opens the document editor. Switch to the canvas editor' : '+ opens the canvas editor. Switch to the document editor'}
                            title={addMode === 'doc' ? '+ opens: Document editor (click for Canvas)' : '+ opens: Canvas editor (click for Document)'}
                        >
                            {addMode === 'doc' ? <FileText size={20} strokeWidth={1.75} aria-hidden="true" /> : <Shapes size={20} strokeWidth={1.75} aria-hidden="true" />}
                        </button>
                        <span className="rd-corner-sep" aria-hidden="true" />
                        <button
                            type="button"
                            className="rd-corner-in rd-corner-bottom"
                            data-on={trayOpen}
                            aria-pressed={trayOpen}
                            onClick={() => setTrayOpen((o) => !o)}
                            disabled={!pagesDoc}
                            aria-label="Pages: add, remove, edit, download PDF"
                            title={pagesDoc ? 'Pages: add, remove, edit, download PDF (P)' : 'Pages can be managed for image and PDF books'}
                        >
                            <LayoutGrid size={20} strokeWidth={1.75} aria-hidden="true" />
                        </button>
                    </div>
                </div>
            )}

            {searchOpen && doc && (
                <SearchPanel
                    index={indexRef.current}
                    progress={indexInfo}
                    query={query}
                    onQuery={setQuery}
                    onOpenHit={openHit}
                    onClose={() => setSearchOpen(false)}
                />
            )}

            {trayOpen && pagesDoc && (
                <PagesTray
                    doc={pagesDoc}
                    stripN={stripN ?? stripAuto}
                    stripFit={stripN === null}
                    onStripN={setStrip}
                    selected={sel}
                    onSelect={(i) => {
                        setSel(i);
                        navigate(i + lead);
                    }}
                    insertMode={insertMode}
                    onInsertMode={setInsertMode}
                    onAddFiles={(files) => void pageAdd(files)}
                    onAddBlank={() => void pageAddBlank()}
                    onStage={stageFiles}
                    onEdit={() => setImageEditing(true)}
                    onAnnotate={openAnnotate}
                    onConvert={() => void pageConvert()}
                    onDuplicate={pageDuplicate}
                    onMove={pageMove}
                    onReorder={pageReorder}
                    onDelete={pageDelete}
                    onDeleteMany={pageDeleteMany}
                    onMoveMany={pageMoveMany}
                    onSaveCode={(i, text) => void pageSaveCode(i, text)}
                    onSaveDoc={pageSaveDoc}
                    onUndo={undoPages}
                    canUndo={undoCount > 0}
                    onExport={() => void pageExport()}
                    exporting={exporting}
                    onClose={() => setTrayOpen(false)}
                />
            )}

            {binFiles && (
                <MediaBin
                    ref={binRef}
                    initial={binFiles}
                    onClose={() => setBinFiles(null)}
                    where={insertMode === 'before' ? 'Before page' : insertMode === 'after' ? 'After page' : 'At the end'}
                    onInsert={(files) => void pageAdd(files)}
                />
            )}

            {imageEditing && pagesDoc?.items[sel]?.type === 'image' && (
                <ImageEditor
                    key={pagesDoc.items[sel].id}
                    item={pagesDoc.items[sel] as ImageItem}
                    onApply={pageEditApply}
                    onCancel={() => setImageEditing(false)}
                />
            )}

            {annotating && pagesDoc?.items[sel] && (
                // one editor for the whole session: moving to another page (or deleting one) changes its page, the
                // editor and its panels stay as they are (no reload)
                <PageEditor key="page-editor" item={pagesDoc.items[sel]} onApply={pageAnnotateApply} onCancel={pageAnnotateCancel} pageNo={sel + 1} pageCount={pagesDoc.items.length} onGo={pageAnnotateGo} onDeletePage={pageAnnotateDelete} onInsertPage={pageAnnotateInsert} onInsertPages={pageAnnotateInsertPages} onHidePage={pageAnnotateHide} windowPages={pagesDoc.items.map((item, index) => ({ item, index })).filter((w) => annotIds.includes(w.item.id))} onWindowOp={pageWindowOp} bookRatio={pagesDoc.ratio} onReplacePage={pageAnnotateReplace} startInDoc={addMode === 'doc' || resumeDoc} />
            )}

            {editing && doc && (
                <CoverEditor design={design} onChange={patchDesign} onReset={resetDesign} onClose={() => setEditing(false)} />
            )}

            {exportAsk && pagesDoc && (
                <ExportSheet
                    doc={pagesDoc}
                    defaultName={pagesDoc.title}
                    pageCount={pagesDoc.items.filter((it) => !it.hidden).length}
                    hasCovers={covers}
                    progress={exportProg}
                    finished={exportDone}
                    result={exportResult}
                    onCancel={closeExport}
                    onDismiss={() => {
                        exportStop.current = true; // stops an export that is still running
                        setExportProg(null);
                        setExportDone(false);
                        setExportResult(null);
                    }}
                    onExport={(choice) => void exportBook(choice)}
                />
            )}

            <div className="rd-comfort" aria-hidden="true" style={{ backgroundColor: comfortActive ? warm : 'rgba(255, 255, 255, 0)' }} />
        </div>
    );
}

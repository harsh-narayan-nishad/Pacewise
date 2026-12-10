'use client';

import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';

import { FlipPageSizeProvider } from '@/components/FlipReader/flip-book';

export interface ScrollReaderHandle {
    /** brings page `i` (0-based, pages of the file only) into view */
    scrollToPage: (i: number, smooth?: boolean) => void;
    /**
     * Scrolls straight to a point inside page `i` (px from the page's top-left), putting it at (tx, ty) in the view
     * (default: the middle) — one move, never via the page's top. Smooth when near, a jump when far.
     */
    scrollToPoint: (i: number, x: number, y: number, tx?: number, ty?: number) => void;
}

interface Props {
    count: number;
    /** page height / page width */
    ratio: number;
    /** size of the reading surface */
    box: { w: number; h: number };
    /** pages run left to right (while editing) instead of top to bottom */
    horizontal: boolean;
    night: boolean;
    /** the page the reader is on, kept while switching direction or size */
    current: number;
    renderPage: (i: number, active: boolean) => React.ReactNode;
    /** the page most in view changed */
    onPage: (i: number) => void;
    /** a page to draw even when it is far from the view (a search match's page, so it can be measured first) */
    keep?: number | null;
    /** left to right: how many pages fill the width (like zooming a video editor's timeline); null = fit the height */
    perView?: number | null;
    /** motion blur while the pages slide fast (the book's Flip blur setting; 0 = off) */
    motionBlur?: number;
}

const GAP = 16;
const PAD = 24;

/**
 * Continuous reader, like a PDF in Preview: every page one after another, scrolled instead of flipped.
 * Only the pages near the view are drawn.
 */
export const ScrollReader = forwardRef<ScrollReaderHandle, Props>(function ScrollReader({ count, ratio, box, horizontal, night, current, renderPage, onPage, keep = null, perView = null, motionBlur = 0 }, ref) {
    const scrollRef = useRef<HTMLDivElement>(null);
    const [near, setNear] = useState<{ a: number; b: number }>({ a: 0, b: 2 });
    const onPageRef = useRef(onPage);
    onPageRef.current = onPage;
    const lastPage = useRef(current);

    // page size: fit the width (top to bottom) or the height (left to right)
    let W: number;
    let H: number;
    if (horizontal && perView) {
        // a set number of pages across the width (fewer: larger pages, which may then be taller than the view)
        W = Math.max(60, (box.w - PAD * 2 - GAP * (perView - 1)) / perView);
        H = W * ratio;
    } else if (horizontal) {
        H = Math.max(120, box.h - PAD * 2);
        W = H / ratio;
        if (W > box.w - PAD * 2) {
            W = Math.max(120, box.w - PAD * 2);
            H = W * ratio;
        }
    } else {
        W = Math.max(120, Math.min(box.w - PAD * 2, 1100));
        H = W * ratio;
    }
    W = Math.round(W);
    H = Math.round(H);
    const step = (horizontal ? W : H) + GAP;

    const scrollToPage = (i: number, smooth = true) => {
        const el = scrollRef.current;
        if (!el) return;
        const at = PAD + Math.max(0, Math.min(count - 1, i)) * step;
        el.scrollTo(horizontal ? { left: at - PAD, behavior: smooth ? 'smooth' : 'auto' } : { top: at - PAD, behavior: smooth ? 'smooth' : 'auto' });
    };
    const scrollToPoint = (i: number, x: number, y: number, tx?: number, ty?: number) => {
        const el = scrollRef.current;
        if (!el) return;
        const page = Math.max(0, Math.min(count - 1, i));
        const size = horizontal ? el.clientWidth : el.clientHeight;
        const length = PAD * 2 + count * step - GAP;
        const shift = horizontal ? Math.max(0, (size - length) / 2) : 0;
        const along = PAD + page * step + (horizontal ? x : y) + shift; // the point, from the start of the track
        const goal = along - (horizontal ? tx ?? el.clientWidth / 2 : ty ?? el.clientHeight / 2);
        const max = (horizontal ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight) || 0;
        const to = Math.max(0, Math.min(max, goal));
        const from = horizontal ? el.scrollLeft : el.scrollTop;
        const smooth = Math.abs(to - from) <= size * 3; // a long way: jump, do not scroll through the whole book
        el.scrollTo(horizontal ? { left: to, behavior: smooth ? 'smooth' : 'auto' } : { top: to, behavior: smooth ? 'smooth' : 'auto' });
    };
    useImperativeHandle(ref, () => ({ scrollToPage, scrollToPoint }));

    // what is in view: the page under the middle of the view, and the pages to draw
    const measure = () => {
        const el = scrollRef.current;
        if (!el || count === 0) return;
        const size = horizontal ? el.clientWidth : el.clientHeight;
        // pages that all fit sideways are centred: count from where the first one starts
        const length = PAD * 2 + count * step - GAP;
        const shift = horizontal ? Math.max(0, (size - length) / 2) : 0;
        const pos = (horizontal ? el.scrollLeft : el.scrollTop) - shift;
        const first = Math.floor((pos - PAD) / step);
        const last = Math.floor((pos + size - PAD) / step);
        setNear((n) => {
            const a = Math.max(0, first - 2);
            const b = Math.min(count - 1, last + 2);
            return n.a === a && n.b === b ? n : { a, b };
        });
        const mid = Math.max(0, Math.min(count - 1, Math.floor((pos + size / 2 - PAD) / step)));
        if (mid !== lastPage.current) {
            lastPage.current = mid;
            onPageRef.current(mid);
        }
    };

    // stay on the same page when the direction or the size changes (and on opening)
    useEffect(() => {
        lastPage.current = current;
        scrollToPage(current, false);
        measure();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [horizontal, W, H, count]);

    // motion blur like the book's page turns, only when it is needed: a fast slide (a flick, a jump, the strip being
    // dragged) softens the pages with their speed; slow reading scrolls stay perfectly sharp, and it clears as it stops
    const blurRef = useRef({ pos: 0, t: 0, blur: 0, raf: 0, still: 0 });
    const onScrollBlur = () => {
        const el = scrollRef.current;
        if (!el || !motionBlur) return;
        const b = blurRef.current;
        if (b.raf) return;
        b.pos = horizontal ? el.scrollLeft : el.scrollTop;
        b.t = performance.now();
        b.still = 0;
        const frame = () => {
            const now = performance.now();
            const pos = horizontal ? el.scrollLeft : el.scrollTop;
            const dt = Math.max(1, now - b.t);
            const speed = Math.abs(pos - b.pos) / dt; // px per ms
            b.pos = pos;
            b.t = now;
            b.still = speed < 0.05 ? b.still + 1 : 0;
            const target = Math.min(6, Math.max(0, (speed - 1.4) * 2.2)) * motionBlur; // below ~1.4 px/ms: no blur
            b.blur += (target - b.blur) * (target > b.blur ? 0.35 : 0.25);
            if (b.blur < 0.15) b.blur = 0;
            const px = Math.round(b.blur * 10) / 10;
            if (px > 0) {
                el.style.setProperty('--rd-sblur', `${px}px`);
                el.setAttribute('data-blur', '');
            } else el.removeAttribute('data-blur');
            if (b.blur === 0 && b.still > 3) {
                b.raf = 0;
                return;
            }
            b.raf = requestAnimationFrame(frame);
        };
        b.raf = requestAnimationFrame(frame);
    };
    useEffect(() => {
        const b = blurRef.current;
        return () => {
            if (b.raf) cancelAnimationFrame(b.raf);
            b.raf = 0;
        };
    }, []);
    useEffect(() => {
        if (!motionBlur) scrollRef.current?.removeAttribute('data-blur');
    }, [motionBlur]);

    // a vertical wheel scrolls the pages sideways when they run left to right
    useEffect(() => {
        const el = scrollRef.current;
        if (!el || !horizontal) return undefined;
        const onWheel = (e: WheelEvent) => {
            if (e.ctrlKey || e.metaKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
            el.scrollLeft += e.deltaY;
        };
        el.addEventListener('wheel', onWheel, { passive: true });
        return () => el.removeEventListener('wheel', onWheel);
    }, [horizontal]);

    const pages = [];
    for (let i = 0; i < count; i++) {
        const active = (i >= near.a && i <= near.b) || i === keep;
        pages.push(
            <div key={i} className="rd-scroll-page" data-page={i + 1} style={{ width: W, height: H }}>
                {active ? renderPage(i, true) : null}
            </div>
        );
    }

    return (
        <div ref={scrollRef} className="rd-scroll" data-dir={horizontal ? 'x' : 'y'} data-tall={(horizontal && H > box.h - PAD * 2) || undefined} data-night={night || undefined} onScroll={() => {
                measure();
                onScrollBlur();
            }} role="document" aria-label="Pages">
            <FlipPageSizeProvider value={{ W, H }}>
                <div className="rd-scroll-track" style={{ padding: PAD, gap: GAP }}>
                    {pages}
                </div>
            </FlipPageSizeProvider>
        </div>
    );
});

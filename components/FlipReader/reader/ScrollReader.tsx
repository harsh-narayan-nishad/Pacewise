'use client';

import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';

import { FlipPageSizeProvider } from '@/components/FlipReader/flip-book';

export interface ScrollReaderHandle {
    /** brings page `i` (0-based, pages of the file only) into view */
    scrollToPage: (i: number, smooth?: boolean) => void;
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
}

const GAP = 16;
const PAD = 24;

/**
 * Continuous reader, like a PDF in Preview: every page one after another, scrolled instead of flipped.
 * Only the pages near the view are drawn.
 */
export const ScrollReader = forwardRef<ScrollReaderHandle, Props>(function ScrollReader({ count, ratio, box, horizontal, night, current, renderPage, onPage }, ref) {
    const scrollRef = useRef<HTMLDivElement>(null);
    const [near, setNear] = useState<{ a: number; b: number }>({ a: 0, b: 2 });
    const onPageRef = useRef(onPage);
    onPageRef.current = onPage;
    const lastPage = useRef(current);

    // page size: fit the width (top to bottom) or the height (left to right)
    let W: number;
    let H: number;
    if (horizontal) {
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
    useImperativeHandle(ref, () => ({ scrollToPage }));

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
        const active = i >= near.a && i <= near.b;
        pages.push(
            <div key={i} className="rd-scroll-page" data-page={i + 1} style={{ width: W, height: H }}>
                {active ? renderPage(i, true) : null}
            </div>
        );
    }

    return (
        <div ref={scrollRef} className="rd-scroll" data-dir={horizontal ? 'x' : 'y'} data-night={night || undefined} onScroll={measure} role="document" aria-label="Pages">
            <FlipPageSizeProvider value={{ W, H }}>
                <div className="rd-scroll-track" style={{ padding: PAD, gap: GAP }}>
                    {pages}
                </div>
            </FlipPageSizeProvider>
        </div>
    );
});

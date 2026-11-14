'use client';

import React from 'react';
import { createRoot } from 'react-dom/client';

import { FlipPageSizeProvider } from '@/components/FlipReader/flip-book';
import type { CoverDesign } from '@/lib/flipreader/cover';
import { elementToPageImages } from '@/lib/flipreader/domToImage';
import { CoverBack, CoverFront } from './covers';

/** Laid out at this width (like a page on screen), saved at OUT_W pixels wide. */
const LAYOUT_W = 600;
const OUT_W = 1240;

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

/** Draws one cover off screen, exactly as the book shows it, and returns it as a PNG picture. */
async function coverPicture(node: React.ReactElement, ratio: number, name: string): Promise<Blob> {
    const W = LAYOUT_W;
    const H = Math.round(LAYOUT_W * ratio);
    const host = document.createElement('div');
    host.style.cssText = `position:fixed;left:-100000px;top:0;width:${W}px;height:${H}px;overflow:hidden;pointer-events:none;`;
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        root.render(<FlipPageSizeProvider value={{ W, H }}>{node}</FlipPageSizeProvider>);
        await nextFrame();
        await nextFrame();
        // a cover picture (front / back image) must be loaded before it is drawn
        await Promise.all(Array.from(host.querySelectorAll('img')).map((img) => img.decode().catch(() => undefined)));
        const [page] = await elementToPageImages(host, OUT_W, Math.round(OUT_W * ratio), '#ffffff', name);
        if (!page) throw new Error('The cover could not be drawn.');
        return page.blob;
    } finally {
        root.unmount();
        host.remove();
    }
}

/** The front and back cover of the book as pictures, for the downloaded PDF. `ratio` = page height / width. */
export async function coverPictures(design: CoverDesign, ratio: number): Promise<{ front: Blob; back: Blob }> {
    const front = await coverPicture(<CoverFront design={design} />, ratio, 'Front cover');
    const back = await coverPicture(<CoverBack design={design} />, ratio, 'Back cover');
    return { front, back };
}

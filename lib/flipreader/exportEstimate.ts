/**
 * How big an export will be, for each resolution, before it is made (like a video editor's estimated file size).
 *
 * Measured, not guessed: up to two sample pages of the book (the first and one from the middle) are drawn at the
 * resolution and encoded as the export would, and the average is scaled to the number of pages. At Original, PDF
 * pages are counted from their PDF files (each page's share of its file), as they are copied as they are.
 */
import { pageCanvas, type ExportQuality } from './exportpdf';
import { toBlob } from './imageops';
import type { PagesDoc } from './types';

export type EstimateFormat = 'pdf' | 'png' | 'jpeg' | 'docx' | 'html' | 'md' | 'txt';

const sampleCache = new Map<string, number>();

/** bytes of one page encoded at this resolution (cached per page / size / format) */
async function samplePage(item: PagesDoc['items'][number], longSide: number, mime: 'image/jpeg' | 'image/png', q: number): Promise<number> {
    const key = `${item.id}|${longSide}|${mime}|${q}`;
    const hit = sampleCache.get(key);
    if (hit !== undefined) return hit;
    const canvas = await pageCanvas(item, longSide);
    const size = (await toBlob(canvas, mime, q)).size;
    canvas.width = 0;
    canvas.height = 0;
    sampleCache.set(key, size);
    return size;
}

/** a page that a document export keeps as text (no picture needed) */
const isTextPage = (it: PagesDoc['items'][number]) => it.type === 'image' && (!!it.src.docHtml || !!it.src.doc || !!it.src.code) && it.overlays.length === 0;

/**
 * The estimated size in bytes of the export, or null when it cannot be measured.
 * `quality` null is Original.
 */
export async function estimateSize(doc: PagesDoc, format: EstimateFormat, quality: ExportQuality, withCovers: boolean, isCancelled: () => boolean): Promise<number | null> {
    const items = doc.items.filter((it) => !it.hidden);
    if (!items.length) return 0;
    const covers = withCovers ? 2 : 0;

    // the pages whose pictures make up the file
    const picturePages = format === 'pdf' && !quality ? items.filter((it) => it.type === 'image') : format === 'docx' || format === 'html' || format === 'md' || format === 'txt' ? items.filter((it) => !isTextPage(it)) : items;
    const textPages = items.length - picturePages.length;

    let bytes = 0;
    // Original PDF: PDF pages are copied as they are — each page's share of its file
    if (format === 'pdf' && !quality) {
        const perSource = new Map<string, { size: number; pages: number; used: number }>();
        for (const it of items) {
            if (it.type !== 'pdf') continue;
            const s = perSource.get(it.src.id) ?? { size: it.src.file.size, pages: it.src.pageCount || 1, used: 0 };
            s.used++;
            perSource.set(it.src.id, s);
        }
        perSource.forEach((s) => (bytes += (s.size * Math.min(s.used, s.pages)) / s.pages));
    }

    if (format === 'txt') return Math.round(textPages * 2500 + 200); // text only: a page of text is about 2–3 KB

    const pics = picturePages.length + covers;
    if (pics > 0) {
        const mime = format === 'png' ? 'image/png' : 'image/jpeg';
        const longSide = quality?.longSide ?? (format === 'pdf' || format === 'png' || format === 'jpeg' ? 2400 : 1600);
        const q = format === 'png' ? 1 : quality?.jpeg ?? (format === 'pdf' || format === 'jpeg' ? 0.92 : 0.88);
        const pool = picturePages.length ? picturePages : items;
        const samples = Array.from(new Set([pool[0], pool[Math.floor(pool.length / 2)]]));
        let sum = 0;
        for (const it of samples) {
            if (isCancelled()) return null;
            try {
                sum += await samplePage(it, longSide, mime, q);
            } catch {
                return null;
            }
        }
        bytes += (sum / samples.length) * pics;
    }

    // text, markup and the file's own structure
    if (format === 'html') bytes = bytes * 1.37 + textPages * 6000 + 3000; // pictures are inlined as base64
    else if (format === 'docx' || format === 'md') bytes += textPages * 3000 + 8000;
    else bytes += 2000 + items.length * 400;
    return Math.round(bytes);
}

export function formatBytes(b: number): string {
    if (b < 1024) return `${b} B`;
    if (b < 1024 * 1024) return `${Math.round(b / 1024)} KB`;
    if (b < 1024 * 1024 * 1024) return `${(b / 1024 / 1024).toFixed(b < 10 * 1024 * 1024 ? 1 : 0)} MB`;
    return `${(b / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

import { getBitmap, MAX_IMPORT_SIDE, renderEdit, toBlob } from './imageops';
import { drawOverlays } from './overlays';
import type { Overlay, PagesDoc } from './types';

const LONG_SIDE_PT = 842; // an A4 sheet's long side, in PDF points

/**
 * Export quality, like a video's resolutions: the long side of every page picture in pixels and the JPEG quality.
 * `null` is Original: PDF pages are copied as they are (sharp at any zoom, text selectable) and pictures keep their
 * full size.
 */
export type ExportQuality = { longSide: number; jpeg: number } | null;

/** A PDF page drawn straight at `longSide` pixels on its long side (sharp at that size; no in-between JPEG). */
async function renderPdfPage(item: Extract<PagesDoc['items'][number], { type: 'pdf' }>, longSide: number): Promise<HTMLCanvasElement> {
    const page = await item.src.pdf.getPage(item.index + 1);
    const base = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: longSide / Math.max(base.width, base.height) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vp.width);
    canvas.height = Math.round(vp.height);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, canvas, viewport: vp } as never).promise;
    page.cleanup();
    return canvas;
}

/** The picture at exactly `longSide` pixels on its long side: larger pictures are reduced, smaller ones enlarged smoothly. */
function toLongSide(src: HTMLCanvasElement, longSide: number): HTMLCanvasElement {
    const k = longSide / Math.max(src.width, src.height);
    if (Math.abs(k - 1) < 0.001) return src;
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(src.width * k));
    out.height = Math.max(1, Math.round(src.height * k));
    const ctx = out.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, out.width, out.height);
    return out;
}

/**
 * Builds one PDF from all pages of the book, in order: pages of PDF files are copied as they are
 * (text stays selectable), pictures are exported with their edits applied.
 * pdf-lib is only downloaded when this is used.
 */
export async function exportMergedPdf(
    doc: PagesDoc,
    onProgress: (done: number, total: number) => void,
    /** front and back cover pictures (PNG) to put first and last, when the reader chose to include the covers */
    covers?: { front: Blob; back: Blob },
    quality: ExportQuality = null
): Promise<Blob> {
    const { PDFDocument, degrees } = await import('pdf-lib');
    const addJpegPage = async (canvas: HTMLCanvasElement, q: number) => {
        const blob = await toBlob(canvas, 'image/jpeg', q);
        const image = await out.embedJpg(new Uint8Array(await blob.arrayBuffer()));
        const k = LONG_SIDE_PT / Math.max(canvas.width, canvas.height);
        const page = out.addPage([canvas.width * k, canvas.height * k]);
        page.drawImage(image, { x: 0, y: 0, width: canvas.width * k, height: canvas.height * k });
    };
    const out = await PDFDocument.create();
    const addPicturePage = async (png: Blob) => {
        const image = await out.embedPng(new Uint8Array(await png.arrayBuffer()));
        const k = LONG_SIDE_PT / Math.max(image.width, image.height);
        const page = out.addPage([image.width * k, image.height * k]);
        page.drawImage(image, { x: 0, y: 0, width: image.width * k, height: image.height * k });
    };
    if (covers) await addPicturePage(covers.front);
    const opened = new Map<string, Awaited<ReturnType<typeof PDFDocument.load>>>();
    const total = doc.items.length;

    for (let i = 0; i < total; i++) {
        const item = doc.items[i];
        if (item.hidden) {
            // a hidden page is left out of the download
            onProgress(i + 1, total);
            continue;
        }
        if (item.type === 'pdf' && quality) {
            // a chosen resolution: the PDF page drawn as a picture of exactly that size (its text is no longer selectable)
            const canvas = await renderPdfPage(item, quality.longSide);
            if (item.overlays.length) await drawOverlays(canvas.getContext('2d')!, canvas.width, canvas.height, item.overlays);
            await addJpegPage(canvas, quality.jpeg);
        } else if (item.type === 'pdf') {
            let source = opened.get(item.src.id);
            if (!source) {
                source = await PDFDocument.load(await item.src.file.arrayBuffer(), { ignoreEncryption: true });
                opened.set(item.src.id, source);
            }
            const [page] = await out.copyPages(source, [item.index]);
            out.addPage(page);
            if (item.overlays.length) await stampOverlays(out, page, item.overlays, degrees);
        } else {
            // the picture with its edits, and anything placed on it, as one image
            // at a chosen resolution the page is made exactly that size (enlarged smoothly when the picture is smaller),
            // and what is placed on it is drawn at that size, so text and shapes on it are sharp
            const edited = renderEdit(await getBitmap(item.src), item.edit, quality ? Infinity : MAX_IMPORT_SIDE);
            const canvas = quality ? toLongSide(edited, quality.longSide) : edited;
            if (item.overlays.length) await drawOverlays(canvas.getContext('2d')!, canvas.width, canvas.height, item.overlays);
            await addJpegPage(canvas, quality?.jpeg ?? 0.92);
        }
        onProgress(i + 1, total);
        if (i % 4 === 3) await new Promise((r) => setTimeout(r)); // let the progress bar paint
    }

    if (covers) await addPicturePage(covers.back);
    out.setTitle(doc.title);
    out.setProducer('Flip reader');
    const bytes = await out.save();
    return new Blob([bytes as BlobPart], { type: 'application/pdf' });
}

/**
 * Puts everything placed on a PDF page on top of it, as one transparent picture the size of the page.
 * (Text boxes become part of that picture, so any language prints exactly as it looks, but is not selectable.)
 */
async function stampOverlays(
    out: { embedPng(bytes: Uint8Array): Promise<unknown> },
    page: {
        getRotation(): { angle: number };
        getMediaBox(): { x: number; y: number; width: number; height: number };
        drawImage(image: never, options: Record<string, unknown>): void;
    },
    overlays: Overlay[],
    degrees: (n: number) => unknown
) {
    const mb = page.getMediaBox();
    const rot = (((page.getRotation().angle % 360) + 360) % 360) as 0 | 90 | 180 | 270;
    // the size of the page as a reader sees it (a turned page swaps width and height)
    const dw = rot % 180 === 0 ? mb.width : mb.height;
    const dh = rot % 180 === 0 ? mb.height : mb.width;
    const k = Math.min(3, 2400 / Math.max(dw, dh)); // pixels per point
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(dw * k));
    canvas.height = Math.max(1, Math.round(dh * k));
    await drawOverlays(canvas.getContext('2d')!, canvas.width, canvas.height, overlays);
    const png = await toBlob(canvas, 'image/png', 1);
    const image = (await out.embedPng(new Uint8Array(await png.arrayBuffer()))) as never;

    const at =
        rot === 0
            ? { x: mb.x, y: mb.y, rotate: degrees(0) }
            : rot === 90
              ? { x: mb.x + mb.width, y: mb.y, rotate: degrees(90) }
              : rot === 180
                ? { x: mb.x + mb.width, y: mb.y + mb.height, rotate: degrees(180) }
                : { x: mb.x, y: mb.y + mb.height, rotate: degrees(270) };
    page.drawImage(image, { ...at, width: dw, height: dh });
}

/**
 * Every page of the book as a picture (PNG or JPEG), with its edits and everything placed on it, in one .zip:
 * `<name>-001.png`, `<name>-002.png` … (covers first and last when chosen). Hidden pages are left out, as in the PDF.
 * jszip is only downloaded when this is used.
 */
export async function exportPageImages(
    doc: PagesDoc,
    format: 'png' | 'jpeg',
    name: string,
    onProgress: (done: number, total: number) => void,
    covers?: { front: Blob; back: Blob },
    quality: ExportQuality = null
): Promise<Blob> {
    const JSZip = (await import('jszip')).default;
    const zip = new JSZip();
    const mime = format === 'png' ? 'image/png' : 'image/jpeg';
    const ext = format === 'png' ? 'png' : 'jpg';
    const base = name.replace(/[\\/:*?"<>|]+/g, '_') || 'Book';
    const pages: (() => Promise<Blob>)[] = [];

    const encode = async (canvas: HTMLCanvasElement) => toBlob(canvas, mime, format === 'png' ? 1 : quality?.jpeg ?? 0.92);
    const fromBlob = async (b: Blob) => {
        // a cover / rendered page drawn again in the chosen format (a JPEG keeps a white background)
        const bmp = await createImageBitmap(b);
        const c = document.createElement('canvas');
        c.width = bmp.width;
        c.height = bmp.height;
        const ctx = c.getContext('2d')!;
        if (format === 'jpeg') {
            ctx.fillStyle = '#fff';
            ctx.fillRect(0, 0, c.width, c.height);
        }
        ctx.drawImage(bmp, 0, 0);
        bmp.close();
        return c;
    };

    const sized = (c: HTMLCanvasElement) => (quality ? toLongSide(c, quality.longSide) : c);
    if (covers) pages.push(async () => encode(sized(await fromBlob(covers.front))));
    for (const item of doc.items) {
        if (item.hidden) continue;
        pages.push(async () => {
            let canvas: HTMLCanvasElement;
            if (item.type === 'pdf') {
                canvas = await renderPdfPage(item, quality?.longSide ?? MAX_IMPORT_SIDE);
            } else {
                const edited = renderEdit(await getBitmap(item.src), item.edit, quality ? Infinity : MAX_IMPORT_SIDE);
                canvas = quality ? toLongSide(edited, quality.longSide) : edited;
            }
            if (item.overlays.length) await drawOverlays(canvas.getContext('2d')!, canvas.width, canvas.height, item.overlays);
            return encode(canvas);
        });
    }
    if (covers) pages.push(async () => encode(sized(await fromBlob(covers.back))));

    const digits = Math.max(3, String(pages.length).length);
    for (let i = 0; i < pages.length; i++) {
        zip.file(`${base}-${String(i + 1).padStart(digits, '0')}.${ext}`, await pages[i]());
        onProgress(i + 1, pages.length);
        if (i % 4 === 3) await new Promise((r) => setTimeout(r)); // let the progress bar paint
    }
    return zip.generateAsync({ type: 'blob', compression: 'STORE' }); // pictures are already compressed
}

/** One page as a picture, with its edits and everything placed on it (for the document exports). */
export async function pageCanvas(item: PagesDoc['items'][number], longSide: number): Promise<HTMLCanvasElement> {
    let canvas: HTMLCanvasElement;
    if (item.type === 'pdf') canvas = await renderPdfPage(item, longSide);
    else canvas = toLongSide(renderEdit(await getBitmap(item.src), item.edit, Infinity), longSide);
    if (item.overlays.length) await drawOverlays(canvas.getContext('2d')!, canvas.width, canvas.height, item.overlays);
    return canvas;
}

/** Saves a blob as a file download. */
export function downloadBlob(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename.replace(/[\\/:*?"<>|]+/g, '_');
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

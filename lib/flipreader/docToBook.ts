import type { PageSettings } from '@/lib/editor/model/RichDocument';
import { elementToPageImages, fetchBlob } from '@/lib/flipreader/domToImage';
import type { ImageSource, PageDoc } from '@/lib/flipreader/types';

/** Width of each book page in pixels (about A4 at 150 dpi), sharp enough to read and small enough to keep in memory. */
const PAGE_WIDTH_PX = 1240;

async function toDataUrl(url: string): Promise<string> {
    if (!url || url.startsWith('data:')) return url;
    const blob = await fetchBlob(url); // a picture linked from another site comes through Pacewise's server
    return await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = () => reject(r.error);
        r.readAsDataURL(blob);
    });
}

/**
 * The HTML of one top-level block of the editor, as the document stores it (the same rules as the editor's own
 * serializer): a code block becomes <pre data-lang><code>, editing marks are dropped, and pictures are kept as
 * data URLs so the page can be opened again on its own.
 */
export async function blockHtml(block: Element): Promise<string> {
    const clone = block.cloneNode(true) as HTMLElement;
    const holder = document.createElement('div');
    holder.appendChild(clone);
    holder.querySelectorAll('.sr-code-widget').forEach((w) => {
        const pre = document.createElement('pre');
        pre.setAttribute('data-lang', w.getAttribute('data-lang') ?? 'plaintext');
        const code = document.createElement('code');
        code.textContent = w.getAttribute('data-code') ?? '';
        pre.appendChild(code);
        w.replaceWith(pre);
    });
    await Promise.all(
        Array.from(holder.querySelectorAll('img')).map(async (img) => {
            try {
                img.setAttribute('src', await toDataUrl(img.currentSrc || img.getAttribute('src') || ''));
            } catch {
                img.remove();
            }
            img.removeAttribute('data-sr-src');
            img.removeAttribute('draggable');
            img.classList.remove('sr-img-selected');
        })
    );
    holder.querySelectorAll('[contenteditable]').forEach((n) => n.removeAttribute('contenteditable'));
    holder.querySelectorAll('mark.sr-find').forEach((m) => m.replaceWith(...Array.from(m.childNodes)));
    return holder.innerHTML;
}

/**
 * Turns a rich-text document, as laid out in the editor (`pageEl` = its `.sr-page`), into book pages: the same
 * rendering the flip book's document mode uses on Apply (`elementToPageImages`), split between blocks. Every page
 * also keeps the document content that is on it (`src.doc`), so it can be edited again as a document.
 */
export async function documentToPages(
    pageEl: HTMLElement,
    opts: { title: string; pageW: number; pageH: number; background?: string; page?: PageSettings }
): Promise<ImageSource[]> {
    const title = opts.title.trim() || 'Document';
    const perPage: number[][] = [];
    const pages = await elementToPageImages(pageEl, opts.pageW, opts.pageH, opts.background || '#ffffff', title, undefined, perPage);
    const blocks = Array.from(pageEl.querySelectorAll(':scope .sr-surface > *'));
    const htmlOf = await Promise.all(blocks.map((b) => blockHtml(b)));
    return pages.map((src, i) => {
        const html = (perPage[i] ?? []).map((j) => htmlOf[j] ?? '').join('') || '<p></p>';
        const doc: PageDoc = { html, title, page: opts.page };
        return { ...src, doc };
    });
}

/** The pages of `documentToPages` as image files for the flip book, each with its document content. */
export async function documentToBookFiles(
    pageEl: HTMLElement,
    opts: { title: string; aspect: number; background?: string; page?: PageSettings }
): Promise<{ files: File[]; docs: PageDoc[] }> {
    const pageH = Math.round(PAGE_WIDTH_PX * opts.aspect);
    const title = opts.title.trim() || 'Document';
    const pages = await documentToPages(pageEl, { title, pageW: PAGE_WIDTH_PX, pageH, background: opts.background, page: opts.page });
    const pad = String(pages.length).length;
    const files = pages.map((p, i) => {
        const type = p.blob.type || 'image/jpeg';
        const ext = type.includes('png') ? 'png' : 'jpg';
        return new File([p.blob], `${title} — page ${String(i + 1).padStart(pad, '0')}.${ext}`, { type, lastModified: Date.now() });
    });
    return { files, docs: pages.map((p) => p.doc as PageDoc) };
}

/**
 * The book as an editable document: Word (.docx), HTML, Markdown (README.md) or plain text.
 *
 * Every page brings what it really holds, so nothing on it is lost:
 *  - a page written as a document (page editor's document mode, or a document turned into pages): its text, with
 *    headings, lists, tables, code and its pictures;
 *  - a code / text page: its code;
 *  - a PDF page: its text, plus a picture of the page when it also holds figures (charts, photos);
 *  - a picture page (or a scanned PDF page without text): the picture;
 *  - anything placed on a page (pictures, text boxes, shapes, drawings): a picture of the whole page after its text.
 * Covers, when chosen, come first and last as pictures. Hidden pages are left out, as in the PDF.
 */
import { pageCanvas, type ExportQuality } from './exportpdf';
import { toBlob } from './imageops';
import { pageToDocHtml } from './pageToDoc';
import type { PagesDoc } from './types';

export type DocFormat = 'docx' | 'html' | 'md' | 'txt';

interface Picture {
    blob: Blob;
    w: number;
    h: number;
    /** file name inside a .docx / Markdown .zip */
    file: string;
}

interface DocPage {
    html: string | null;
    picture: Picture | null;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** a PDF page that draws pictures (figures, photos), so its text alone would leave something out */
async function pdfPageHasPictures(item: Extract<PagesDoc['items'][number], { type: 'pdf' }>): Promise<boolean> {
    try {
        const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
        const page = await item.src.pdf.getPage(item.index + 1);
        const ops = await page.getOperatorList();
        const OPS = pdfjs.OPS as Record<string, number>;
        const pics = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintJpegXObject].filter((x) => x !== undefined));
        return ops.fnArray.some((f) => pics.has(f));
    } catch {
        return true; // not sure: keep the picture, so nothing is lost
    }
}

/** Reads every page of the book into text and pictures. */
async function collect(doc: PagesDoc, quality: ExportQuality, covers: { front: Blob; back: Blob } | undefined, onProgress: (done: number, total: number) => void): Promise<DocPage[]> {
    const longSide = quality?.longSide ?? 1600;
    const jpeg = quality?.jpeg ?? 0.88;
    let n = 0;
    const picture = async (canvas: HTMLCanvasElement): Promise<Picture> => {
        const blob = await toBlob(canvas, 'image/jpeg', jpeg);
        return { blob, w: canvas.width, h: canvas.height, file: `image-${String(++n).padStart(3, '0')}.jpg` };
    };
    const coverPicture = async (b: Blob): Promise<Picture> => {
        const bmp = await createImageBitmap(b);
        const c = document.createElement('canvas');
        const k = Math.min(1, longSide / Math.max(bmp.width, bmp.height));
        c.width = Math.round(bmp.width * k);
        c.height = Math.round(bmp.height * k);
        const ctx = c.getContext('2d')!;
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(bmp, 0, 0, c.width, c.height);
        bmp.close();
        return picture(c);
    };

    const items = doc.items.filter((it) => !it.hidden);
    const total = items.length + (covers ? 2 : 0);
    const out: DocPage[] = [];
    let done = 0;
    const step = async () => {
        onProgress(++done, total);
        if (done % 4 === 0) await new Promise((r) => setTimeout(r));
    };

    if (covers) {
        out.push({ html: null, picture: await coverPicture(covers.front) });
        await step();
    }
    for (const item of items) {
        let html: string | null = null;
        let needPicture = item.overlays.length > 0;
        if (item.type === 'image' && (item.src.docHtml || item.src.doc?.html)) html = item.src.docHtml || item.src.doc!.html;
        else if (item.type === 'image' && item.src.code) html = `<pre><code>${esc(item.src.code.text)}</code></pre>`;
        else if (item.type === 'pdf') {
            html = await pageToDocHtml(item).catch(() => null);
            if (html && (await pdfPageHasPictures(item))) needPicture = true;
        }
        if (!html || !html.replace(/<[^>]+>/g, '').trim()) {
            html = null;
            needPicture = true;
        }
        out.push({ html, picture: needPicture ? await picture(await pageCanvas(item, longSide)) : null });
        await step();
    }
    if (covers) {
        out.push({ html: null, picture: await coverPicture(covers.back) });
        await step();
    }
    return out;
}

const blobToDataUrl = (b: Blob) =>
    new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = () => reject(r.error);
        r.readAsDataURL(b);
    });

const dataUrlToBlob = (u: string): Blob | null => {
    const m = /^data:([^;,]+)(;base64)?,([\s\S]*)$/.exec(u);
    if (!m) return null;
    const bytes = m[2] ? Uint8Array.from(atob(m[3]), (c) => c.charCodeAt(0)) : new TextEncoder().encode(decodeURIComponent(m[3]));
    return new Blob([bytes], { type: m[1] });
};

const parse = (html: string) => new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html').body;

/* ------------------------------------------------------------------ HTML ------------------------------------------------------------------ */

async function buildHtml(title: string, pages: DocPage[]): Promise<Blob> {
    const parts: string[] = [];
    for (const [i, p] of pages.entries()) {
        const body: string[] = [];
        if (p.html) body.push(p.html);
        if (p.picture) body.push(`<figure class="page-picture"><img src="${await blobToDataUrl(p.picture.blob)}" width="${p.picture.w}" height="${p.picture.h}" alt="Page ${i + 1}"></figure>`);
        parts.push(`<section class="page" id="page-${i + 1}">\n${body.join('\n')}\n</section>`);
    }
    const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="Pacewise">
<title>${esc(title)}</title>
<style>
  :root { color-scheme: light dark; --fg: #1d1d1f; --dim: #6e6e73; --bg: #ffffff; --soft: #f5f5f7; --line: #d2d2d7; --link: #0066cc; }
  @media (prefers-color-scheme: dark) { :root { --fg: #f5f5f7; --dim: #a1a1a6; --bg: #000; --soft: #1d1d1f; --line: #424245; --link: #2997ff; } }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 17px/1.6 -apple-system, BlinkMacSystemFont, 'SF Pro Text', Inter, 'Helvetica Neue', Arial, sans-serif; }
  main { max-width: 760px; margin: 0 auto; padding: 48px 24px 96px; }
  h1.title { font-size: 40px; line-height: 1.1; letter-spacing: -0.02em; margin: 0 0 40px; }
  .page { padding: 8px 0 40px; border-bottom: 1px solid var(--line); margin-bottom: 40px; }
  .page:last-child { border-bottom: 0; }
  h1, h2, h3, h4 { line-height: 1.2; letter-spacing: -0.01em; }
  a { color: var(--link); }
  img { max-width: 100%; height: auto; }
  figure { margin: 24px 0; }
  .page-picture img { display: block; margin: 0 auto; border-radius: 6px; box-shadow: 0 1px 4px rgba(0,0,0,.15); }
  pre { background: var(--soft); padding: 16px; border-radius: 10px; overflow: auto; font: 14px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.92em; }
  table { border-collapse: collapse; margin: 16px 0; }
  th, td { border: 1px solid var(--line); padding: 6px 10px; text-align: left; }
  blockquote { margin: 16px 0; padding-left: 16px; border-left: 3px solid var(--line); color: var(--dim); }
</style>
</head>
<body>
<main>
<h1 class="title">${esc(title)}</h1>
${parts.join('\n')}
</main>
</body>
</html>
`;
    return new Blob([html], { type: 'text/html;charset=utf-8' });
}

/* --------------------------------------------------------------- Markdown --------------------------------------------------------------- */

/** HTML to Markdown (GitHub flavour): headings, emphasis, code, lists, tables, links, pictures, quotes, rules. */
function toMarkdown(root: HTMLElement, addImage: (src: string, alt: string) => string): string {
    const inline = (n: Node): string => {
        if (n.nodeType === 3) return (n.textContent ?? '').replace(/\s+/g, ' ').replace(/([*_`\\[\]])/g, '\\$1');
        if (n.nodeType !== 1) return '';
        const el = n as HTMLElement;
        const kids = () => Array.from(el.childNodes).map(inline).join('');
        switch (el.tagName) {
            case 'B': case 'STRONG': { const t = kids().trim(); return t ? `**${t}**` : ''; }
            case 'I': case 'EM': { const t = kids().trim(); return t ? `*${t}*` : ''; }
            case 'S': case 'DEL': case 'STRIKE': { const t = kids().trim(); return t ? `~~${t}~~` : ''; }
            case 'CODE': case 'KBD': { const t = el.textContent ?? ''; return t.includes('`') ? `\`\` ${t} \`\`` : `\`${t}\``; }
            case 'A': { const href = el.getAttribute('href'); const t = kids().trim(); return href ? `[${t || href}](${href})` : t; }
            case 'IMG': { const src = el.getAttribute('src') ?? ''; return src ? addImage(src, el.getAttribute('alt') ?? '') : ''; }
            case 'BR': return '  \n';
            default: return kids();
        }
    };
    const blocks: string[] = [];
    const block = (el: Element, indent = ''): void => {
        const tag = el.tagName;
        if (/^H[1-6]$/.test(tag)) { blocks.push(`${'#'.repeat(Math.min(6, Number(tag[1]) + 1))} ${inline(el).trim()}`); return; }
        if (tag === 'PRE') { const lang = el.getAttribute('data-lang') ?? ''; blocks.push('```' + (lang === 'plaintext' ? '' : lang) + '\n' + (el.textContent ?? '').replace(/\n$/, '') + '\n```'); return; }
        if (tag === 'UL' || tag === 'OL') {
            const lines: string[] = [];
            Array.from(el.children).forEach((li, i) => {
                const mark = tag === 'OL' ? `${i + 1}.` : '-';
                const nested = Array.from(li.children).filter((c) => c.tagName === 'UL' || c.tagName === 'OL');
                const own = Array.from(li.childNodes).filter((c) => !(c.nodeType === 1 && nested.includes(c as Element))).map(inline).join('').trim();
                lines.push(`${indent}${mark} ${own}`);
                nested.forEach((sub) => { const before = blocks.length; block(sub, indent + '   '); lines.push(...blocks.splice(before)); });
            });
            blocks.push(lines.join('\n'));
            return;
        }
        if (tag === 'TABLE') {
            const rows = Array.from(el.querySelectorAll('tr')).map((tr) => Array.from(tr.children).map((c) => inline(c).trim().replace(/\|/g, '\\|')));
            if (!rows.length) return;
            const cols = Math.max(...rows.map((r) => r.length));
            const pad = (r: string[]) => [...r, ...Array(cols - r.length).fill('')];
            blocks.push([`| ${pad(rows[0]).join(' | ')} |`, `| ${Array(cols).fill('---').join(' | ')} |`, ...rows.slice(1).map((r) => `| ${pad(r).join(' | ')} |`)].join('\n'));
            return;
        }
        if (tag === 'BLOCKQUOTE') { const before = blocks.length; Array.from(el.children).forEach((c) => block(c)); const inner = blocks.splice(before).join('\n\n') || inline(el).trim(); blocks.push(inner.split('\n').map((l) => `> ${l}`).join('\n')); return; }
        if (tag === 'HR') { blocks.push('---'); return; }
        if (tag === 'FIGURE' || tag === 'DIV' || tag === 'SECTION') {
            const hasBlocks = Array.from(el.children).some((c) => /^(P|DIV|H[1-6]|PRE|UL|OL|TABLE|BLOCKQUOTE|FIGURE|HR|SECTION)$/.test(c.tagName));
            if (hasBlocks) { Array.from(el.childNodes).forEach((c) => (c.nodeType === 1 ? block(c as Element, indent) : (c.textContent ?? '').trim() && blocks.push(inline(c).trim()))); return; }
        }
        const t = inline(el).trim();
        if (t) blocks.push(t);
    };
    Array.from(root.childNodes).forEach((c) => (c.nodeType === 1 ? block(c as Element) : (c.textContent ?? '').trim() && blocks.push(inline(c).trim())));
    return blocks.join('\n\n');
}

async function buildMarkdown(title: string, pages: DocPage[]): Promise<{ blob: Blob; zip: boolean }> {
    const files: { name: string; blob: Blob }[] = [];
    let k = 0;
    const addImage = (src: string, alt: string) => {
        const b = src.startsWith('data:') ? dataUrlToBlob(src) : null;
        if (!b) return `![${alt}](${src})`;
        const name = `images/figure-${String(++k).padStart(3, '0')}.${b.type.includes('png') ? 'png' : 'jpg'}`;
        files.push({ name, blob: b });
        return `![${alt}](${name})`;
    };
    const parts = [`# ${title}`];
    pages.forEach((p, i) => {
        if (p.html) parts.push(toMarkdown(parse(p.html), addImage));
        if (p.picture) {
            const name = `images/${p.picture.file}`;
            files.push({ name, blob: p.picture.blob });
            parts.push(`![Page ${i + 1}](${name})`);
        }
        if (i < pages.length - 1) parts.push('---');
    });
    const md = new Blob([parts.join('\n\n') + '\n'], { type: 'text/markdown;charset=utf-8' });
    if (!files.length) return { blob: md, zip: false };
    // pictures: README.md and an images folder, in one .zip
    const JSZip = (await import('jszip')).default;
    const zip = new JSZip();
    zip.file('README.md', md);
    files.forEach((f) => zip.file(f.name, f.blob));
    return { blob: await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' }), zip: true };
}

/* ------------------------------------------------------------- plain text ------------------------------------------------------------- */

function buildText(title: string, pages: DocPage[]): Blob {
    const parts = [title, '='.repeat(Math.min(60, title.length))];
    pages.forEach((p, i) => {
        if (p.html) {
            const root = parse(p.html);
            root.querySelectorAll('br').forEach((b) => b.replaceWith('\n'));
            root.querySelectorAll('p, div, h1, h2, h3, h4, h5, h6, li, tr, pre, blockquote, figure').forEach((b) => b.append('\n'));
            root.querySelectorAll('td, th').forEach((c) => c.append('\t'));
            root.querySelectorAll('img').forEach((img) => img.replaceWith(`[picture${img.getAttribute('alt') ? `: ${img.getAttribute('alt')}` : ''}]`));
            parts.push((root.textContent ?? '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim());
        }
        if (p.picture) parts.push(`[Page ${i + 1}: picture]`);
        if (i < pages.length - 1) parts.push('\n' + '-'.repeat(40) + '\n');
    });
    return new Blob([parts.join('\n\n') + '\n'], { type: 'text/plain;charset=utf-8' });
}

/* --------------------------------------------------------------- Word .docx --------------------------------------------------------------- */

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const EMU_PER_PX = 9525; // at 96 dpi
const MAX_W_EMU = 5_943_600; // text width of a page with 1-inch margins (6.5 in)
const MAX_H_EMU = 8_229_600; // 9 in

interface RunProps { b?: boolean; i?: boolean; u?: boolean; s?: boolean; code?: boolean; sup?: boolean; sub?: boolean; link?: boolean }

class DocxWriter {
    media: { name: string; blob: Blob; rel: string }[] = [];
    private pics = 0;

    async picture(blob: Blob, w: number, h: number): Promise<string> {
        const n = ++this.pics;
        const ext = blob.type.includes('png') ? 'png' : blob.type.includes('gif') ? 'gif' : 'jpeg';
        const rel = `rIdImg${n}`;
        this.media.push({ name: `image${n}.${ext}`, blob, rel });
        let cx = Math.max(1, w) * EMU_PER_PX;
        let cy = Math.max(1, h) * EMU_PER_PX;
        const k = Math.min(1, MAX_W_EMU / cx, MAX_H_EMU / cy);
        cx = Math.round(cx * k);
        cy = Math.round(cy * k);
        return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${n}" name="Picture ${n}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${n}" name="image${n}.${ext}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rel}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
    }

    private run(text: string, p: RunProps): string {
        const rpr = [p.b && '<w:b/>', p.i && '<w:i/>', (p.u || p.link) && '<w:u w:val="single"/>', p.s && '<w:strike/>', p.code && '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="20"/>', p.link && '<w:color w:val="0563C1"/>', p.sup && '<w:vertAlign w:val="superscript"/>', p.sub && '<w:vertAlign w:val="subscript"/>'].filter(Boolean).join('');
        return `<w:r>${rpr ? `<w:rPr>${rpr}</w:rPr>` : ''}<w:t xml:space="preserve">${xml(text)}</w:t></w:r>`;
    }

    /** the runs of inline content */
    private async runs(n: Node, p: RunProps): Promise<string> {
        if (n.nodeType === 3) {
            const t = (n.textContent ?? '').replace(/\s+/g, ' ');
            return t ? this.run(t, p) : '';
        }
        if (n.nodeType !== 1) return '';
        const el = n as HTMLElement;
        const tag = el.tagName;
        if (tag === 'BR') return '<w:r><w:br/></w:r>';
        if (tag === 'IMG') return this.imgRuns(el as HTMLImageElement);
        const q: RunProps = { ...p };
        if (tag === 'B' || tag === 'STRONG' || /bold|[6-9]00/.test(el.style.fontWeight)) q.b = true;
        if (tag === 'I' || tag === 'EM' || el.style.fontStyle === 'italic') q.i = true;
        if (tag === 'U' || /underline/.test(el.style.textDecoration)) q.u = true;
        if (tag === 'S' || tag === 'DEL' || tag === 'STRIKE' || /line-through/.test(el.style.textDecoration)) q.s = true;
        if (tag === 'CODE' || tag === 'KBD' || tag === 'SAMP') q.code = true;
        if (tag === 'SUP') q.sup = true;
        if (tag === 'SUB') q.sub = true;
        if (tag === 'A') q.link = true;
        let out = '';
        for (const c of Array.from(el.childNodes)) out += await this.runs(c, q);
        return out;
    }

    private async imgRuns(img: HTMLImageElement): Promise<string> {
        const src = img.getAttribute('src') ?? '';
        const blob = src.startsWith('data:') ? dataUrlToBlob(src) : null;
        if (!blob || !/image\/(png|jpe?g|gif)/.test(blob.type)) return img.alt ? this.run(`[${img.alt}]`, { i: true }) : '';
        let w = Number(img.getAttribute('width')) || 0;
        let h = Number(img.getAttribute('height')) || 0;
        if (!w || !h) {
            try {
                const bmp = await createImageBitmap(blob);
                w = bmp.width;
                h = bmp.height;
                bmp.close();
            } catch {
                w = 400;
                h = 300;
            }
        }
        return this.picture(blob, w, h);
    }

    private para(content: string, style?: string, extra = ''): string {
        const ppr = style || extra ? `<w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${extra}</w:pPr>` : '';
        return `<w:p>${ppr}${content}</w:p>`;
    }

    /** the paragraphs (and tables) of block content */
    async blocks(root: Element): Promise<string> {
        let out = '';
        let pending = '';
        const flush = () => {
            if (pending.replace(/<[^>]+>/g, '').trim() || pending.includes('<w:drawing>')) out += this.para(pending);
            pending = '';
        };
        for (const n of Array.from(root.childNodes)) {
            if (n.nodeType !== 1) {
                pending += await this.runs(n, {});
                continue;
            }
            const el = n as HTMLElement;
            const tag = el.tagName;
            if (/^H[1-6]$/.test(tag)) {
                flush();
                out += this.para(await this.runs(el, {}), `Heading${Math.min(3, Number(tag[1]))}`);
            } else if (tag === 'PRE') {
                flush();
                const lines = (el.textContent ?? '').replace(/\n$/, '').split('\n');
                out += this.para(lines.map((l, i) => (i ? '<w:r><w:br/></w:r>' : '') + this.run(l || ' ', { code: true })).join(''), 'Code');
            } else if (tag === 'UL' || tag === 'OL') {
                flush();
                out += await this.list(el, tag === 'OL', 0);
            } else if (tag === 'TABLE') {
                flush();
                out += await this.table(el as HTMLTableElement);
            } else if (tag === 'HR') {
                flush();
                out += this.para('', undefined, '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BFBFBF"/></w:pBdr>');
            } else if (tag === 'BLOCKQUOTE') {
                flush();
                out += (await this.blocks(el)).replace(/<w:p>(<w:pPr>)?/g, (_m, has) => (has ? '<w:p><w:pPr><w:pStyle w:val="Quote"/>' : '<w:p><w:pPr><w:pStyle w:val="Quote"/></w:pPr>'));
            } else if (/^(P|DIV|SECTION|ARTICLE|FIGURE|FIGCAPTION|HEADER|FOOTER|MAIN|ASIDE)$/.test(tag)) {
                flush();
                const hasBlocks = Array.from(el.children).some((c) => /^(P|DIV|H[1-6]|PRE|UL|OL|TABLE|BLOCKQUOTE|FIGURE|HR|SECTION)$/.test(c.tagName));
                if (hasBlocks) out += await this.blocks(el);
                else {
                    const align = el.style.textAlign;
                    const jc = align === 'center' ? '<w:jc w:val="center"/>' : align === 'right' ? '<w:jc w:val="right"/>' : '';
                    const r = await this.runs(el, {});
                    if (r) out += this.para(r, tag === 'FIGCAPTION' ? 'Caption' : undefined, tag === 'FIGURE' ? '<w:jc w:val="center"/>' : jc);
                }
            } else {
                pending += await this.runs(el, {});
            }
        }
        flush();
        return out;
    }

    private async list(el: Element, ordered: boolean, level: number): Promise<string> {
        let out = '';
        let i = 0;
        for (const li of Array.from(el.children)) {
            if (li.tagName !== 'LI') continue;
            i++;
            const nested = Array.from(li.children).filter((c) => c.tagName === 'UL' || c.tagName === 'OL');
            let runs = '';
            for (const c of Array.from(li.childNodes)) if (!(c.nodeType === 1 && nested.includes(c as Element))) runs += await this.runs(c, {});
            const mark = ordered ? `${i}.` : level % 2 ? '◦' : '•';
            const checked = li.getAttribute('data-checked');
            const box = checked === 'true' ? '☑ ' : checked === 'false' ? '☐ ' : '';
            out += this.para(this.run(`${box ? '' : mark}\t`, {}) + (box ? this.run(box, {}) : '') + runs, 'ListParagraph', `<w:ind w:left="${720 + level * 360}" w:hanging="360"/>`);
            for (const sub of nested) out += await this.list(sub, sub.tagName === 'OL', level + 1);
        }
        return out;
    }

    private async table(t: HTMLTableElement): Promise<string> {
        const rows = Array.from(t.querySelectorAll(':scope > tr, :scope > thead > tr, :scope > tbody > tr, :scope > tfoot > tr'));
        if (!rows.length) return '';
        const cols = Math.max(...rows.map((r) => Array.from(r.children).reduce((a, c) => a + (Number(c.getAttribute('colspan')) || 1), 0)));
        const w = Math.floor(9360 / Math.max(1, cols)); // 6.5 in in twips
        let out = `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="' + w + '"/>'.repeat(cols)}</w:tblGrid>`;
        for (const r of rows) {
            out += '<w:tr>';
            for (const c of Array.from(r.children)) {
                const span = Number(c.getAttribute('colspan')) || 1;
                let inner = await this.blocks(c);
                if (c.tagName === 'TH') inner = inner.replace(/<w:r>(<w:rPr>)?/g, (_m, has) => (has ? '<w:r><w:rPr><w:b/>' : '<w:r><w:rPr><w:b/></w:rPr>'));
                out += `<w:tc><w:tcPr><w:tcW w:w="${w * span}" w:type="dxa"/>${span > 1 ? `<w:gridSpan w:val="${span}"/>` : ''}</w:tcPr>${inner || '<w:p/>'}</w:tc>`;
            }
            out += '</w:tr>';
        }
        return out + '</w:tbl><w:p/>';
    }

    pageBreak(): string {
        return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
    }

    title(text: string): string {
        return this.para(this.run(text, {}), 'Title');
    }
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="360"/></w:pPr><w:rPr><w:sz w:val="56"/><w:szCs w:val="56"/><w:b/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="360" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/><w:szCs w:val="36"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="280" w:after="100"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="30"/><w:szCs w:val="30"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F3F3F3"/><w:spacing w:after="160" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="19"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:ind w:left="567"/></w:pPr><w:rPr><w:i/><w:color w:val="595959"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:i/><w:color w:val="595959"/><w:sz w:val="18"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="60"/></w:pPr></w:style>
<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/><w:left w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/><w:right w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/></w:tblBorders><w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>
</w:styles>`;

async function buildDocx(title: string, pages: DocPage[]): Promise<Blob> {
    const w = new DocxWriter();
    let body = w.title(title);
    for (const [i, p] of pages.entries()) {
        if (i > 0) body += w.pageBreak();
        if (p.html) body += await w.blocks(parse(p.html));
        if (p.picture) body += `<w:p><w:pPr><w:jc w:val="center"/></w:pPr>${await w.picture(p.picture.blob, p.picture.w, p.picture.h)}</w:p>`;
    }
    const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`;
    const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${w.media.map((m) => `<Relationship Id="${m.rel}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${m.name}"/>`).join('')}</Relationships>`;
    const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="gif" ContentType="image/gif"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`;
    const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xml(title)}</dc:title><dc:creator>Pacewise</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`;
    const pkgRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`;

    const JSZip = (await import('jszip')).default;
    const zip = new JSZip();
    zip.file('[Content_Types].xml', types);
    zip.file('_rels/.rels', pkgRels);
    zip.file('docProps/core.xml', core);
    zip.file('word/document.xml', doc);
    zip.file('word/styles.xml', STYLES);
    zip.file('word/_rels/document.xml.rels', rels);
    w.media.forEach((m) => zip.file(`word/media/${m.name}`, m.blob));
    return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}

/* ---------------------------------------------------------------- entry ---------------------------------------------------------------- */

/** The book as a document file. Returns the file and its extension (Markdown with pictures becomes a .zip). */
export async function exportDocument(
    doc: PagesDoc,
    format: DocFormat,
    title: string,
    onProgress: (done: number, total: number) => void,
    covers?: { front: Blob; back: Blob },
    quality: ExportQuality = null
): Promise<{ blob: Blob; ext: string }> {
    const pages = await collect(doc, quality, covers, onProgress);
    if (format === 'docx') return { blob: await buildDocx(title, pages), ext: 'docx' };
    if (format === 'html') return { blob: await buildHtml(title, pages), ext: 'html' };
    if (format === 'txt') return { blob: buildText(title, pages), ext: 'txt' };
    const md = await buildMarkdown(title, pages);
    return { blob: md.blob, ext: md.zip ? 'zip' : 'md' };
}

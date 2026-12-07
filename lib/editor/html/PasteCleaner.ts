/**
 * Text copied from a web page (a dark-themed site such as LeetCode, an IDE, a chat app) carries that page's own
 * colours as inline styles: a black block background, near-white text, dark "chips" behind inline code. Pasted into
 * a document they show as black boxes on the page and stay that way when the document's theme changes.
 *
 * `cleanPastedHtml` makes pasted content take the document's own colours (like Notion / Google Docs "paste and
 * match"): every background goes, and so does every text colour except clearly coloured text (a teal "Easy", a red
 * warning) that reads on both a light and a dark page.
 *
 * `cleanInheritedColors` runs when a document is opened, so content pasted before this existed is fixed too. It is
 * narrower, so colours chosen in the editor itself stay: only backgrounds on whole blocks / tables, dark backgrounds
 * behind text, and near-white text go.
 */

type Rgba = { r: number; g: number; b: number; a: number };

const NAMED: Record<string, Rgba> = {
  black: { r: 0, g: 0, b: 0, a: 1 },
  white: { r: 255, g: 255, b: 255, a: 1 },
  transparent: { r: 0, g: 0, b: 0, a: 0 },
};

function parseColor(value: string): Rgba | null {
  const v = value.trim().toLowerCase();
  if (NAMED[v]) return NAMED[v];
  const hex = /^#([0-9a-f]{3,8})$/.exec(v);
  if (hex) {
    let h = hex[1];
    if (h.length === 3 || h.length === 4) h = h.split("").map((c) => c + c).join("");
    if (h.length !== 6 && h.length !== 8) return null;
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) / 255 : 1 };
  }
  const fn = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(v);
  if (fn) {
    const a = fn[4] === undefined ? 1 : fn[4].endsWith("%") ? parseFloat(fn[4]) / 100 : parseFloat(fn[4]);
    return { r: +fn[1], g: +fn[2], b: +fn[3], a };
  }
  return null;
}

/** relative luminance, 0 (black) to 1 (white) */
function luminance({ r, g, b }: Rgba): number {
  const c = (x: number) => {
    const s = x / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
}

function saturation({ r, g, b }: Rgba): number {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  return max === 0 ? 0 : (max - min) / max;
}

/** a colour that is clearly a colour (not grey / black / white) and readable on both a light and a dark page */
function isAccent(c: Rgba): boolean {
  const l = luminance(c);
  return c.a > 0.5 && saturation(c) >= 0.35 && l >= 0.08 && l <= 0.6;
}

const BLOCK = new Set([
  "P", "DIV", "SECTION", "ARTICLE", "MAIN", "HEADER", "FOOTER", "ASIDE", "NAV", "BLOCKQUOTE", "PRE", "UL", "OL", "LI",
  "DL", "DT", "DD", "TABLE", "THEAD", "TBODY", "TFOOT", "TR", "TD", "TH", "CAPTION", "H1", "H2", "H3", "H4", "H5", "H6",
  "FIGURE", "FIGCAPTION", "BODY", "HR",
]);

const BG_PROPS = ["background", "background-color", "background-image"];

type Mode = "paste" | "load";

function cleanElement(el: HTMLElement, mode: Mode): void {
  el.removeAttribute("bgcolor");

  // <font color="…">
  if (el.tagName === "FONT" && el.hasAttribute("color")) {
    const c = parseColor(el.getAttribute("color") ?? "");
    const drop = mode === "paste" ? !c || !isAccent(c) : !!c && luminance(c) > 0.8;
    if (drop) el.removeAttribute("color");
  }

  const style = el.style;
  if (!style || !style.length) return;

  let darkBg = false;

  for (const prop of BG_PROPS) {
    const v = style.getPropertyValue(prop);
    if (!v) continue;
    if (mode === "paste") {
      style.removeProperty(prop);
      continue;
    }
    // load: only what can only be a paste leftover
    const c = parseColor(v);
    const dark = !!c && c.a > 0.3 && luminance(c) < 0.25;
    if (dark) darkBg = true;
    if (BLOCK.has(el.tagName) || dark || prop === "background-image") style.removeProperty(prop);
  }

  const color = style.getPropertyValue("color");
  if (color) {
    const c = parseColor(color);
    if (mode === "paste") {
      if (!c || !isAccent(c)) style.removeProperty("color");
    } else if (c && (luminance(c) > 0.8 || (darkBg && !isAccent(c)))) {
      // near-white text (made for a dark background), or text that sat on a dark background that is now gone
      style.removeProperty("color");
    }
  }

  if (!style.length) el.removeAttribute("style");
}

/** Cleans every element under `root` (not `root` itself). */
function cleanTree(root: ParentNode, mode: Mode): void {
  root.querySelectorAll<HTMLElement>("[style], [bgcolor], font[color]").forEach((el) => cleanElement(el, mode));
}

/** HTML from the clipboard, with the source page's backgrounds and text colours removed (see the top of this file). */
export function cleanPastedHtml(html: string): string {
  if (typeof DOMParser === "undefined") return html;
  const doc = new DOMParser().parseFromString(html, "text/html");
  cleanTree(doc.body, "paste");
  return doc.body.innerHTML;
}

/** An opened document: backgrounds and text colours left by earlier pastes are removed (see the top of this file). */
export function cleanInheritedColors(root: HTMLElement): void {
  cleanTree(root, "load");
}

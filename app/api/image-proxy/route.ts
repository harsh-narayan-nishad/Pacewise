/**
 * Same-origin image fetch for the document editor.
 *
 * A picture pasted from another site (e.g. LeetCode) arrives as a link to that site. To keep it in the document (and
 * to draw it into a book page) the editor needs the picture's bytes, but most sites do not allow other sites to read
 * their images (no CORS headers), so the browser cannot fetch them itself. This route fetches the picture on the
 * server and hands it back to Pacewise's own pages only.
 *
 * Guarded against misuse as an open proxy / SSRF:
 *  - only requests from Pacewise's own pages (Sec-Fetch-Site), only GET;
 *  - only http(s) URLs on the default ports, with no credentials in them;
 *  - every host (and every redirect, at most 3) is resolved and refused if any address is private, loopback,
 *    link-local, multicast or otherwise not on the public internet;
 *  - only real raster images (png, jpeg, gif, webp, avif; never SVG), at most 12 MB, within 10 s.
 */
import { lookup } from "node:dns/promises";
import net from "node:net";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 12 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;
const IMAGE_TYPES = /^image\/(png|jpeg|gif|webp|avif)$/i;

function fail(status: number, message: string): Response {
  return new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}

function ipv4Blocked(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 || // this network, private, loopback, multicast / reserved
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local (cloud metadata)
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) || // IETF protocol assignments, TEST-NET-1
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51) || (a === 203 && b === 0) // TEST-NET-2/3
  );
}

function ipBlocked(ip: string): boolean {
  if (net.isIPv4(ip)) return ipv4Blocked(ip);
  if (!net.isIPv6(ip)) return true;
  const v6 = ip.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v6);
  if (mapped) return ipv4Blocked(mapped[1]);
  return (
    v6 === "::" || v6 === "::1" ||
    v6.startsWith("fc") || v6.startsWith("fd") || // unique local
    /^fe[89ab]/.test(v6) || // link-local
    v6.startsWith("ff") || // multicast
    v6.startsWith("64:ff9b") || v6.startsWith("2001:db8") // NAT64, documentation
  );
}

/** The URL if it may be fetched, else null. */
async function checkUrl(raw: string): Promise<URL | null> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (url.port && url.port !== "80" && url.port !== "443") return null;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return null;
  try {
    const addrs = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true, verbatim: true });
    if (!addrs.length || addrs.some((a) => ipBlocked(a.address))) return null;
  } catch {
    return null;
  }
  return url;
}

export async function GET(req: Request): Promise<Response> {
  // Pacewise's own pages only (browsers send this header; a cross-site page or another origin is refused)
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return fail(403, "Not allowed.");

  const target = new URL(req.url).searchParams.get("url");
  if (!target || target.length > 4096) return fail(400, "Missing image URL.");

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    let next: string = target;
    let res: Response | null = null;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const url = await checkUrl(next);
      if (!url) return fail(400, "This image address is not allowed.");
      res = await fetch(url, {
        redirect: "manual",
        signal: ctrl.signal,
        headers: { Accept: "image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9", "User-Agent": "Mozilla/5.0 (compatible; PacewiseImageFetch/1.0)" },
        cache: "no-store",
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (!loc) return fail(502, "The image could not be fetched.");
        next = new URL(loc, url).toString();
        res = null;
        continue;
      }
      break;
    }
    if (!res) return fail(502, "Too many redirects.");
    if (!res.ok || !res.body) return fail(502, "The image could not be fetched.");

    const type = (res.headers.get("content-type") ?? "").split(";")[0].trim();
    if (!IMAGE_TYPES.test(type)) return fail(415, "That address is not a supported image.");
    const declared = Number(res.headers.get("content-length") ?? "0");
    if (declared > MAX_BYTES) return fail(413, "The image is larger than 12 MB.");

    // read with a hard size cap (content-length can be missing or wrong)
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) {
        ctrl.abort();
        return fail(413, "The image is larger than 12 MB.");
      }
      chunks.push(value);
    }
    const body = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) {
      body.set(c, at);
      at += c.byteLength;
    }

    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": type,
        "Content-Length": String(size),
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'",
      },
    });
  } catch {
    return fail(502, "The image could not be fetched.");
  } finally {
    clearTimeout(timer);
  }
}

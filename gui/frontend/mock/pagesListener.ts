/**
 * The mock's pages listener, as the daemon's (internal/daemon/pages.go, host.go;
 * internal/preview/preview.go; internal/bridge; internal/pagelib; internal/theme/frame.go):
 * its own port, pages at `http://<grant>.localhost:<port>/<rel>` (a grant host) or
 * `http://127.0.0.1:<port>/preview/<grant>/<rel>`, and the /cf/ files beside them, on a
 * grant host where the grant has no file of that name. The API listener answers 404 there.
 */
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { bridgeRoute } from "./bridge";
import { frameTag, navigated } from "./frame";
import type { MockFiles } from "./files";
import { byteRange } from "./media";
import { pagelibRoute } from "./pagelib";
import { insertInHead, mockPaintTag, themeRoute } from "./theme";

/** preview.CSP: a page served alone still runs in a sandbox, as its frame has it. */
const CSP = "sandbox allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";

/** http.Error: the words, as text, not sniffed. */
export function httpError(res: ServerResponse, status: number, text: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, { ...headers, "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" });
  res.end(`${text}\n`);
}

/** http.NotFound. */
export function notFound(res: ServerResponse, headers: Record<string, string> = {}): void {
  httpError(res, 404, "404 page not found", headers);
}

/** A GET or HEAD only route's refusal of any other method. */
export function onlyGet(req: IncomingMessage, res: ServerResponse, headers: Record<string, string> = {}): boolean {
  if (req.method === "GET" || req.method === "HEAD") return true;
  httpError(res, 405, "method not allowed", { ...headers, Allow: "GET, HEAD" });
  return false;
}

/** http.TimeFormat of a time, to the second. */
const httpTime = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toUTCString();

/**
 * http.ServeContent over bytes: If-None-Match against an ETag and If-Modified-Since against
 * the modification time (304), one Range (206, or 416), HEAD without a body. `headers` are
 * the route's own.
 */
export function serveContent(req: IncomingMessage, res: ServerResponse, headers: Record<string, string>, data: Uint8Array, modifiedAt?: number): void {
  const etag = headers.ETag;
  const lastModified: Record<string, string> = modifiedAt ? { "Last-Modified": httpTime(modifiedAt) } : {};
  const inm = req.headers["if-none-match"];
  const ims = req.headers["if-modified-since"];
  const unchanged = etag && typeof inm === "string" ? inm.split(",").some((t) => t.trim() === etag || t.trim() === "*") : !inm && modifiedAt && typeof ims === "string" && Date.parse(ims) >= Math.floor(modifiedAt / 1000) * 1000;
  if (unchanged) {
    const { "Content-Type": _t, ...rest } = headers;
    res.writeHead(304, { ...rest, ...lastModified });
    res.end();
    return;
  }
  const all = { ...headers, ...lastModified, "Accept-Ranges": "bytes" };
  const ifRange = req.headers["if-range"];
  const rangeOK = typeof ifRange !== "string" || ifRange === etag || (modifiedAt !== undefined && ifRange === httpTime(modifiedAt));
  const header = req.headers.range;
  const r = rangeOK ? byteRange(typeof header === "string" ? header : undefined, data.length) : null;
  if (r === "unsatisfiable") {
    httpError(res, 416, "invalid range: failed to overlap", { ...all, "Content-Range": `bytes */${String(data.length)}` });
    return;
  }
  const body = r ? data.subarray(r.start, r.end + 1) : data;
  res.writeHead(r ? 206 : 200, {
    ...all,
    "Content-Length": String(body.length),
    ...(r ? { "Content-Range": `bytes ${String(r.start)}-${String(r.end)}/${String(data.length)}` } : {}),
  });
  res.end(req.method === "HEAD" ? undefined : body);
}

/** preview.htmlCharset: a page's charset as its <meta> says, UTF-8 without one. */
function htmlCharset(head: Uint8Array): string {
  if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) return "utf-8";
  if ((head[0] === 0xfe && head[1] === 0xff) || (head[0] === 0xff && head[1] === 0xfe)) return "";
  const m = /<meta\s[^>]*?charset\s*=\s*["']?\s*([a-z0-9][a-z0-9._:-]*)/i.exec(Buffer.from(head.subarray(0, 1024)).toString("latin1"));
  if (!m) return "utf-8";
  const cs = (m[1] ?? "").toLowerCase();
  if (cs.startsWith("utf-16") || cs.startsWith("unicode")) return "utf-8";
  return cs === "x-user-defined" ? "windows-1252" : cs;
}

/** preview.contentType: text gets a charset, HTML its own. */
function contentType(mime: string, data: Uint8Array): string {
  if (!mime.startsWith("text/") || mime.includes("charset")) return mime;
  const cs = mime.startsWith("text/html") ? htmlCharset(data.subarray(0, 8000)) : "utf-8";
  return cs ? `${mime}; charset=${cs}` : mime;
}

/** preview.HostGrant: the grant a `<32 hex>.localhost` host names, and its port. */
function hostGrant(host: string): { grant: string; port: string } | undefined {
  const m = /^([^:[\]]+)(?::(\d*))?$/.exec(host);
  if (!m) return undefined;
  const g = /^([0-9a-f]{32})\.localhost$/.exec((m[1] ?? "").toLowerCase());
  return g ? { grant: g[1] ?? "", port: m[2] ?? "" } : undefined;
}

/** allowedHost: a loopback name, on this port or none. */
function allowedHost(host: string, port: number): boolean {
  const m = /^(?:\[([^\]]*)\]|([^:]*))(?::(\d*))?$/.exec(host);
  if (!m) return false;
  const name = (m[1] ?? m[2] ?? "").toLowerCase();
  if (!["127.0.0.1", "localhost", "::1"].includes(name)) return false;
  return m[3] === undefined || m[3] === "" || m[3] === String(port);
}

/** The etag pagelib and the bridge send: the first 8 bytes of the file's sha256. */
const etags = new Map<string, string>();
function etagOf(body: string | Uint8Array): string {
  const key = typeof body === "string" ? body : Buffer.from(body).toString("latin1");
  let tag = etags.get(key);
  if (!tag) {
    tag = `"${createHash("sha256").update(body).digest("hex").slice(0, 16)}"`;
    etags.set(key, tag);
  }
  return tag;
}

/** The /cf/ routes: the bridge and the page library revalidated by ETag, the theme never cached. */
function cfRoute(req: IncomingMessage, res: ServerResponse, url: URL): void {
  const cors = { "Access-Control-Allow-Origin": "*" };
  const theme = url.pathname === "/cf/theme.css" || url.pathname === "/cf/theme.json";
  const lib = url.pathname === "/cf/bridge.js" ? bridgeRoute(url.pathname) : pagelibRoute(url.pathname);
  // theme.FramePrefix ("/cf/") takes every other /cf/ path, and answers 404 with CORS.
  if (!theme && !lib) {
    notFound(res, cors);
    return;
  }
  if (!onlyGet(req, res, cors)) return;
  if (theme) {
    const t = themeRoute(url.pathname, url.searchParams.get("scheme"));
    res.writeHead(200, { ...cors, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Type": t?.type ?? "text/plain" });
    res.end(req.method === "HEAD" ? undefined : (t?.body ?? ""));
    return;
  }
  if (!lib) return;
  const body = typeof lib.body === "string" ? new TextEncoder().encode(lib.body) : Uint8Array.from(lib.body);
  serveContent(req, res, { ...cors, "Content-Type": lib.type, "Cache-Control": "no-cache", ETag: etagOf(lib.body), "X-Content-Type-Options": "nosniff" }, body);
}

/** preview.HandlerMissing: a grant's file, its folder's redirect or index, else 404 (or, on a grant host, the /cf/ routes). */
function previewRoute(files: MockFiles, req: IncomingMessage, res: ServerResponse, url: URL, grant: string, rel: string, own: boolean): void {
  const cors = { "Access-Control-Allow-Origin": "*" };
  if (!onlyGet(req, res, cors)) return;
  // On a grant host the /cf/ routes answer what the grant has no file for (without its CORS: the routes set their own).
  const missing = () => {
    if (!own) notFound(res, cors);
    else if (url.pathname.startsWith("/cf/")) cfRoute(req, res, url);
    else notFound(res);
  };
  const found = files.previewEntry(grant, rel);
  if (!found) {
    missing();
    return;
  }
  let e = found;
  if (found.kind === "dir") {
    // toSlash: a folder's URL without its slash is sent to it, the query kept.
    const raw = url.pathname;
    const last = raw.slice(raw.lastIndexOf("/") + 1);
    if (last !== "") {
      res.writeHead(301, { ...cors, Location: `./${last}/${url.search}`, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
      res.end();
      return;
    }
    const index = files.previewIndex(grant, rel);
    if (index?.kind !== "file") {
      missing();
      return;
    }
    e = index;
  }
  if (e.kind !== "file") {
    missing();
    return;
  }
  const ctype = contentType(e.mime, e.data);
  const headers = { ...cors, "Content-Type": ctype, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Content-Security-Policy": CSP };
  // A thread's page is painted in the theme from its first byte, and a document a frame
  // navigates to gets the frame's script, as the daemon does.
  const html = ctype.startsWith("text/html");
  const themed = url.searchParams.get("cf-page") === "1";
  const dest = req.headers["sec-fetch-dest"];
  const tag = (themed ? mockPaintTag() : "") + (navigated(typeof dest === "string" ? dest : undefined, themed) ? frameTag : "");
  const data = html && tag ? new TextEncoder().encode(insertInHead(new TextDecoder().decode(e.data), tag)) : e.data;
  serveContent(req, res, headers, data, e.modifiedAt);
}

/** The listener's handler: grant hosts first, then a loopback host's /preview/ and /cf/. */
export function pagesHandler(files: MockFiles, port: () => number) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    const host = req.headers.host ?? "";
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const g = hostGrant(host);
    if (g && (g.port === "" || g.port === String(port()))) {
      previewRoute(files, req, res, url, g.grant, url.pathname.replace(/^\//, ""), true);
      return;
    }
    if (!allowedHost(host, port())) {
      httpError(res, 421, "misdirected request");
      return;
    }
    if (url.pathname.startsWith("/preview/")) {
      const rest = url.pathname.slice("/preview/".length);
      const slash = rest.indexOf("/");
      if (slash < 0) {
        notFound(res, { "Access-Control-Allow-Origin": "*" });
        return;
      }
      previewRoute(files, req, res, url, rest.slice(0, slash), rest.slice(slash + 1), false);
      return;
    }
    if (url.pathname.startsWith("/cf/")) {
      cfRoute(req, res, url);
      return;
    }
    notFound(res);
  };
}

/** Starts the pages listener on 127.0.0.1:`want` (0: any free port); `files.pagesPort` is where it listens. */
export function startPagesListener(files: MockFiles, want: number): Promise<Server> {
  const server = createServer(pagesHandler(files, () => files.pagesPort));
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(want, "127.0.0.1", () => {
      const addr = server.address();
      files.pagesPort = typeof addr === "object" && addr ? addr.port : want;
      resolve(server);
    });
  });
}

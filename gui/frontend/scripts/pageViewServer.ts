import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import { pluginAssetRoute } from "../mock/pagelib.ts";

/**
 * The other half of src/components/files/browserPageViews.ts, the window's page views in a plain
 * browser: what gui/pageview_darwin.m serves a page's WKWebView from memory, served by the dev
 * server (`vite` and `vite preview`, never a build) at its own addresses.
 *
 *   PUT    /__cf-pages/<key>                  a document and its package's files, from the shell only
 *   GET    /__cf-pages/<key>/document         the document, which only its frame reads (no CORS)
 *   GET    /__cf-pages/<key>/files/ui/<path>  a file of the package (cf-package://bundle/ui/<path>)
 *   GET    /__cf-pages/sdk/v1/<file>          what the page library gives a plugin's page (cf-sdk://v1/<file>)
 *   DELETE /__cf-pages/<key>                  the document has closed
 *
 * A key is the shell's random 128 bits. The document is the page's own address, so that the
 * frame's requests do not carry the shell's, whose query has the daemon's token.
 */
const PREFIX = "/__cf-pages/";
const KEY = /^[0-9a-f]{32}$/;
/** Documents a window keeps: the page cache's three and the visible ones, with room to spare. */
const KEPT = 64;
/** The daemon's limit on a package's files, and the document. */
const BODY_LIMIT = 96 * 1024 * 1024;
const TEXT = /^(?:text\/|application\/(?:javascript|json)|image\/svg)/;

type Stored = { document: string; files: Record<string, { mime: string; data: string }> };

function end(res: ServerResponse, status: number): void {
  res.writeHead(status).end();
}

export function pageViewServer(): Plugin {
  const stored = new Map<string, Stored>();
  const store = async (key: string, req: IncomingMessage): Promise<number> => {
    const body = await read(req);
    if (body === null) return 413;
    const doc = JSON.parse(body) as Partial<Stored>;
    stored.set(key, { document: String(doc.document), files: doc.files ?? {} });
    for (const old of stored.keys()) {
      if (stored.size <= KEPT) break;
      stored.delete(old);
    }
    return 201;
  };
  /** The status of a request of ours that is not written yet; null once written or on its way, undefined for the dev server's own. */
  const answer = (req: IncomingMessage, res: ServerResponse): number | null | undefined => {
    const url = new URL(req.url ?? "/", "http://dev");
    if (!url.pathname.startsWith(PREFIX)) return undefined;
    const [key = "", part, ...rest] = url.pathname.slice(PREFIX.length).split("/");
    const shell = `http://${req.headers.host ?? ""}`;
    if (key === "sdk" && part === "v1" && req.method === "GET") {
      const file = pluginAssetRoute(rest.join("/"));
      if (!file) return 404;
      res.writeHead(200, { "Content-Type": file.type, "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" });
      res.end(file.body);
      return null;
    }
    if (!KEY.test(key)) return 404;
    if (req.method === "PUT" || req.method === "DELETE") {
      // The shell's own requests: never a page's, whose origin is "null", nor another site's.
      if (req.headers.origin !== shell || part !== undefined) return 403;
      if (req.method === "DELETE") return stored.delete(key) ? 204 : 404;
      if (stored.has(key)) return 409;
      void store(key, req).then((status) => { end(res, status); }, () => { end(res, 400); });
      return null;
    }
    const doc = stored.get(key);
    if (req.method !== "GET" || !doc) return 404;
    if (part === "document" && rest.length === 0) {
      // Opaque however it is opened. The page's own requests name no address, and no response
      // lets a page read this one, which has its relay's secret.
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "sandbox allow-scripts",
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(doc.document);
      return null;
    }
    // As pageview_darwin.m: only the package's ui folder.
    const file = part === "files" && rest[0] === "ui" ? doc.files[rest.join("/")] : undefined;
    if (!file) return 404;
    let body = Buffer.from(file.data, "base64");
    // The window has a scheme for the page library; a browser has this address.
    if (TEXT.test(file.mime)) body = Buffer.from(body.toString("utf8").replaceAll("cf-sdk://v1/", `${shell}${PREFIX}sdk/v1/`));
    res.writeHead(200, { "Content-Type": file.mime, "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    res.end(body);
    return null;
  };
  const serve = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const status = answer(req, res);
    if (status === undefined) next();
    else if (status !== null) end(res, status);
  };
  return {
    name: "cf-page-views",
    configureServer: (server) => { server.middlewares.use(serve); },
    configurePreviewServer: (server) => { server.middlewares.use(serve); },
  };
}

function read(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        resolve(null);
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on("end", () => { resolve(Buffer.concat(chunks).toString("utf8")); });
    req.on("error", reject);
  });
}

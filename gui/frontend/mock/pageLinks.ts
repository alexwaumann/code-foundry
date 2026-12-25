/** The addresses that an open page's read of file.stat has, and their route (internal/preview/pagelinks.go). */
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ConnectError } from "@connectrpc/connect";
import type { MockFiles } from "./files";
import { escapeSegment } from "./fsRules";
import { openFile } from "./pageFiles";
import { httpError, notFound, serveContent } from "./pagesListener";

export const PAGE_FILES = "/page-files/";

/** One view of a page that a window holds open, with the id of each path it asked for. */
interface HeldView { ids: Map<string, string> }

export class PageLinks {
  private views = new Map<string, HeldView>();

  /** base is the API listener's address. */
  constructor(private readonly files: MockFiles, readonly base: string) {}

  /** HoldArtifact: until the returned function is called. Another hold of the view takes its place. */
  hold(key: string): () => void {
    const view: HeldView = { ids: new Map() };
    this.views.set(key, view);
    return () => { if (this.views.get(key) === view) this.views.delete(key); };
  }

  /** The address of the file at args for the page that has this view; none for a view that is not held, or a file that cannot be opened (file_stat.go ForPage). */
  urlOf(key: string, args: Record<string, unknown>): string | undefined {
    const view = this.views.get(key);
    if (!view) return undefined;
    let f: ReturnType<typeof openFile>;
    try { f = openFile(this.files, args); } catch { return undefined; }
    let id = view.ids.get(f.path);
    if (!id) view.ids.set(f.path, id = randomBytes(16).toString("hex"));
    return `${this.base}${PAGE_FILES}${id}/${escapeSegment(f.path.slice(f.path.lastIndexOf("/") + 1))}?revision=${f.etag}`;
  }

  private pathOf(id: string): string | undefined {
    for (const view of this.views.values()) for (const [path, i] of view.ids) if (i === id) return path;
    return undefined;
  }

  /** The route: the file that is at the path now, with CORS headers once the address is known. */
  serve(req: IncomingMessage, res: ServerResponse, pathname: string): void {
    const [id = "", ...rest] = pathname.slice(PAGE_FILES.length).split("/");
    const path = this.pathOf(id);
    if (!path || rest.join("/") !== escapeSegment(path.slice(path.lastIndexOf("/") + 1))) {
      notFound(res);
      return;
    }
    const headers = {
      "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "Accept-Ranges, Content-Length, Content-Range, ETag",
      "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
    };
    if (req.method === "OPTIONS") {
      res.writeHead(204, { ...headers, "Access-Control-Allow-Methods": "GET, HEAD", "Access-Control-Allow-Headers": "Range, If-Range, If-Match, If-None-Match" });
      res.end();
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      httpError(res, 405, "method not allowed", { ...headers, Allow: "GET, HEAD, OPTIONS" });
      return;
    }
    try {
      const f = openFile(this.files, { path });
      serveContent(req, res, {
        ...headers, "Content-Type": f.mime, ETag: `"${f.etag}"`, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox",
      }, f.data, f.modifiedAt);
    } catch (err) {
      if (!(err instanceof ConnectError)) throw err;
      notFound(res, headers);
    }
  }
}

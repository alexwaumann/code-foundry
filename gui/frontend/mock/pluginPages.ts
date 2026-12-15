/**
 * Page plugins in the mock: uiVersion 2 and no program of their own. A surface's view is its
 * document, read from the plugin's folder on the mock disk, with the context it is told
 * (internal/store/plugin frontend.go, file_surface.go); a page keeps its own values and shares
 * some with its surface's other pages (page_preferences.go). The operations a page can ask for are
 * not here: its reads, commands and events are empty.
 */
import { createHash } from "node:crypto";
import { posix } from "node:path";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import type { SurfaceViewSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import { pageRefused } from "./fsRules";

/** The fields of a SurfaceView that a page adds. */
export type PageView = Pick<MessageInitShape<typeof SurfaceViewSchema>, "frontend" | "preferencesId">;

/** pluginsdk.UiContext, the fields a mock page is told. */
export interface PageContext {
  path?: string;
  threadId?: string;
  projectId?: string;
  worktreePath?: string;
  pathInWorktree?: string;
}

export interface FileSurfaceDeps {
  /** The registered checkout that holds a file (pluginFacts.Checkout). */
  checkout: (path: string) => { projectId: string; worktreePath: string } | undefined;
}

const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };

/** Manifest.FrontendOnly: a package of pages, without a program to start. */
export function frontendOnly(m: { exec?: string[]; surfaces?: { entry?: string }[] }): boolean {
  return !m.exec?.length && Boolean(m.surfaces?.[0]?.entry);
}

/** parseTarget and fileSurface of a file surface: its scope id and what its page is told. */
export function fileScope(target: string, threadId: string, deps: FileSurfaceDeps): { scope: string; context: PageContext } {
  const path = target.startsWith("file:") ? target.slice("file:".length) : "";
  if (!path.startsWith("/") || posix.normalize(path) !== path || path === "/" || path.endsWith("/")) {
    throw new ConnectError("invalid argument: expected the absolute path of a file, without . or .. or a slash at its end", Code.InvalidArgument);
  }
  if (pageRefused(path)) throw new ConnectError("failed precondition: pages may not read this file", Code.FailedPrecondition);
  const at = deps.checkout(path);
  const context = { path, ...(threadId && { threadId }), ...(at && { projectId: at.projectId, worktreePath: at.worktreePath, pathInWorktree: posix.relative(at.worktreePath, path) }) };
  const id = createHash("sha256").update(JSON.stringify([threadId, at?.projectId ?? "", at?.worktreePath ?? ""])).digest("hex").slice(0, 12);
  return { scope: `file:${id}:${path}`, context };
}

/** The document of a surface, and the files beside it that it names. */
export function pageView(dir: string, entry: string, context: PageContext, session: string, text: (path: string) => string | null): PageView {
  const html = text(posix.join(dir, entry)) ?? "";
  const files: Record<string, { mime: string; data: Uint8Array }> = { [entry]: { mime: "text/html", data: new TextEncoder().encode(html) } };
  for (const [, name = ""] of html.matchAll(/(?:src|href)="([^":]+)"/g)) {
    const file = posix.join(posix.dirname(entry), name);
    const body = text(posix.join(dir, file));
    if (body !== null) files[file] = { mime: MIME[posix.extname(file)] ?? "text/plain", data: new TextEncoder().encode(body) };
  }
  return { frontend: { entry, files, contextJson: JSON.stringify(context), events: [], actions: [], reads: [], commands: [], packageSession: session } };
}

const MAX_PREFERENCES = 8 << 10;

/** Manager.PagePreferences and SharedPreferences, for as long as the mock runs. */
export class PagePreferences {
  private own = new Map<string, string>();
  private shared = new Map<string, Record<string, unknown>>();

  handle(instance: string, q: { stateJson?: string | undefined; sharedJson?: string | undefined }): { stateJson: string; sharedJson: string } {
    const surface = instance.split("/", 2).join("/");
    const done = { stateJson: "", sharedJson: "" };
    if (q.stateJson !== undefined) {
      if (q.stateJson === "null") this.own.delete(instance);
      else this.own.set(instance, q.stateJson);
      return done;
    }
    const all = this.shared.get(surface) ?? {};
    if (q.sharedJson !== undefined) {
      const next = Object.fromEntries(Object.entries({ ...all, ...(JSON.parse(q.sharedJson) as object) }).filter(([, v]) => v !== null));
      if (Buffer.byteLength(JSON.stringify(next)) > MAX_PREFERENCES) throw new ConnectError("invalid argument: a surface shares at most 8 KiB of JSON preferences", Code.InvalidArgument);
      this.shared.set(surface, next);
      return done;
    }
    return { stateJson: this.own.get(instance) ?? "", sharedJson: Object.keys(all).length ? JSON.stringify(all) : "" };
  }
}

/** Manager.locate's refusal of a target for a surface that takes none. */
export function refuseTarget(scope: string, target: string): void {
  if (target) throw new ConnectError(`invalid argument: a ${scope} surface takes no target`, Code.InvalidArgument);
}

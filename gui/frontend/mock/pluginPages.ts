/**
 * Page plugins in the mock: those with no program of their own. A surface's view is its
 * document, read from the plugin's folder on the mock disk, with the context it is told
 * (internal/store/plugin frontend.go, target.go, file_surface.go, worktree_surface.go, project_target.go); a page keeps its own values and shares
 * some with its surface's other pages (page_preferences.go). Of the operations a page can ask for
 * it has the reads (pageResources.ts) and the actions (artifactActions.ts).
 */
import { createHash } from "node:crypto";
import { posix } from "node:path";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { FileNeverShownSchema, FileNotShownSchema, type SurfaceViewSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import { pageOperations } from "../src/api/pageOperations";
import { fileMatcher } from "../src/api/fileGlobs";
import { viewRoles } from "../src/api/viewRoles";
import { fileGlobsPattern } from "./fileGlobs";
import type { FileGrants } from "./fileGrants";
import { HOME } from "./filesystem";
import { pageRefused } from "./fsRules";
import { normalizeSlug } from "./ghRules";

/** The fields of a SurfaceView that a page without a backend has. */
export type PageView = Pick<MessageInitShape<typeof SurfaceViewSchema>, "frontend" | "preferencesId">;

/** pluginsdk.UiContext, the fields a mock page is told. */
export interface PageContext {
  path?: string;
  threadId?: string;
  projectId?: string;
  worktreePath?: string;
  workspaceId?: string;
  pathInWorktree?: string;
  repo?: string;
  number?: number;
  item?: string;
  /** A gallery target's (gallery_target.go pageGallery), after the rest. */
  title?: string;
  images?: { path: string; caption: string }[];
}

// pack.assetTypes: what a package's ui/ may hold, by extension.
const ASSET_TYPES: Record<string, string> = {
  ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".svg": "image/svg+xml", ".avif": "image/avif", ".woff": "font/woff", ".woff2": "font/woff2",
};

/** A package of pages, without a program to start. */
export function frontendOnly(m: { exec?: string[]; surfaces?: { entry?: string }[] }): boolean {
  return !m.exec?.length && Boolean(m.surfaces?.[0]?.entry);
}

const invalid = (text: string) => new ConnectError(`invalid argument: ${text}`, Code.InvalidArgument);

/** cleanPath: absolute and clean, as the host spells the paths in its targets. */
const isCleanPath = (path: string) => path.startsWith("/") && posix.normalize(path) === path && path !== "/" && !path.endsWith("/");

/** scopeID: an instance's scope id for a path, with the rest of what its context has. */
const scopeId = (scope: string, path: string, ...more: string[]) => `${scope}:${createHash("sha256").update(JSON.stringify(more)).digest("hex").slice(0, 12)}:${path}`;

export interface TargetDeps {
  /** The registered checkout that holds a path (pluginFacts.Checkout). */
  checkout: (path: string) => { projectId: string; worktreePath: string } | undefined;
  /** Whether the host knows a project or a workspace (pluginFacts.Project, .Workspace). */
  projectExists?: (id: string) => boolean;
  workspaceExists?: (id: string) => boolean;
  /** The files that the user showed to a File tab's view (plugin.FileGrants, mock/fileGrants.ts). */
  fileGrants?: () => Pick<FileGrants, "showablePlace" | "grant">;
  /** The window's layout tab called id (plugin.Options.TabOf): a Gallery tab's images. */
  tabOf?: (id: string) => { kind: string; thread?: string | undefined; params?: Readonly<Record<string, string>> | undefined } | undefined;
}

/** The layout tab that a surface is opened for, and its kind ("plugin.<name>.<surface>"): a File tab's view, for the file that the user showed there. */
export interface TabView { tab: string; kind: string }

/** plugin.ErrNotShown: the window draws Show in its place (the FileNotShown detail). */
const notShown = () => new ConnectError("failed precondition: this file is shown to a plugin's view only when the user asks for it in its tab", Code.FailedPrecondition, undefined, [{ desc: FileNotShownSchema, value: {} }]);
/** plugin.ErrNeverShown: the window says that it does not show the file (the FileNeverShown detail). */
const neverShown = () => new ConnectError("failed precondition: pages may not read this file", Code.FailedPrecondition, undefined, [{ desc: FileNeverShownSchema, value: {} }]);
interface Placed { scope: string; context: PageContext }

/** itemID (target.go): an item's id, and a project's or a workspace's as the stores spell them. */
const ITEM_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** targetScopes (target.go): the scopes that take a target, by name. */
const targetScopes: Readonly<Record<string, (value: string, threadId: string, deps: TargetDeps, at?: TabView) => Placed>> = {
  item(item) {
    if (!ITEM_ID.test(item)) throw invalid("expected an item id of 1 to 128 letters, digits, dots, underscores or hyphens starting with a letter or digit");
    return { scope: `item:${item}`, context: { item } };
  },
  pr(value, threadId) {
    const [, slug = "", number = ""] = /^([^#]*)#([1-9]\d*)$/.exec(value) ?? [];
    let repo = "";
    try { repo = normalizeSlug(slug); } catch { /* refused below */ }
    if (!repo || Number(number) > 2 ** 31 - 1) throw invalid("expected owner/name and a positive pull request number");
    const name = `${repo}#${number}`;
    return { scope: threadId ? scopeId("pr", name, threadId) : `pr:${name}`, context: { repo, number: Number(number), ...(threadId && { threadId }) } };
  },
  file(path, threadId, deps, shownIn) {
    if (!isCleanPath(path)) throw invalid("expected the absolute path of a file, without . or .. or a slash at its end");
    // openFile (file_grants.go): one that pages may not read opens in the tab where the user showed it.
    if (pageRefused(path)) {
      const grants = deps.fileGrants?.();
      if (!grants?.showablePlace(path)) throw neverShown();
      if (!shownIn?.tab || !grants.grant(shownIn.tab, shownIn.kind, path)) throw notShown();
    }
    const at = deps.checkout(path);
    const context = { path, home: HOME, ...(threadId && { threadId }), ...(at && { projectId: at.projectId, worktreePath: at.worktreePath, pathInWorktree: posix.relative(at.worktreePath, path) }) };
    return { scope: scopeId("file", path, threadId, at?.projectId ?? "", at?.worktreePath ?? ""), context };
  },
  // "<path>", or "<frame>:<path>" for a tab that a thread framed, of which the page is not told.
  worktree(value, threadId, deps) {
    const cut = value.startsWith("/") ? -1 : value.indexOf(":");
    const path = value.slice(cut + 1);
    const frame = cut < 0 ? undefined : value.slice(0, cut);
    // oxlint-disable-next-line no-control-regex
    if (!isCleanPath(path) || (frame !== undefined && !/^[^/:\x00-\x1f\x7f]{1,2048}$/.test(frame))) throw invalid("expected the absolute path of a checkout");
    const at = deps.checkout(path);
    if (at?.worktreePath !== path) throw new ConnectError(`failed precondition: no project has a checkout at ${path}`, Code.FailedPrecondition);
    return { scope: scopeId("worktree", path, threadId, at.projectId, frame ?? ""), context: { projectId: at.projectId, worktreePath: path, ...(threadId && { threadId }) } };
  },
  // project_target.go: the id is all of the context, and the target the scope id.
  project(id, _threadId, deps) {
    if (!ITEM_ID.test(id)) throw invalid("expected a project id, as project.list gives it");
    if (deps.projectExists && !deps.projectExists(id)) throw new ConnectError(`not found: no project ${id}`, Code.NotFound);
    return { scope: `project:${id}`, context: { projectId: id } };
  },
  workspace(id, _threadId, deps) {
    if (!ITEM_ID.test(id) || !id.startsWith("w-")) throw invalid("expected a workspace id, as workspace.list gives it");
    if (deps.workspaceExists && !deps.workspaceExists(id)) throw new ConnectError(`not found: no workspace ${id}`, Code.NotFound);
    return { scope: `workspace:${id}`, context: { workspaceId: id } };
  },
};

/** targetKinds (target.go): the scopes of the targets a surface takes, its own and those of the view it draws. */
export function targetKinds({ scope, provides }: { scope: string; provides?: string }): readonly string[] {
  const role = provides ? (viewRoles as Record<string, { scopes: readonly string[] } | undefined>)[provides] : undefined;
  return role?.scopes.includes(scope) ? role.scopes : [scope];
}

/** Manager.gallery (gallery_target.go): a Gallery tab's images, for the tab that the window opens
 * the surface in and for no other. */
function placeGallery(tab: string, deps: TargetDeps, at: TabView | undefined, surface: SurfaceOfTarget): Placed {
  if (!surface.gallery) throw invalid(`${surface.id} draws no Gallery tabs: its manifest says gallery: true for that`);
  if (!at?.tab || at.tab !== tab) throw new ConnectError("failed precondition: a gallery target is drawn only in its own tab, which the window opens it in: open the Gallery tab and the view draws it there", Code.FailedPrecondition);
  const t = deps.tabOf?.(tab);
  if (!t) throw new ConnectError(`not found: no tab ${tab}: open the gallery again with file.open --images`, Code.NotFound);
  if (t.kind !== "gallery") throw invalid(`tab ${tab} is no Gallery tab: a file surface draws a File tab with file:<path>`);
  const params = t.params ?? {};
  let list: unknown;
  try {
    list = JSON.parse(params.images ?? "");
  } catch {
    list = null;
  }
  if (!Array.isArray(list)) throw new ConnectError(`failed precondition: tab ${tab} has no images that the daemon can read: open the gallery again with file.open --images`, Code.FailedPrecondition);
  const base = params.base?.startsWith("/") ? params.base : "";
  const images: { path: string; caption: string }[] = [];
  for (const v of list as { path?: unknown; caption?: unknown }[]) {
    const given = typeof v.path === "string" ? v.path : "";
    // galleryPath (gallery_target.go): what the window makes of the path too.
    const path = given.startsWith("/") ? posix.normalize(given) : !base || !given || given === "~" || given.startsWith("~/") ? "" : posix.join(base, given);
    if (!path) continue;
    if (surface.globs?.length && !fileMatcher(fileGlobsPattern(surface.globs))(path)) {
      throw invalid(`${surface.id} is for ${surface.globs.join(", ")}: ${posix.basename(path)} is not one of them`);
    }
    images.push({ path, caption: typeof v.caption === "string" ? v.caption : "" });
  }
  const thread = t.thread ?? "";
  const context: PageContext = { ...(thread && { threadId: thread }), ...(params.project && { projectId: params.project }), ...(base && { worktreePath: base }), title: params.title ?? "", images };
  return { scope: scopeId("gallery", tab, thread, params.title ?? "", params.images ?? "", params.project ?? "", base), context };
}

/** What placeTarget needs of the surface: its id, its manifest's files of a file view that is for
 * some files only, and whether it draws the Gallery tabs. */
export interface SurfaceOfTarget { id: string; provides?: string | undefined; globs?: readonly string[] | undefined; gallery?: boolean | undefined }

/** Manager.target: the scope id of a surface with a target, and what its page is told. `kinds`: the
 * scopes of the targets it takes (targetKinds), its own and those of the view it draws. */
export function placeTarget(scope: string, kinds: readonly string[], target: string, threadId: string, deps: TargetDeps, at?: TabView, surface?: SurfaceOfTarget): Placed {
  if (target.startsWith("gallery:") && surface?.provides === "file") return placeGallery(target.slice("gallery:".length), deps, at, surface);
  const files = surface?.globs?.length ? { id: surface.id, globs: surface.globs } : undefined;
  const cut = target.indexOf(":");
  if (cut < 0 || !kinds.includes(target.slice(0, cut))) throw invalid(`target does not match ${scope} surface`);
  const place = targetScopes[target.slice(0, cut)];
  if (!place) throw invalid(`a ${scope} surface takes no target`);
  const value = target.slice(cut + 1);
  if (target.startsWith("file:") && files && isCleanPath(value) && !fileMatcher(fileGlobsPattern(files.globs))(value)) {
    throw invalid(`${files.id} is for ${files.globs.join(", ")}: ${posix.basename(value)} is not one of them`);
  }
  return place(value, threadId, deps, at);
}

/** What a page may read or do here (page_open.go offers): what needs a thread only if it has one, and what is about the file of a File tab only in one. */
export function operationsOf(threadId: string | undefined, path?: string): { reads: string[]; commands: string[] } {
  const here = (needs: string) => !needs || (needs === "thread" && !!threadId) || (needs === "file" && !!path);
  const named = (read: boolean) => [...pageOperations].flatMap(([name, op]) => ((op.kind === "read") === read && here(op.needs) ? [name] : []));
  return { reads: named(true), commands: named(false) };
}

/**
 * A surface's view: the package's ui/ folder, as pack.ReadFrontend reads it (every file, .DS_Store
 * left out), and the context. `files`: what is under the plugin's folder, by path in it. A file of
 * a type the daemon does not serve makes it refuse the package; the mock leaves the file out.
 */
export function pageView(entry: string, context: PageContext, session: string, files: Record<string, Uint8Array>): PageView {
  const ui: Record<string, { mime: string; data: Uint8Array }> = {};
  for (const [path, data] of Object.entries(files)) {
    const mime = ASSET_TYPES[posix.extname(path)];
    if (path.startsWith("ui/") && posix.basename(path) !== ".DS_Store" && mime) ui[path] = { mime, data };
  }
  return { frontend: { entry, files: ui, contextJson: JSON.stringify(context), ...operationsOf(context.threadId, context.path), packageSession: session } };
}

const MAX_PREFERENCES = 8 << 10;

/** Manager.PagePreferences and SharedPreferences, for as long as the mock runs. */
export class PagePreferences {
  private own = new Map<string, string>();
  private shared = new Map<string, Record<string, unknown>>();

  handle(instance: string, q: { stateJson?: string | undefined; sharedJson?: string | undefined }): { stateJson: string; sharedJson: string } {
    const surface = instance.split("/", 2).join("/");
    const done = { stateJson: "", sharedJson: "" };
    // savedKey (target.go): a pull request has one set of values for all threads.
    instance = instance.replace(/\/pr:[0-9a-f]{12}:/, "/pr:");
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

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { resolveSlots, type ThemeFile } from "../src/themes/slots";
import { pagelibRoute } from "../mock/pagelib";

/**
 * A plugin page's document outside the app's window: the SDK the host puts in (pageClient.js),
 * the page library from internal/pagelib/dist, and a host with nothing behind it that keeps the
 * draft and hands out the theme. For what only a browser shows of a page (layout, scrolling,
 * drawing); what a host does is tested on the host. `showFile` gives a page of the role "file" a
 * target, and `writeFile` puts one on the disk that its "file." reads and watches see. `serve` is
 * for any other page of the app's tabs: its model and location, and what its reads and watches say.
 */
const repo = (rel: string) => fileURLToPath(new URL(`../../../${rel}`, import.meta.url));
const themes = JSON.parse(readFileSync(repo("gui/frontend/src/themes/catalog.json"), "utf8")) as ThemeFile[];
// As the daemon types a package's files (pack.assetTypes): WebKit runs a module only of a JavaScript type.
const TYPES: Record<string, string> = { ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".html": "text/html" };
const MODULES: Record<string, string> = { react: "react", "react-dom": "react-dom", "react-dom/client": "react-dom-client", "react/jsx-runtime": "jsx-runtime", "@cf/ui": "ui", "@cf/icons": "icons", "@cf/view": "view" };

/** What a page of the role "file" is given: the file, and the lines it is opened at. */
/** `worktreePath`: the checkout the app says the file is in. */
export interface FileTarget { path: string; line?: number; endLine?: number; worktreePath?: string }

/** What `serve` gives a page. */
export interface Served {
  model: object;
  location: object;
  /** The data of a read or a watch by its name, or by its name with the path and the etag it is asked for: "diff.file a.ts 2". A name that is not here is refused. For an action: why it is refused, as text. "dialogs.open": what the user wrote in the dialog, which is otherwise declined. */
  answers: Record<string, unknown>;
}

/** A video or audio file: what the page is told it is, and the address it plays from. */
export interface Media { media: "video" | "audio"; url: string; size: number }

/** A command the page invoked, and "ask" when it asked for the command's dialog in the app. */
type Invoked = [command: string, args: unknown] | [command: string, args: unknown, ask: "ask"];

interface HostWindow {
  pluginHost: { serve?: ((next: Partial<Served>) => void) | undefined; show?: ((target: FileTarget) => void) | undefined; write?: ((path: string, text: string | null, media?: Media) => void) | undefined; draft: unknown; state: unknown; copied: string | null; offScreen: boolean; held: string[]; release: (() => void) | undefined; statsHeld: (() => void)[] | null; unsaved: Record<string, string>; invoked: Invoked[]; sent: { type: string; instance?: string; state?: unknown }[]; target?: ((instance: string) => void) | undefined; find?: ((query: string) => void) | undefined; theme?: ((theme: { scheme: string; slots: Record<string, string> }) => void) | undefined };
}

// Runs in the page before the SDK, which hands its port to the window it is in.
function host(theme: { scheme: string; slots: Record<string, string> }) {
  const kept = (key: string) => JSON.parse(sessionStorage.getItem(key) ?? "null") as unknown;
  const self = { serve: undefined as ((next: Partial<Served>) => void) | undefined, show: undefined as ((target: FileTarget) => void) | undefined, write: undefined as ((path: string, text: string | null, media?: Media) => void) | undefined, draft: kept("draft"), state: kept("state"), invoked: [] as Invoked[], sent: [] as { type: string; instance?: string; state?: unknown }[], theme: undefined as ((next: typeof theme) => void) | undefined, target: undefined as ((instance: string) => void) | undefined, find: undefined as ((query: string) => void) | undefined, copied: null as string | null, offScreen: false, held: [] as string[], release: undefined as (() => void) | undefined, statsHeld: null as (() => void)[] | null, unsaved: {} as Record<string, string> };
  (window as unknown as HostWindow).pluginHost = self;
  // What a page copies stays here: a test must leave the clipboard of the machine alone.
  Object.defineProperty(navigator, "clipboard", { value: { writeText: (text: string) => { self.copied = text; return Promise.resolve(); } } });
  addEventListener("message", (e) => {
    const port = e.ports[0];
    if (e.data !== "cf:view:connect" || !port) return;
    let instance = "page";
    let seq = 0;
    let file: { model: object; location: object | null } | null = null;
    let served: Served | null = null;
    const snapshot = ({ scheme, slots }: typeof theme) => {
      port.postMessage({ type: "cf:view:snapshot", instance, inHostTab: !!file, version: 1, model: {}, state: self.state, draft: self.draft, reads: file ? ["file.stat", "file.read", "file.viewable", "file.unsaved"] : Object.keys(served?.answers ?? {}).map((key) => key.split(" ")[0]), commands: file || served ? ["file.open", "file.open-in", "url.open", "composer.stage", "pr.review", "notification.post"] : [], actions: [], requests: [], events: [], scheme, theme: slots, ...file, ...(served && { inHostTab: true, model: served.model, location: served.location }) });
    };
    const answer = (command: string, args: { path?: string; etag?: string; commit?: string }) => {
      const given = served?.answers ?? {};
      // One commit (git.log's commit) has an answer of its own, or none: not the list's.
      const data = args.commit ? given[`${command} ${args.commit}`] : (given[`${command} ${args.path ?? ""} ${args.etag ?? ""}`] ?? given[command]);
      return data === undefined ? { ok: false, error: `No answer to ${command}`, code: "not-found" } : { ...ok, data };
    };
    const disk = new Map<string, { text: string; revision: string; media?: Media }>();
    const watches = new Map<number, string>();
    const marks = new Map<string, string>();
    const ok = { ok: true, message: "" };
    const full = ({ path, base }: { path: string; base?: string }) => (base && !path.startsWith("/") ? `${base}/${path}` : path);
    const stat = (path: string) => {
      const at = disk.get(path);
      const media = at?.media?.media ?? (/\.(?:svg|png)$/.test(path) ? "image" : undefined);
      return { ...ok, data: { path, exists: !!at, dir: false, size: at ? at.media?.size ?? new Blob([at.text]).size : 0, outsideHome: false, editable: !!at && !media, ...(at && { etag: at.revision, modifiedAt: new Date().toISOString(), media }) } };
    };
    const read = (command: string, args: { path: string; base?: string; offset?: number; length?: number; tail?: boolean; after?: string; paths?: string[] }) => {
      // Every path asked, with the answers, as the page's batches went.
      if (command === "file.viewable") return { ...ok, data: { items: (args.paths ?? []).map((path) => ({ path, viewable: disk.has(path), missing: !disk.has(path) })) } };
      const at = disk.get(full(args));
      // What `holdText` says Code Foundry holds of the file, typed over the version on the disk.
      if (command === "file.unsaved") {
        const text = self.unsaved[full(args)];
        return text === undefined ? { ok: false, error: "No unsaved text is held.", code: "not-found" } : { ...ok, data: { path: full(args), text, etag: "held", ...(at && { base: at.revision }) } };
      }
      if (!at) return { ok: false, error: "Nothing is there.", code: "not-found" };
      const bytes = new TextEncoder().encode(at.text);
      // A page's read of file.stat has the address of the file.
      if (command === "file.stat") return { ...ok, data: { ...stat(full(args)).data, url: at.media?.url ?? `data:image/svg+xml,${encodeURIComponent(at.text)}#${at.revision}`, mime: "image/svg+xml" } };
      // A mark is a short token, as the daemon's is, for all of the text up to it.
      const before = args.after === undefined ? undefined : marks.get(args.after);
      if (args.after && (before === undefined || !at.text.startsWith(before))) return { ok: false, error: "It was written anew.", code: "changed" };
      const offset = args.tail ? Math.max(0, bytes.length - (args.length ?? 0)) : before !== undefined ? new TextEncoder().encode(before).length : args.offset ?? 0;
      const end = Math.min(bytes.length, offset + (args.length ?? 2 ** 20));
      const mark = `m${String(marks.size)}`;
      marks.set(mark, new TextDecoder().decode(bytes.slice(0, end)));
      return { ...ok, data: { etag: at.revision, size: bytes.length, offset, mark, binary: false, text: new TextDecoder().decode(bytes.slice(offset, end)), ...(end < bytes.length && { next: end }) } };
    };
    self.write = (path, text, media) => {
      if (text === null) disk.delete(path);
      else disk.set(path, { text, revision: String(++seq), ...(media && { media }) });
      for (const [id, watched] of watches) if (watched === path) port.postMessage({ type: "cf:view:resource", id, result: stat(path) });
    };
    // Each file keeps its draft, as the app keeps one for each target. The old target's calls end first.
    const drafts = new Map<string, unknown>();
    self.show = ({ path, line, endLine, worktreePath }) => {
      drafts.set(instance, self.draft);
      instance = `viewer/file/file:${path}`;
      Object.assign(self, { draft: drafts.get(instance) ?? null });
      file = { model: { path, threadId: "s-1", ...(worktreePath && { worktreePath }) }, location: line ? { line, ...(endLine && { endLine }), seq: ++seq } : null };
      snapshot(theme);
    };
    self.serve = (next) => {
      served = { model: {}, location: {}, answers: {}, ...served, ...next };
      snapshot(theme);
      for (const [id, watched] of watches) if (next.answers && watched in next.answers) port.postMessage({ type: "cf:view:resource", id, result: answer(watched, {}) });
    };
    self.theme = snapshot;
    // What the app's find bar sends (usePageFind.tsx).
    let finds = 0;
    self.find = (query) => { port.postMessage({ type: "cf:view:find", id: ++finds, query }); };
    self.target = (other) => {
      instance = other;
      Object.assign(self, { draft: null, state: null });
      snapshot(theme);
    };
    port.onmessage = ({ data }: MessageEvent<{ type: string; instance?: string; state?: unknown; change?: Record<string, unknown>; id?: number; command?: string; ask?: boolean; args?: { path: string; base?: string; paths?: string[] }; watches?: { id: number; command: string; args?: { path: string; base?: string; paths?: string[] } }[] }>) => {
      self.sent.push(data);
      const { id = 0, command = "", args } = data;
      if (data.type === "cf:view:read" && args) setTimeout(() => { port.postMessage({ type: "cf:view:response", id, result: served ? answer(command, args) : read(command, args) }); }, 5);
      if (data.type === "cf:view:invoke") {
        self.invoked.push(data.ask ? [command, args, "ask"] : [command, args]);
        const refused = served?.answers[command];
        const answer = () => { port.postMessage({ type: "cf:view:response", id, result: typeof refused === "string" ? { ok: false, error: refused, code: "not-found" } : { ...ok, data: command === "composer.stage" ? { shown: !self.offScreen, threadId: "s-1" } : null } }); };
        // A command that `holdInvokes` named answers once the test lets it.
        if (self.held.includes(command)) self.release = answer;
        else answer();
      }
      if (data.type === "cf:view:dialog") {
        const wrote = served?.answers["dialogs.open"];
        port.postMessage({ type: "cf:view:response", id, result: wrote ? { ...ok, data: wrote } : { ok: false, error: "The user closed the dialog", code: "declined" } });
      }
      if (data.type === "cf:view:unwatchResource") watches.delete(id);
      if (data.type === "cf:view:location" && data.change && served) {
        // As the app's tab keeps it: null takes a member away, a path without an oldPath drops the old one, and a side leaves the commit.
        const now: Record<string, unknown> = { ...served.location, ...("path" in data.change && { oldPath: null }), ...(("base" in data.change || "head" in data.change) && { commit: null }), ...data.change };
        served.location = Object.fromEntries(Object.entries(now).filter(([, value]) => value !== null));
        snapshot(theme);
      }
      for (const watch of data.type === "cf:view:watchResources" ? data.watches ?? [] : []) {
        if (!watch.args) continue;
        if (served) {
          watches.set(watch.id, watch.command);
          port.postMessage({ type: "cf:view:resource", id: watch.id, result: answer(watch.command, watch.args) });
        } else {
          watches.set(watch.id, full(watch.args));
          // While `holdStats` holds them, a watch's first answer waits, and is then of the disk as it is.
          const path = full(watch.args);
          const tell = () => { port.postMessage({ type: "cf:view:resource", id: watch.id, result: stat(path) }); };
          if (self.statsHeld) self.statsHeld.push(tell);
          else tell();
        }
      }
      if (data.type === "cf:view:ready") snapshot(theme);
      if ((data.type !== "cf:view:draft" && data.type !== "cf:view:remember") || data.instance !== instance) return;
      const key = data.type === "cf:view:draft" ? "draft" : "state";
      self[key] = data.state;
      sessionStorage.setItem(key, JSON.stringify(data.state));
      port.postMessage({ type: "cf:view:response", id, result: { ok: true, data: null } });
    };
  });
}

function theme(id: string) {
  const found = themes.find((t) => t.id === id);
  if (!found) throw new Error(`no theme ${id}`);
  return { scheme: found.scheme, slots: resolveSlots(found) };
}

/** Opens a frontend-only plugin's page from its folder in the repository. Its draft survives `page.reload()`. */
export async function openPluginPage(page: Page, entry: string, themeId: string): Promise<void> {
  const dir = path.dirname(repo(entry));
  const imports = Object.fromEntries(Object.entries(MODULES).map(([name, file]) => [name, `/cf/v1/${file}.js`]));
  const head = `<script type="importmap">${JSON.stringify({ imports })}</script><script>(${host.toString()})(${JSON.stringify(theme(themeId))})</script><script>${["internal/bridge/calls.js", "internal/preview/find.js", "gui/frontend/src/components/plugin/pageClient.js"].map((file) => readFileSync(repo(file), "utf8")).join("")}</script>`;
  await page.route("**/cf/**", (route) => {
    const { pathname } = new URL(route.request().url());
    const file = pagelibRoute(pathname);
    // The app puts the theme's base in front of the stylesheet (internal/pagelib/plugin.go).
    if (file && pathname === "/cf/v1/ui.css") return route.fulfill({ contentType: file.type, body: readFileSync(repo("internal/theme/frame.css"), "utf8") + file.body.toString() });
    return file ? route.fulfill({ contentType: file.type, body: file.body }) : route.fulfill({ status: 404 });
  });
  await page.route("**/plugin-page/**", (route) => {
    const file = new URL(route.request().url()).pathname.split("/plugin-page/")[1] ?? "";
    const body = readFileSync(path.join(dir, file));
    const html = `<!doctype html>${head}${body.toString().replace("<!doctype html>", "").replaceAll("cf-sdk://v1/", "/cf/v1/")}`;
    return route.fulfill({ contentType: TYPES[path.extname(file)] ?? "text/plain", body: file.endsWith(".html") ? html : body });
  });
  await page.goto(`/plugin-page/${path.basename(entry)}`);
}

/** Finds `query` in the page as ⌘F does, the bar opened and then the text typed: its matches are the highlight "cf-page-find" (internal/preview/find.js). */
export async function findInPage(page: Page, query: string): Promise<void> {
  await page.evaluate((query) => {
    const { find } = (window as unknown as HostWindow).pluginHost;
    find?.("");
    find?.(query);
  }, query);
}

/** The page is given another target, with nothing kept for it. */
export async function setPluginTarget(page: Page, instance: string): Promise<void> {
  await page.evaluate((next) => { (window as unknown as HostWindow).pluginHost.target?.(next); }, instance);
}

/** Puts a file on the page's disk, or takes it away for null. A page that watches it hears. */
export async function writeFile(page: Page, path: string, text: string | null): Promise<void> {
  await page.evaluate(([path, text]) => { (window as unknown as HostWindow).pluginHost.write?.(path, text); }, [path, text] as const);
}

/** Puts a video or audio file on the page's disk, which plays from `url`. */
export async function writeMedia(page: Page, path: string, media: Media): Promise<void> {
  await page.evaluate(([path, media]) => { (window as unknown as HostWindow).pluginHost.write?.(path, "", media); }, [path, media] as const);
}

/** The page is given a file, in place of the one it has. */
export async function showFile(page: Page, target: FileTarget): Promise<void> {
  await page.evaluate((next) => { (window as unknown as HostWindow).pluginHost.show?.(next); }, target);
}

/** Gives the page a target, a location or answers. Those already there stay, but for `answers`, which are all of them, and a page that watches one hears. */
export async function serve(page: Page, next: Partial<Served>): Promise<void> {
  await page.evaluate((next) => { (window as unknown as HostWindow).pluginHost.serve?.(next); }, next);
}

/** composer.stage answers that no window shows the thread: the app keeps what was staged for it. */
export async function threadOffScreen(page: Page): Promise<void> {
  await page.evaluate(() => { (window as unknown as HostWindow).pluginHost.offScreen = true; });
}

/** The page's calls of `command` get no answer until `releaseInvoke`: what the page shows while one runs. */
export async function holdInvokes(page: Page, command: string): Promise<void> {
  await page.evaluate((name) => { (window as unknown as HostWindow).pluginHost.held.push(name); }, command);
}

/** Code Foundry holds `text` typed in the file at `path`, over the version on the disk: file.unsaved answers with it. */
export async function holdText(page: Page, path: string, text: string): Promise<void> {
  await page.evaluate(([path, text]) => { (window as unknown as HostWindow).pluginHost.unsaved[path] = text; }, [path, text] as const);
}

/** The first answer of each watch of a file waits until `releaseStats`: what the page does before it knows what the file is. */
export async function holdStats(page: Page): Promise<void> {
  await page.evaluate(() => { (window as unknown as HostWindow).pluginHost.statsHeld = []; });
}

/** Gives the watches that `holdStats` held their answers, of the disk as it is now, and answers the next ones at once. */
export async function releaseStats(page: Page): Promise<void> {
  await page.evaluate(() => {
    const host = (window as unknown as HostWindow).pluginHost;
    const held = host.statsHeld ?? [];
    host.statsHeld = null;
    for (const tell of held) tell();
  });
}

/** Answers the call that `holdInvokes` held. */
export async function releaseInvoke(page: Page): Promise<void> {
  await page.evaluate(() => { (window as unknown as HostWindow).pluginHost.release?.(); });
}

/** What the page asked the app to do, in order. All of it succeeds, but for what `serve` refuses, and none of it happens. */
export function invoked(page: Page): Promise<Invoked[]> {
  return page.evaluate(() => (window as unknown as HostWindow).pluginHost.invoked);
}

/**
 * The app's theme changes while the page is up. It reaches the page as a message, so this waits
 * until the page's root has it: what a test then reads of the page's colours is the new theme's.
 */
export async function setPluginTheme(page: Page, id: string): Promise<void> {
  const next = theme(id);
  await page.evaluate((next) => { (window as unknown as HostWindow).pluginHost.theme?.(next); }, next);
  await page.waitForFunction(({ scheme, slots }) => {
    const { style } = document.documentElement;
    return style.colorScheme === scheme && Object.entries(slots).every(([slot, value]) => style.getPropertyValue(slot) === value.trim());
  }, next);
}

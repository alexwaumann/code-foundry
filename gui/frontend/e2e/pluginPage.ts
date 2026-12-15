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
 * drawing); what a host does is tested on the host.
 */
const repo = (rel: string) => fileURLToPath(new URL(`../../../${rel}`, import.meta.url));
const themes = JSON.parse(readFileSync(repo("gui/frontend/src/themes/catalog.json"), "utf8")) as ThemeFile[];
const TYPES: Record<string, string> = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".html": "text/html" };
const MODULES: Record<string, string> = { react: "react", "react-dom": "react-dom", "react-dom/client": "react-dom-client", "react/jsx-runtime": "jsx-runtime", "@cf/ui": "ui", "@cf/icons": "icons", "@cf/view": "view" };

interface HostWindow {
  pluginHost: { draft: unknown; state: unknown; copied: string | null; sent: { type: string; instance?: string; state?: unknown }[]; target?: ((instance: string) => void) | undefined; theme?: ((theme: { scheme: string; slots: Record<string, string> }) => void) | undefined };
}

// Runs in the page before the SDK, which hands its port to the window it is in.
function host(theme: { scheme: string; slots: Record<string, string> }) {
  const kept = (key: string) => JSON.parse(sessionStorage.getItem(key) ?? "null") as unknown;
  const self = { draft: kept("draft"), state: kept("state"), sent: [] as { type: string; instance?: string; state?: unknown }[], theme: undefined as ((next: typeof theme) => void) | undefined, target: undefined as ((instance: string) => void) | undefined, copied: null as string | null };
  (window as unknown as HostWindow).pluginHost = self;
  // What a page copies stays here: a test must leave the clipboard of the machine alone.
  Object.defineProperty(navigator, "clipboard", { value: { writeText: (text: string) => { self.copied = text; return Promise.resolve(); } } });
  addEventListener("message", (e) => {
    const port = e.ports[0];
    if (e.data !== "cf:view:connect" || !port) return;
    let instance = "page";
    const snapshot = ({ scheme, slots }: typeof theme) => {
      port.postMessage({ type: "cf:view:snapshot", instance, inHostTab: false, version: 1, model: {}, state: self.state, draft: self.draft, reads: [], commands: [], actions: [], requests: [], events: [], scheme, theme: slots });
    };
    self.theme = snapshot;
    self.target = (other) => {
      instance = other;
      Object.assign(self, { draft: null, state: null });
      snapshot(theme);
    };
    port.onmessage = ({ data }: MessageEvent<{ type: string; instance?: string; state?: unknown }>) => {
      self.sent.push(data);
      if (data.type === "cf:view:ready") snapshot(theme);
      if ((data.type !== "cf:view:draft" && data.type !== "cf:view:remember") || data.instance !== instance) return;
      const key = data.type === "cf:view:draft" ? "draft" : "state";
      self[key] = data.state;
      sessionStorage.setItem(key, JSON.stringify(data.state));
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
  const imports = Object.fromEntries(Object.entries(MODULES).map(([name, file]) => [name, `/cf/${file}.js`]));
  const head = `<script type="importmap">${JSON.stringify({ imports })}</script><script>(${host.toString()})(${JSON.stringify(theme(themeId))})</script><script>${readFileSync(repo("gui/frontend/src/components/plugin/pageClient.js"), "utf8")}</script>`;
  await page.route("**/cf/**", (route) => {
    const { pathname } = new URL(route.request().url());
    const file = pagelibRoute(pathname);
    // The app puts the theme's base in front of the stylesheet (internal/pagelib/plugin.go).
    if (file && pathname === "/cf/ui.css") return route.fulfill({ contentType: file.type, body: readFileSync(repo("internal/theme/frame.css"), "utf8") + file.body.toString() });
    return file ? route.fulfill({ contentType: file.type, body: file.body }) : route.fulfill({ status: 404 });
  });
  await page.route("**/plugin-page/**", (route) => {
    const file = new URL(route.request().url()).pathname.split("/plugin-page/")[1] ?? "";
    const body = readFileSync(path.join(dir, file));
    const html = `<!doctype html>${head}${body.toString().replace("<!doctype html>", "").replaceAll("cf-sdk://v1/", "/cf/")}`;
    return route.fulfill({ contentType: TYPES[path.extname(file)] ?? "text/plain", body: file.endsWith(".html") ? html : body });
  });
  await page.goto(`/plugin-page/${path.basename(entry)}`);
}

/** The page is given another target, with nothing kept for it. */
export async function setPluginTarget(page: Page, instance: string): Promise<void> {
  await page.evaluate((next) => { (window as unknown as HostWindow).pluginHost.target?.(next); }, instance);
}

/** The app's theme changes while the page is up. */
export async function setPluginTheme(page: Page, id: string): Promise<void> {
  await page.evaluate((next) => { (window as unknown as HostWindow).pluginHost.theme?.(next); }, theme(id));
}

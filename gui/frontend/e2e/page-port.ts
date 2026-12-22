import type { Page } from "@playwright/test";
import { pagelibRoute } from "../mock/pagelib";

/**
 * The Wails window's native page views, for a browser: the port the shell posts to
 * (src/components/files/pagePort.ts) with an iframe where the window has a WKWebView, so a
 * plugin's page runs in the app as it does there. The relay inside each document does what
 * src/components/plugin/pageHost.js does. The app's SDK modules (cf-sdk:) come as files of
 * internal/pagelib/dist from an address that only this has.
 */
const SDK = "http://cf-sdk.localhost";
const PACKAGE = "http://cf-package.localhost";
const TYPES: Record<string, string> = { js: "text/javascript", css: "text/css" };

/** `files`: those of a plugin whose page has more than its HTML, by their paths in its folder. */
export async function nativePages(page: Page, files: Readonly<Record<string, string>> = {}): Promise<{ /** How many documents the shell has asked for. */ documents: () => Promise<number> }> {
  await page.route(`${SDK}/**`, (route) => {
    const file = pagelibRoute(new URL(route.request().url()).pathname);
    return route.fulfill(file ? { contentType: file.type, headers: { "Access-Control-Allow-Origin": "*" }, body: file.body } : { status: 404 });
  });
  await page.route(`${PACKAGE}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    const body = files[pathname.slice(1)];
    return route.fulfill(body === undefined ? { status: 404 } : { contentType: TYPES[pathname.split(".").at(-1) ?? ""] ?? "text/plain", headers: { "Access-Control-Allow-Origin": "*" }, body: body.replaceAll("cf-sdk://v1/", `${SDK}/cf/v1/`) });
  });
  await page.addInitScript(([modules, files]) => {
    if (window.top !== window) return;
    const frames = new Map<string, HTMLIFrameElement>();
    const input = new Map<string, number>();
    const shown = window as unknown as { __pages: number; webkit?: { messageHandlers?: Record<string, unknown> } };
    shown.__pages = 0;
    // Input is heard of before the document is, as by the window.
    const relay = `<script>const up = (type, json) => parent.postMessage({ page: type, json }, "*");
    for (const input of ["pointerdown", "keydown"]) addEventListener(input, () => up("input"), true);
    addEventListener("message", function connect(e) {
      if (e.data !== "cf:view:connect" || e.source !== window || !e.ports[0]) return;
      e.stopImmediatePropagation();
      removeEventListener("message", connect, true);
      const port = e.ports[0];
      port.onmessage = (m) => up("message", JSON.stringify(m.data));
      addEventListener("message", (m) => { if (m.source === parent) port.postMessage(m.data); });
      addEventListener("load", () => up("load"));
      up("ready");
    }, true)</script>`;
    window.addEventListener("message", (e: MessageEvent<{ page?: string; json?: string } | null>) => {
      const id = [...frames].find(([, f]) => f.contentWindow === e.source)?.[0];
      if (!id || !e.data?.page) return;
      if (e.data.page === "input") {
        input.set(id, performance.now());
        return;
      }
      // The input that an action came within two seconds of (pageview_darwin.m).
      const at = input.get(id) ?? -Infinity;
      const present = /^{"type":"cf:(?:view:(?:invoke|request|act|dialog)|chord)"/.test(e.data.json ?? "") && performance.now() - at < 2000;
      window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id, packet: { type: e.data.page, json: e.data.json, origin: "null" }, present, press: present ? at : 0 } }));
    });
    const postMessage = (p: { type: string; id: string; srcDoc?: string; data?: unknown; blocked?: boolean; x: number; y: number; w: number; h: number }) => {
      const frame = frames.get(p.id);
      if (p.type === "mount" && p.srcDoc !== undefined) {
        shown.__pages++;
        const f = document.createElement("iframe");
        f.sandbox.add("allow-scripts");
        f.dataset.testid = "native-page";
        f.style.cssText = "position:fixed;border:0";
        f.srcdoc = relay + p.srcDoc.replaceAll("cf-sdk://v1/", modules).replaceAll("cf-package://bundle/", files).replaceAll("cf-package:", "http:");
        frames.set(p.id, f);
        document.documentElement.append(f);
      } else if (p.type === "layout" && frame) {
        if (p.blocked) input.delete(p.id);
        Object.assign(frame.style, { left: `${String(p.x)}px`, top: `${String(p.y)}px`, width: `${String(p.w)}px`, height: `${String(p.h)}px` });
      } else if (p.type === "post") {
        frame?.contentWindow?.postMessage(p.data, "*");
      } else if (p.type === "return") {
        // From the shell's own document, as the window does it: the page's focus is where it was.
        frame?.focus();
      } else if (p.type === "shell") {
        if (frame && document.activeElement === frame) frame.blur();
      } else if (p.type === "close") {
        frame?.remove();
        frames.delete(p.id);
      }
    };
    shown.webkit = { ...shown.webkit, messageHandlers: { ...shown.webkit?.messageHandlers, pageViews: { postMessage } } };
  }, [`${SDK}/cf/v1/`, `${PACKAGE}/`] as const);
  return { documents: () => page.evaluate(() => (window as unknown as { __pages: number }).__pages) };
}

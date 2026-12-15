import type { Page } from "@playwright/test";

/**
 * The Wails window's native page views, for a browser: the port the shell posts to
 * (src/components/files/pagePort.ts) with an iframe where the window has a WKWebView, so a
 * plugin's page runs in the app as it does there. The relay inside each document does what
 * src/components/plugin/pageHost.js does. The app's SDK modules (cf-sdk:) do not load here: a
 * page uses window.cfView.
 */
export async function nativePages(page: Page): Promise<{ /** How many documents the shell has asked for. */ documents: () => Promise<number> }> {
  await page.addInitScript(() => {
    if (window.top !== window) return;
    const frames = new Map<string, HTMLIFrameElement>();
    const shown = window as unknown as { __pages: number; webkit?: { messageHandlers?: Record<string, unknown> } };
    shown.__pages = 0;
    const relay = `<script>addEventListener("message", function connect(e) {
      if (e.data !== "cf:view:connect" || e.source !== window || !e.ports[0]) return;
      e.stopImmediatePropagation();
      removeEventListener("message", connect, true);
      const port = e.ports[0], up = (type, json) => parent.postMessage({ page: type, json }, "*");
      port.onmessage = (m) => up("message", JSON.stringify(m.data));
      addEventListener("message", (m) => { if (m.source === parent) port.postMessage(m.data); });
      addEventListener("load", () => up("load"));
      up("ready");
    }, true)</script>`;
    window.addEventListener("message", (e: MessageEvent<{ page?: string; json?: string } | null>) => {
      const id = [...frames].find(([, f]) => f.contentWindow === e.source)?.[0];
      if (!id || !e.data?.page) return;
      window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id, packet: { type: e.data.page, json: e.data.json, origin: "null" }, present: false } }));
    });
    const postMessage = (p: { type: string; id: string; srcDoc?: string; data?: unknown; x: number; y: number; w: number; h: number }) => {
      const frame = frames.get(p.id);
      if (p.type === "mount" && p.srcDoc !== undefined) {
        shown.__pages++;
        const f = document.createElement("iframe");
        f.sandbox.add("allow-scripts");
        f.dataset.testid = "native-page";
        f.style.cssText = "position:fixed;border:0";
        f.srcdoc = relay + p.srcDoc;
        frames.set(p.id, f);
        document.documentElement.append(f);
      } else if (p.type === "layout" && frame) {
        Object.assign(frame.style, { left: `${String(p.x)}px`, top: `${String(p.y)}px`, width: `${String(p.w)}px`, height: `${String(p.h)}px` });
      } else if (p.type === "post") {
        frame?.contentWindow?.postMessage(p.data, "*");
      } else if (p.type === "close") {
        frame?.remove();
        frames.delete(p.id);
      }
    };
    shown.webkit = { ...shown.webkit, messageHandlers: { ...shown.webkit?.messageHandlers, pageViews: { postMessage } } };
  });
  return { documents: () => page.evaluate(() => (window as unknown as { __pages: number }).__pages) };
}

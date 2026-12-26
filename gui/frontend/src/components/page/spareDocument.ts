/**
 * One started page view per window, which has loaded the page library, for the next page of a
 * plugin's package: that page's document then loads in a process that is already up, instead of
 * one that a new view starts first (about 50 ms), and finds the library compiled. The view goes to
 * the page's own document as any page's does (pageview_darwin.m, mountPage), so the page cannot
 * tell which of the two it got. It costs a process of about 20 MB, which is given up under memory
 * pressure and while the window is out of sight for minutes.
 */
import { inHost } from "@/api/host";
import { sdkModules } from "../plugin/documentSource";
import { newDocument, type PageDocument } from "./pageDocuments";
import { pagePort, type Port } from "./pagePort";

/** When the window has been quiet this long, the spare is made. */
export const IDLE_MS = 2000;
/** Out of sight this long, the spare is given up. */
export const HIDDEN_MS = 3 * 60_000;
/** After memory pressure, or a spare that failed, the next is made this much later at the soonest. */
export const BACKOFF_MS = 60_000;

/**
 * A document that imports the page library and nothing else: no page client, no page, no network.
 * The process keeps what it compiled when the view goes to a page's document, so that page's own
 * imports of the library are about 12 ms sooner. Each module is imported by itself, with its error
 * caught: @cf/view throws where there is no page, once it has been compiled.
 */
export const SPARE_DOCUMENT = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' cf-sdk:; base-uri 'none'; form-action 'none'">
<script type="module">for (const m of ${JSON.stringify(sdkModules)}) import(m).catch(() => {});</script>`;

export interface SpareHost {
  port: () => Port | undefined;
  /** What the window looks like now, which the view paints before it has a document. */
  theme: () => { scheme: string; background: string };
  hidden: () => boolean;
}

export interface Spare {
  /** A spare whose document has loaded, which is the caller's from now; another is made at idle. */
  take: () => PageDocument | undefined;
  /** Something happened in the window: the spare is made once it is quiet again. */
  busy: () => void;
  /** What a page view said (cf-page-view). */
  hear: (id: string, type: string) => void;
  pressure: () => void;
  /** The window came into sight or went out of it. */
  visibility: () => void;
  /** The port arrived. */
  available: () => void;
  stop: () => void;
}

export function createSpare(host: SpareHost): Spare {
  let spare: { doc: PageDocument; ready: boolean } | undefined;
  let made: ReturnType<typeof setTimeout> | undefined;
  let hiding: ReturnType<typeof setTimeout> | undefined;
  // Not before this time: after pressure or a failure, nothing comes back at once.
  let notBefore = 0;
  let stopped = false;

  const drop = () => {
    if (!spare) return;
    host.port()?.postMessage({ type: "close", id: spare.doc.id });
    spare = undefined;
  };
  const make = () => {
    made = undefined;
    const port = host.port();
    if (stopped || spare || !port || port.documentsOnly || host.hidden()) return;
    const doc = newDocument();
    spare = { doc, ready: false };
    port.postMessage({
      type: "mount", id: doc.id, spare: true, srcDoc: SPARE_DOCUMENT, name: "", assets: {}, packageSession: `spare:${doc.id}`,
      // Only a plugin's page takes it, as NativePage's fullscreen says. A view's settings are its own from the start.
      fullscreen: true,
      ...host.theme(),
    });
  };
  const later = (ms = IDLE_MS) => {
    if (stopped) return;
    if (made) clearTimeout(made);
    made = setTimeout(make, Math.max(ms, notBefore - Date.now()));
  };
  const backOff = () => {
    drop();
    notBefore = Date.now() + BACKOFF_MS;
    later();
  };

  return {
    take() {
      if (!spare?.ready) return undefined;
      const { doc } = spare;
      spare = undefined;
      later();
      return doc;
    },
    busy() {
      if (made) later();
    },
    hear(id, type) {
      if (spare?.doc.id !== id) return;
      if (type === "load") spare.ready = true;
      else if (type === "failed") backOff();
    },
    pressure: backOff,
    visibility() {
      if (hiding) clearTimeout(hiding);
      hiding = undefined;
      if (host.hidden()) hiding = setTimeout(drop, HIDDEN_MS);
      else if (!spare) later();
    },
    available() {
      if (!spare) later();
    },
    stop() {
      stopped = true;
      if (made) clearTimeout(made);
      if (hiding) clearTimeout(hiding);
      drop();
    },
  };
}

let windowSpare: Spare | undefined;

/** The window's spare, for a page of a package that has no document yet. */
export function takeSpare(): PageDocument | undefined {
  return windowSpare?.take();
}

/** A page opened: the spare waits for the window to be quiet. */
export function spareBusy() {
  windowSpare?.busy();
}

/** The app's window keeps a spare: only there are page views a process of their own. */
export function startSpare() {
  if (windowSpare || !inHost()) return;
  const spare = createSpare({
    port: pagePort,
    theme: () => ({
      scheme: document.documentElement.classList.contains("dark") ? "dark" : "light",
      background: getComputedStyle(document.documentElement).getPropertyValue("--cf-surface").trim() || "Canvas",
    }),
    hidden: () => document.visibilityState === "hidden",
  });
  windowSpare = spare;
  window.addEventListener("cf-page-view", (event) => {
    const detail = (event as CustomEvent<{ id: string; packet: { type: string } } | undefined>).detail;
    if (detail) spare.hear(detail.id, detail.packet.type);
  });
  window.addEventListener("cf-page-pressure", spare.pressure);
  window.addEventListener("cf-page-available", spare.available);
  document.addEventListener("visibilitychange", spare.visibility);
  window.addEventListener("pagehide", spare.stop);
  spare.available();
}

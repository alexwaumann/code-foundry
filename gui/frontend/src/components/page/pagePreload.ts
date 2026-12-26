/**
 * A page's document loads while the act that opens its tab is still on its way.
 *
 * The press that opens a view (the read ahead of pr.get, or the act itself) has the window load
 * the document of the plugin page that draws that view: the package's own entry and files, which
 * every page of the package gets the same. It gets no tab, target, thread, location or data: no
 * snapshot is sent to it, and nothing it asks for leaves the window. The tab's NativePage takes it
 * when the layout names the tab, with the same document and package session, and only then does
 * it hear from the window (the page's handshake, cf:view:ready, is replayed to the tab; its calls
 * before that are dropped unanswered).
 *
 * It is dropped when the act is refused, when nothing takes it soon after the act answered (a
 * question, a tab that was already open), when another press loads another, and when the tab's
 * page has another document or package session (a new version of the plugin). One at most.
 */
import { usePluginSurfacesStore } from "@/stores/pluginSurfaces";
import { getViewChoice, pageSurface, type ProvidedView } from "@/stores/pluginViews";
import { viewRoles } from "@/api/viewRoles";
import { aheadSource, staleAhead } from "./packageAhead";
import { newDocument, type PageDocument } from "./pageDocuments";
import { pagePort } from "./pagePort";
import { takeSpare } from "./spareDocument";

/** Not taken this long after the act answered, it goes. */
export const AFTER_REPLY_MS = 500;
/** Not taken this long after it began loading, it goes, whatever the act did. */
export const LIFETIME_MS = 2000;

/** What a press opens: the act that opens a view (viewRoles' opens), or the read ahead that a
 * press on a pull request's row makes (pr.get, stores/prPrefetch.ts). */
const viewOf: Record<string, ProvidedView> = {
  ...Object.fromEntries(Object.entries(viewRoles).map(([view, role]) => [role.opens, view as ProvidedView])),
  "pr.get": "pr",
};

/** What a document said before a tab had it, that its tab may hear: the native view's own
 * packets, and of the page's messages only those that are no call. */
const nativeKept = new Set(["ready", "load", "failed", "missing"]);
const pageKept = new Set(["cf:view:ready", "cf:view:loading", "cf:view:error"]);

interface Preload {
  doc: PageDocument;
  srcDoc: string;
  session: string;
  /** What it heard, kept or dropped as above. */
  heard: Event[];
  hear: (event: Event) => void;
  timer: ReturnType<typeof setTimeout>;
}

let current: Preload | undefined;

function kept(event: Event): boolean {
  const packet = (event as CustomEvent<{ packet?: { type?: string; json?: string } } | undefined>).detail?.packet;
  if (!packet?.type) return false;
  if (nativeKept.has(packet.type)) return true;
  if (packet.type !== "message" || typeof packet.json !== "string") return false;
  try {
    const data = JSON.parse(packet.json) as { type?: unknown } | null;
    return typeof data?.type === "string" && pageKept.has(data.type);
  } catch {
    return false;
  }
}

function end(p: Preload) {
  clearTimeout(p.timer);
  window.removeEventListener("cf-page-view", p.hear);
  if (current === p) current = undefined;
}

/** Drops what is loaded, if anything is. */
export function dropPreload() {
  const p = current;
  if (!p) return;
  end(p);
  pagePort()?.postMessage({ type: "close", id: p.doc.id });
}

/** The document of the page that would draw view now (packageAhead.ts), for a first
 * open of its surface. A page of that surface that is open already takes the next target in its
 * tab or document (pageDocuments.ts), and one loaded here would only cost the time it loads in. */
function sourceFor(view: ProvidedView): { srcDoc: string; session: string; assets: Readonly<Record<string, { mime: string; data: string }>> } | null {
  const surface = pageSurface(getViewChoice(view));
  if (!surface) return null;
  const open = Object.values(usePluginSurfacesStore.getState().watches).some((e) => e.plugin === surface.plugin && e.surface === surface.id && e.phase === "live");
  return open ? null : aheadSource(surface);
}

/** The press of something that opens command's view: its page's document starts loading. */
export function preloadFor(command: string) {
  const view = viewOf[command];
  // Not in a window (a test of the page's calls alone): no page views.
  if (!view || typeof window === "undefined") return;
  const port = pagePort();
  if (!port || port.documentsOnly) return;
  const source = sourceFor(view);
  if (!source) return;
  if (current?.srcDoc === source.srcDoc && current.session === source.session) return;
  dropPreload();
  const spare = takeSpare();
  const doc = spare ?? newDocument();
  const heard: Event[] = [];
  const p: Preload = {
    doc, srcDoc: source.srcDoc, session: source.session, heard,
    hear: (event) => {
      const detail = (event as CustomEvent<{ id: string; packet: { type: string } } | undefined>).detail;
      if (detail?.id !== doc.id) return;
      if (detail.packet.type === "failed") {
        dropPreload();
        return;
      }
      if (kept(event)) heard.push(event);
    },
    timer: setTimeout(() => { dropPreload(); }, LIFETIME_MS),
  };
  current = p;
  window.addEventListener("cf-page-view", p.hear);
  const dark = document.documentElement.classList.contains("dark");
  port.postMessage({
    type: "mount", id: doc.id, srcDoc: source.srcDoc, name: "", assets: source.assets, packageSession: source.session,
    scheme: dark ? "dark" : "light",
    background: getComputedStyle(document.documentElement).getPropertyValue("--cf-surface").trim() || "Canvas",
    ...(spare && { take: true }),
  });
}

/** The act that the press was for answered. Refused: what it would have opened will not open. */
export function preloadAnswered(command: string, ok: boolean) {
  const p = current;
  if (!p || !viewOf[command]) return;
  if (!ok) {
    dropPreload();
    return;
  }
  clearTimeout(p.timer);
  p.timer = setTimeout(() => { dropPreload(); }, AFTER_REPLY_MS);
}

/**
 * The loaded document, for the tab whose page has the same document and package session. What it
 * said that the tab may hear is in its `missed`, which the tab replays. Another document or session
 * (the plugin was updated in between) drops it.
 */
export function takePreloaded(srcDoc: string, session: string): PageDocument | undefined {
  const p = current;
  if (!p) return undefined;
  if (p.srcDoc !== srcDoc || p.session !== session) {
    dropPreload();
    if (p.session !== session) staleAhead(p.session);
    return undefined;
  }
  end(p);
  p.doc.missed.push(...p.heard);
  return p.doc;
}

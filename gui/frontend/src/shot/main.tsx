/**
 * The shot page (docs/notes/plugin-surface-shot-page.md): one plugin surface alone at the
 * window's width, drawn by a plugin tab's own body (PluginSurfaceBody) in the theme as
 * last published, with no app chrome. A request comes from the URL
 * (`?plugin=…&surface=…&scope=…&minVersion=…`) or from window.cfShot(request), which is
 * how the Wails host (gui/shot.go) sends them. Its report marks <html>: data-shot-ready (the
 * content height) or data-shot-error ("<failure>: <reason>"), and data-shot-id; and in the
 * app it goes to the host, which snapshots the window (src/api/shot.ts).
 *
 * A request with a `page` (or `?page=<path>&thread=<id>`) is a page check instead
 * (docs/notes/page-self-check.md, pageCheckRunner.ts): its report is also data-page-check,
 * the report as JSON, and data-shot-ready is the card frame's height.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../index.css";
import { listPlugins } from "@/api/plugin";
import { inShotHost, reportPageCheckToHost, reportShotToHost, shotPageReady } from "@/api/shot";
import { getPublishedTheme, type PublishedTheme } from "@/api/ui";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { PageCheckReport } from "@/lib/pageCheck";
import { DEFAULT_DARK, DEFAULT_LIGHT, themeById } from "@/themes";
import { publishedTheme } from "@/lib/theme";
import { startEventSync } from "@/stores/events";
import { applyPluginEvent, usePluginsStore } from "@/stores/plugins";
import { startSurfaceWatch, usePluginSurfacesStore } from "@/stores/pluginSurfaces";
import { requestFromSearch, ShotController, type ShotReport, type ShotRequest } from "./controller";
import { PageCheckRunner, pageCheckFromSearch, type PageCheckRequest } from "./pageCheckRunner";
import { PageCheckStage } from "./PageCheckStage";
import { Stage } from "./Stage";
import { useShotStage } from "./stageStore";

declare global {
  interface Window {
    /** Release the surface watch as soon as the host has the bitmap. */
    cfShotStop?: () => void;
    /** Starts a shot request or a page check, replacing the one in hand (src/shot/controller.ts, pageCheckRunner.ts). */
    cfShot?: (req: ShotRequest | PageCheckRequest) => void;
  }
}

/** <html> with the theme's resolved slots, id and scheme, as lib/theme.ts syncDocumentScheme sets them in the app. */
function setTheme(theme: PublishedTheme): void {
  const root = document.documentElement;
  for (const [name, value] of Object.entries(theme.vars)) root.style.setProperty(name, value);
  root.dataset.theme = theme.id;
  root.classList.toggle("dark", theme.scheme === "dark");
  root.style.colorScheme = theme.scheme;
}

async function loadPlugins(): Promise<void> {
  const plugins = await listPlugins();
  usePluginsStore.setState((s) => applyPluginEvent(s, { kind: "snapshot", plugins }));
}

/** The surface's full height: its frame with the scroll area unrolled. */
function measure(): number {
  const surface = document.querySelector<HTMLElement>('[data-testid="shot-stage"] [data-testid="plugin-surface"]');
  if (!surface) return window.innerHeight;
  const scroll = surface.querySelector<HTMLElement>("[data-scroll-root]");
  return surface.getBoundingClientRect().height + (scroll ? scroll.scrollHeight - scroll.clientHeight : 0);
}

const frame = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => {
      resolve();
    });
  });

function mark(r: ShotReport): void {
  const ds = document.documentElement.dataset;
  ds.shotId = r.id;
  if (r.ok) ds.shotReady = String(r.contentHeight);
  else ds.shotError = `${r.failure}: ${r.reason}`;
}

// Marked first: the host snapshots on its report, and the marks are not drawn.
const report = (r: ShotReport) => {
  mark(r);
  if (!r.ok) {
    reportShotToHost(r);
    return;
  }
  const surface = document.querySelector<HTMLElement>('[data-testid="shot-stage"] [data-testid="plugin-surface"]');
  const scroll = surface?.querySelector<HTMLElement>("[data-scroll-root]");
  const overflow = (el: HTMLElement | null | undefined) => el ? el.scrollWidth - el.clientWidth : 0;
  reportShotToHost({
    ...r,
    scheme: document.documentElement.style.colorScheme,
    overflowX: Math.max(r.overflowX ?? 0, overflow(surface), overflow(scroll)),
  });
};

const controller = new ShotController({
  mount: (watchKey, target) => {
    const stop = startSurfaceWatch(watchKey, target);
    useShotStage.setState({ stage: { watchKey, target }, capture: null, paint: null });
    return () => {
      stop();
      useShotStage.setState((s) => (s.stage?.watchKey === watchKey ? { stage: null, capture: null, paint: null } : s));
    };
  },
  follow: (watchKey, cb) => {
    cb(usePluginSurfacesStore.getState().watches[watchKey]);
    return usePluginSurfacesStore.subscribe((s, prev) => {
      if (s.watches[watchKey] !== prev.watches[watchKey]) cb(s.watches[watchKey]);
    });
  },
  prepare: async (scheme) => {
    const { stage } = useShotStage.getState();
    // The catalog is read-only. Changing the global theme store would also
    // write the user's last-used theme to local storage.
    const preset = scheme && themeById.get(scheme === "light" ? DEFAULT_LIGHT : DEFAULT_DARK);
    const theme = preset
      ? { id: preset.id, scheme: preset.scheme, vars: preset.slots }
      : await getPublishedTheme().catch(publishedTheme);
    if (!stage || useShotStage.getState().stage !== stage) return;
    setTheme(theme);
    if (inShotHost()) {
      useShotStage.setState({ capture: {
        theme,
        publish: (paint) => {
          if (useShotStage.getState().stage === stage) useShotStage.setState({ paint });
        },
      } });
    }
    await loadPlugins();
  },
  fontsReady: () => document.fonts.ready,
  painted: async () => {
    await frame();
    await frame();
  },
  ...(inShotHost() ? { pagePaint: () => useShotStage.getState().paint } : {}),
  measure,
  report,
});

const checks = new PageCheckRunner({
  applyTheme: async () => { setTheme(await getPublishedTheme()); },
  follow: () => startEventSync({ observer: true }),
  report: (id: string, r: PageCheckReport) => {
    // Marked first, as a surface's report is.
    const ds = document.documentElement.dataset;
    ds.shotId = id;
    ds.pageCheck = JSON.stringify(r);
    ds.shotReady = String(r.height);
    reportPageCheckToHost(id, r);
  },
});

window.cfShotStop = () => { controller.stop(); };
window.cfShot = (req) => {
  const ds = document.documentElement.dataset;
  delete ds.shotId;
  delete ds.shotReady;
  delete ds.shotError;
  delete ds.pageCheck;
  if ("page" in req) {
    controller.stop();
    void checks.start(req);
    return;
  }
  checks.stop();
  controller.start(req);
};

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");
createRoot(root).render(
  <StrictMode>
    <TooltipProvider>
      <Stage />
      <PageCheckStage />
    </TooltipProvider>
  </StrictMode>,
);

const fromUrl = pageCheckFromSearch(window.location.search) ?? requestFromSearch(window.location.search);
if (fromUrl) window.cfShot(fromUrl);
shotPageReady();

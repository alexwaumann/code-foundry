/**
 * The documents of the views the user chose, known before any of their tabs opens, so that a press
 * can load one (pagePreload.ts). At idle the window asks the daemon for the package part of the
 * page that each view would be drawn by (the same rule as drawing its tab, pageSurface): the
 * surface's entry and the package session, with the files kept once (api/packageFiles.ts). No
 * instance, binding or data. A new version of the plugin, or one that is not running, drops what
 * it had, and the files of the packages of a plugin that no longer runs go too.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import { inHost } from "@/api/host";
import { loadAhead } from "@/api/plugin";
import { forgetPackages, heldPackage, heldPlugins, onPackage, packageFiles } from "@/api/packageFiles";
import { viewRoles } from "@/api/viewRoles";
import { documentSource } from "@/components/plugin/documentSource";
import { usePluginsStore, type SurfaceManifest } from "@/stores/plugins";
import { getViewChoice, pageSurface, type ProvidedView } from "@/stores/pluginViews";
import { useSettingsStore } from "@/stores/settings";
import { watchCommands } from "@/stores/commands";
import { preloadAnswered, preloadFor } from "./pagePreload";

/** How long the window is quiet before it asks. */
const IDLE_MS = 2000;

/** `run`: the plugin's run that the package is of (runOf). */
interface Ahead { entry: string; session: string; run: string }
const aheads = new Map<string, Ahead>();
const asking = new Set<string>();
/** Surfaces whose ask was refused (a page with a backend has no package ahead), by the run it was refused in. */
const refused = new Map<string, string>();

const keyOf = (s: Pick<SurfaceManifest, "plugin" | "id">) => `${s.plugin}/${s.id}`;

/** The plugin's run while it runs, null when it does not: a package session is of one run, and a
 * restart, of the daemon or the plugin, or a dev plugin's reload, is another at the same version. */
function runOf(plugin: string): string | null {
  const p = usePluginsStore.getState().byName[plugin];
  return p?.state === "running" ? `${p.version}@${String(p.startedAtMs)}` : null;
}

/** The document of the page that would draw the surface, if this window has it. */
export function aheadSource(surface: SurfaceManifest): { srcDoc: string; session: string; assets: Readonly<Record<string, { mime: string; data: string }>> } | null {
  const a = aheads.get(keyOf(surface));
  if (!a || runOf(surface.plugin) !== a.run) return null;
  const files = packageFiles(a.session);
  const html = files?.htmls[a.entry];
  if (!files || html === undefined) return null;
  return { srcDoc: documentSource(html, { entry: a.entry }), session: a.session, assets: files.assets };
}

/** A tab's page had another package than the one loaded ahead in session: the window asks again. */
export function staleAhead(session: string) {
  for (const [key, a] of aheads) if (a.session === session) aheads.delete(key);
  later();
}

/** The surfaces that draw the views now. */
function wanted(): SurfaceManifest[] {
  const out = new Map<string, SurfaceManifest>();
  for (const view of Object.keys(viewRoles) as ProvidedView[]) {
    // A File tab's view also depends on its file: what is ahead is the document of the surface
    // that draws files with none named, which a press takes only for a file it draws (pagePreload.ts).
    const surface = pageSurface(getViewChoice(view));
    if (surface) out.set(keyOf(surface), surface);
  }
  return [...out.values()];
}

function refresh() {
  // A view brought a newer package of the plugin than the one loaded ahead (a restart that the
  // plugins store did not show apart), or the plugin's run is another: the window asks again. A tab
  // of the new run may hold its package already: the files go with the plugin's third package, or
  // when it stops (packageFiles.ts).
  for (const [key, a] of aheads) {
    const plugin = key.slice(0, key.indexOf("/"));
    if (runOf(plugin) !== a.run || heldPackage(plugin) !== a.session) aheads.delete(key);
  }
  // The plugins store has not loaded yet: what runs is not known.
  if (!usePluginsStore.getState().loaded) return;
  for (const plugin of heldPlugins()) if (!runOf(plugin)) forgetPackages(plugin);
  if (!inHost()) return;
  for (const surface of wanted()) {
    const key = keyOf(surface);
    const run = runOf(surface.plugin);
    if (!run || aheads.has(key) || asking.has(key) || refused.get(key) === run) continue;
    asking.add(key);
    void loadAhead(surface.plugin, surface.id, AbortSignal.timeout(15000)).then((got) => {
      if (runOf(surface.plugin) !== run) return;
      if (got) aheads.set(key, { ...got, run });
      else refused.set(key, run);
    }, (err: unknown) => {
      // The daemon said no: not for this run. Anything else (it could not be reached) is asked again.
      if (err instanceof ConnectError && (err.code === Code.FailedPrecondition || err.code === Code.PermissionDenied)) refused.set(key, run);
    }).finally(() => { asking.delete(key); });
  }
}

let timer: ReturnType<typeof setTimeout> | undefined;
function later() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = undefined; refresh(); }, IDLE_MS);
}

/** The app's window keeps the chosen views' documents at hand: only there do pages load ahead. In
 * a browser it only lets go of the packages of plugins that stopped. */
export function startAhead() {
  usePluginsStore.subscribe(later);
  onPackage(later);
  later();
  if (!inHost()) return;
  useSettingsStore.subscribe(later);
  // An act of the user's that opens a view (the Pull Requests row, the palette, a chord): its
  // page's document loads while the act is on its way. A failure or a no leaves it to its lifetime.
  watchCommands((name) => {
    preloadFor(name);
    return () => { preloadAnswered(name, true); return false; };
  });
}

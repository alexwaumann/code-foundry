import { useEffect, useMemo, useState, type ReactNode } from "react";
import { CircleAlert, Puzzle, RotateCcw, TriangleAlert } from "lucide-react";
import type { UiContextView } from "@/api/command";
import type { PluginStateView, ViewNode } from "@/api/plugin";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { runCommand, useCommandsStore } from "@/stores/commands";
import { runPluginAction, usePluginRegistryStore } from "@/stores/pluginRegistry";
import { contextKey, emptyContext, getUiContext } from "@/stores/context";
import { retitleTab, targetOf, type Tab } from "@/shell/host";
import { surfaceManifestOf, usePluginsStore } from "@/stores/plugins";
import { chooserKeyOf, setActContext, startSurfaceWatch, useChoice, useSurfaceEntry, watchKeyOf } from "@/stores/pluginSurfaces";
import { useUiStore, type Selection } from "@/stores/ui";
import { useShellPane } from "@/shell/paneContext";
import { usePanelKey } from "@/shell/panelKeyContext";
import { useShowState } from "@/surfaces/plugin";
import { ViewContext, type ViewCtx } from "./context";
import { SurfaceHeader } from "./Header";
import { NodeList } from "./NodeList";
import type { LocationWrite } from "./locationWrites";
import { PluginPageBody, type PageLocation } from "./PluginPageBody";
import { SurfaceFrame } from "./SurfaceFrame";
import { ViewTabsBar } from "./ViewTabsBar";

const NO_NODES: readonly ViewNode[] = [];

/** The plugin and surface ids a kind names (plugin.<plugin>.<surface>). */
function parseKind(kind: string): { plugin: string; surface: string } {
  const m = /^plugin\.([^.]+)\.(.+)$/.exec(kind);
  return { plugin: m?.[1] ?? "", surface: m?.[2] ?? "" };
}

/** A host-made state above the view (or in place of it): the MCP card box with a tone border. */
function StateNotice({ tone, heading, children, action, testId }: { tone: "attention" | "error" | "neutral"; heading: string; children?: ReactNode; action?: ReactNode; testId: string }) {
  const Icon = tone === "error" ? CircleAlert : TriangleAlert;
  return (
    <div
      className={cn("mx-4 mt-3 flex min-w-0 flex-col gap-1 rounded-lg border px-3 pt-2.5 pb-2 @max-[340px]:mx-3", tone === "error" ? "border-cf-error/35" : tone === "attention" ? "border-cf-warning/35" : "border-cf-border")}
      role="status"
      data-testid={testId}
    >
      <div className="flex min-w-0 items-start gap-2">
        <Icon className={cn("mt-0.5 size-3.5 shrink-0", tone === "error" ? "text-cf-error-text" : tone === "attention" ? "text-cf-warning-text" : "text-cf-text-muted")} aria-hidden />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className={cn("text-body-sm font-semibold", tone === "error" ? "text-cf-error-text" : tone === "attention" ? "text-cf-warning-text" : "")}>{heading}</p>
          {children && <div className="text-caption-sm break-words">{children}</div>}
        </div>
      </div>
      {action && <div className="pl-5.5">{action}</div>}
    </div>
  );
}

function RestartButton({ plugin, label }: { plugin: string; label: string }) {
  return (
    <Button variant="ghost" size="xs" className="text-cf-text-muted hover:text-cf-text" onClick={() => void runCommand("plugin.restart", { name: plugin }, undefined, { inView: true })} data-testid="plugin-restart">
      <RotateCcw aria-hidden />
      Restart {label}
    </Button>
  );
}

/** Turns a disabled plugin on (plugin.enable, with its consent dialog the first time). */
function EnableButton({ plugin }: { plugin: string }) {
  const busy = usePluginRegistryStore((s) => plugin in s.busy);
  return (
    <Button variant="outline" size="xs" disabled={busy} onClick={() => void runPluginAction(plugin, "enable")} data-testid="plugin-enable">
      Enable
    </Button>
  );
}

/** The first paint: bars where the body will be. `late`, only if that takes a while: a tab that
 * is there in a moment would flash them. */
export function Opening({ late = false }: { late?: boolean }) {
  return (
    <div className={cn("flex flex-col gap-3 px-4 py-3", late && "animate-late")} data-testid="plugin-opening" aria-busy="true" aria-label="Opening">
      <Skeleton className="h-3.5 w-2/3" />
      <Skeleton className="h-3 w-1/2" />
      <Skeleton className="mt-2 h-6 w-40" />
      <Skeleton className="h-3 w-full" />
      <Skeleton className="h-3 w-5/6" />
    </div>
  );
}

const downWords: Partial<Record<PluginStateView, string>> = {
  crashed: "crashed",
  failed: "failed",
  disabled: "is disabled",
  starting: "is starting",
  stopping: "is stopping",
  stopped: "is stopped",
};

/** The selection a plugin tab draws for: its linked thread (panel key `thread:<id>`), else the window's. */
function useTabSelection(linked: string): Selection {
  // A space switch also changes the window selection. A retained tab must
  // keep watching the instance it opened, never follow the new foreground.
  const current = useUiStore(s => s.selection);
  const hidden = useShellPane()?.background;
  const [lastShown, setLastShown] = useState(current);
  if (!hidden && current !== lastShown) setLastShown(current);
  const windowSelection = hidden ? lastShown : current;
  const thread = linked.startsWith("thread:") ? linked.slice("thread:".length) : "";
  return useMemo<Selection>(() => (thread ? { kind: "thread", id: thread } : windowSelection), [thread, windowSelection]);
}

/**
 * One plugin surface tab (docs/notes/plugins-5-gui.md): holds the instance open while the
 * tab shows or is retained (one WatchSurface), names the tab after the view, and draws the body
 * (PluginSurfaceBody) for its linked thread or the window's selection, or says the surface is gone.
 */
export function PluginSurface({ tab }: { tab: Tab }) {
  // A tab linked to a thread draws for its thread wherever the window's selection is; an unlinked
  // one for the window's selection.
  const linked = usePanelKey();
  const selection = useTabSelection(linked);
  const scope = tab.params.scope ?? "";
  const target = scope.startsWith("pr:") || scope.startsWith("item:") ? scope : "";
  const panelKey = linked || (targetOf(selection) ?? "");
  // The daemon tells a global surface nothing of the selection, and without a when clause it
  // is available everywhere. One watch serves it wherever the focus goes: a new one would
  // replace its page's document, and lose the click that moved the focus.
  const global = usePluginsStore((s) => {
    const m = surfaceManifestOf(tab.kind, s);
    return m?.scope === "global" && !m.when;
  });
  const watchKey = watchKeyOf(target || global ? linked : panelKey, tab.id);
  const { plugin, surface } = parseKind(tab.kind);
  const loaded = usePluginsStore((s) => s.loaded);
  const known = usePluginsStore((s) => {
    const m = surfaceManifestOf(tab.kind, s);
    return Boolean(m?.title) || Boolean(m?.icon);
  });
  const uiContext = useMemo(() => (target && !linked ? emptyContext : getUiContext(selection)), [target, linked, selection]);
  const ctxKey = global ? "" : contextKey(uiContext);
  const show = useShowState(tab.kind, selection);
  // Turned off: its commands, the show command among them, left with it.
  const off = usePluginsStore((s) => s.byName[plugin]?.enabled === false);
  // Just turned on: its show command is not listed until the commands re-list after the
  // daemon registers them, so the opening bars meanwhile, not "Not available here". A
  // failed plugin's commands are gone for good: that one still says so.
  const showCommand = usePluginsStore((s) => surfaceManifestOf(tab.kind, s)?.showCommand ?? "");
  const listed = useCommandsStore((s) => s.commands.some((c) => c.name === showCommand));
  const coming =
    usePluginsStore((s) => {
      const p = s.byName[plugin];
      return p?.enabled === true && p.state !== "failed";
    }) && !listed;

  // One stream while the tab shows and the surface may show here.
  // The show command answers whether this selection has a shortcut.
  // A saved target can open directly. Its watch still checks availability.
  const unavailable = !target && show === "unavailable";
  const watching = known && !off && !unavailable;
  useEffect(() => {
    if (!watching) return;
    return startSurfaceWatch(watchKey, { plugin, surface, context: global ? emptyContext : uiContext, ...(target ? { target } : {}) });
    // uiContext follows ctxKey.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [watching, watchKey, plugin, surface, global, ctxKey, target]);
  // Its acts still say what is selected when they are sent.
  useEffect(() => {
    if (watching && global) setActContext(watchKey, uiContext);
  }, [watching, global, watchKey, uiContext]);

  // The view's tab title names the tab in the strip.
  const tabTitle = useSurfaceEntry(watchKey, (e) => e?.view?.header?.tabTitle ?? "");
  useEffect(() => {
    if (tabTitle) retitleTab(panelKey, tab.id, tabTitle);
  }, [panelKey, tab.id, tabTitle]);

  if (!loaded) return <Opening />;
  if (!known) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center" data-testid="plugin-missing">
        <Puzzle className="size-5 text-cf-text-muted" aria-hidden />
        <p className="text-body-sm font-medium">This surface is gone</p>
        <p className="max-w-64 text-caption">The plugin {plugin} is not installed, or no longer offers {surface}.</p>
      </div>
    );
  }
  return <PluginSurfaceBody tabId={tab.id} watchKey={watchKey} plugin={plugin} surface={surface} context={uiContext} unavailable={unavailable && !coming} off={off} />;
}

export interface PluginSurfaceBodyProps {
  tabId?: string;
  /** For a user-selected provider, the original body of this host tab. */
  originalView?: ReactNode;
  /** What the app says above that provider's page, or what comes before it. */
  above?: ReactNode;
  /** What part of its target that tab shows (Snapshot.location), and how the page changes it. */
  location?: PageLocation | undefined;
  setLocation?: LocationWrite | undefined;
  /** The provider's page can go on with another target (pluginsdk.ViewRole.Reuse). */
  reusable?: boolean;
  /** The watch the view comes from (stores/pluginSurfaces): the caller starts and stops it. */
  watchKey: string;
  plugin: string;
  surface: string;
  /** The context the surface's command buttons run with (the panel's selection). */
  context: UiContextView;
  /** The surface does not apply to the panel's selection: a notice in place of the view. */
  unavailable?: boolean;
  /** The plugin is turned off: a notice with Enable in place of the view. */
  off?: boolean;
}

/**
 * A plugin surface's view, from the watch under `watchKey`: the header, the plugin's tabs
 * and the view's toolbar pinned at the top, its footer pinned at the bottom, the body's
 * nodes scrolling between them (the surface's own scroll area, [data-scroll-root]: fill
 * nodes fill it and live nodes count as on screen in it), and the host's states around it
 * (opening, not responding, the plugin down with its last view dimmed, failed, not
 * available here). docs/notes/plugins-layout-3-chrome.md has the strips. A plugin
 * tab (PluginSurface) and the shot page (src/shot) draw it.
 */
export function PluginSurfaceBody({ watchKey, tabId = watchKey, originalView, above, location, setLocation, reusable, plugin, surface, context: uiContext, unavailable = false, off = false }: PluginSurfaceBodyProps) {
  const kind = `plugin.${plugin}.${surface}`;
  const title = usePluginsStore((s) => surfaceManifestOf(kind, s)?.title ?? "");
  const icon = usePluginsStore((s) => surfaceManifestOf(kind, s)?.icon ?? "");
  const pluginName = usePluginsStore((s) => s.byName[plugin]?.displayName ?? plugin);

  const phase = useSurfaceEntry(watchKey, (e) => e?.phase ?? "connecting");
  const message = useSurfaceEntry(watchKey, (e) => e?.message ?? "");
  const pluginState = useSurfaceEntry(watchKey, (e) => e?.pluginState ?? "unknown");
  const view = useSurfaceEntry(watchKey, (e) => e?.view ?? null);
  const version = useSurfaceEntry(watchKey, (e) => e?.version ?? 0);
  const instance = useSurfaceEntry(watchKey, (e) => e?.instance ?? "");
  const hostRendered = useSurfaceEntry(watchKey, (e) => e?.hostRendered ?? false);
  const error = useSurfaceEntry(watchKey, (e) => e?.error ?? null);

  const viewTab = view?.tabs?.active ?? "";
  // A view tab clicked, while the plugin's view is still the old tab's: its nodes stay live, so the body dims.
  const tabChoice = useChoice(watchKey, chooserKeyOf(instance, "", ""));
  const switching = tabChoice !== undefined && tabChoice !== viewTab && (view?.tabs?.items.some((t) => t.key === tabChoice) ?? false);
  const down = phase === "plugin-down" || phase === "not-responding" || phase === "failed";
  const inert = down || error !== null;
  const ctx = useMemo<ViewCtx>(() => ({ watchKey, instance, viewTab, uiContext, inert }), [watchKey, instance, viewTab, uiContext, inert]);

  let banner: ReactNode = null;
  if (off) {
    banner = (
      <StateNotice tone="neutral" heading={`${pluginName} is turned off`} testId="plugin-off" action={<EnableButton plugin={plugin} />}>
        Turn it on to use {title}.
      </StateNotice>
    );
  } else if (unavailable) {
    banner = (
      <StateNotice tone="neutral" heading="Not available here" testId="plugin-unavailable">
        {title} does not apply to this selection.
      </StateNotice>
    );
  } else if (error !== null && !down) {
    banner = (
      <StateNotice tone="attention" heading={`Cannot reach ${title}`} testId="plugin-stream-error">
        {error}
      </StateNotice>
    );
  } else if (phase === "plugin-down") {
    banner = (
      <StateNotice
        tone={pluginState === "failed" ? "error" : "attention"}
        heading={`${pluginName} ${downWords[pluginState] ?? "is not running"}`}
        testId="plugin-down"
        action={pluginState === "failed" || pluginState === "crashed" ? <RestartButton plugin={plugin} label={pluginName} /> : undefined}
      >
        {message || "Showing the last view it sent."}
      </StateNotice>
    );
  } else if (phase === "not-responding") {
    banner = (
      <StateNotice tone="attention" heading={`${pluginName} is not responding`} testId="plugin-not-responding" action={<RestartButton plugin={plugin} label={pluginName} />}>
        {message || "It has not sent a view."}
      </StateNotice>
    );
  } else if (phase === "failed") {
    banner = (
      <StateNotice tone="error" heading={`${title} could not open`} testId="plugin-failed" action={<RestartButton plugin={plugin} label={pluginName} />}>
        {message}
      </StateNotice>
    );
  }

  const pageDocument = view?.page && phase === "live" && !banner && !switching && !hostRendered
    ? { tabId, identity: JSON.stringify([tabId, instance, viewTab, view.page.key, view.page.preferencesId]), page: view.page, version }
    : undefined;

  // Never start a fallback tree (including thread or terminal nodes)
  // behind another tab when the retained document loses its binding.
  const hidden = useShellPane()?.background;
  if (hidden && !pageDocument) return null;

  // A failed provider must not strand a host tab. Keep its watch while
  // showing the original so recovery does not require changing settings.
  if (originalView !== undefined) {
    if (banner || hostRendered || (phase === "live" && view && !view.page)) return originalView;
    if (!pageDocument) return <>{above}<Opening late /></>;
    return (
      <ViewContext.Provider value={ctx}>
        <PluginPageBody key={pageDocument.identity} {...pageDocument} provider={pluginName} above={above} location={location} setLocation={setLocation} reusable={reusable}>{originalView}</PluginPageBody>
      </ViewContext.Provider>
    );
  }

  return (
    <ViewContext.Provider value={ctx}>
      {/* @container: the header, tabs, strips and rows adapt to the panel's width (down to 280px). */}
      <div
        className="@container flex min-h-0 min-w-0 flex-1 flex-col"
        data-testid="plugin-surface"
        data-kind={kind}
        data-phase={phase}
        data-version={version || undefined}
        data-host-rendered={hostRendered || undefined}
      >
        <SurfaceFrame
          top={
            <>
              <SurfaceHeader header={view?.header} fallbackTitle={title} icon={icon} note={view || unavailable || off ? undefined : "Loading…"} />
              {view?.tabs && view.tabs.items.length > 0 && <ViewTabsBar tabs={view.tabs} />}
            </>
          }
          toolbar={view?.toolbar ?? NO_NODES}
          footer={view?.footer ?? NO_NODES}
          stale={down}
          document={pageDocument}
        >
          {banner}
          {view ? (
            // grow: the body's list is the scroll area's box (a flex spacer reaches its bottom).
            <div
              className={cn("flex grow flex-col px-4 pt-3 transition-opacity @max-[340px]:px-3", (down || switching) && "opacity-60", down && "[&_.animate-spin]:animate-none")}
              aria-busy={switching || undefined}
              data-testid="plugin-body"
              data-stale={down || undefined}
              data-pending={switching || undefined}
            >
              <NodeList nodes={view.nodes} box />
            </div>
          ) : !unavailable && !off && !down && error === null ? (
            <Opening />
          ) : null}
        </SurfaceFrame>
      </div>
    </ViewContext.Provider>
  );
}

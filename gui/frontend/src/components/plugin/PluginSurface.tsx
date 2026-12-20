import { createElement, useEffect, useMemo, useState, type ReactNode } from "react";
import { CircleAlert, Puzzle, RotateCcw, TriangleAlert } from "lucide-react";
import type { PluginStateView } from "@/api/plugin";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { runCommand, useCommandsStore } from "@/stores/commands";
import { runPluginAction, updatePlugin, usePluginRegistryStore } from "@/stores/pluginRegistry";
import { contextKey, emptyContext, getUiContext } from "@/stores/context";
import { targetOf, type Tab } from "@/shell/host";
import { surfaceManifestOf, usePluginsStore } from "@/stores/plugins";
import { setActContext, startSurfaceWatch, useSurfaceEntry, watchKeyOf } from "@/stores/pluginSurfaces";
import { useUiStore, type Selection } from "@/stores/ui";
import { useShellPane } from "@/shell/paneContext";
import { usePanelKey } from "@/shell/panelKeyContext";
import { useShowState } from "@/surfaces/plugin";
import { ViewContext, type ViewCtx } from "./context";
import { iconByName } from "./icons";
import type { LocationWrite } from "./locationWrites";
import { PluginPageBody, type PageLocation } from "./PluginPageBody";

/** The plugin and surface ids a kind names (plugin.<plugin>.<surface>). */
function parseKind(kind: string): { plugin: string; surface: string } {
  const m = /^plugin\.([^.]+)\.(.+)$/.exec(kind);
  return { plugin: m?.[1] ?? "", surface: m?.[2] ?? "" };
}

/** A host-made state in place of the page: the MCP card box with a tone border. */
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

/** Installs the plugin's newer version, which runs here (plugin.update). */
function UpdateButton({ plugin, version }: { plugin: string; version: string }) {
  const busy = usePluginRegistryStore((s) => plugin in s.busy);
  return (
    <Button variant="outline" size="xs" disabled={busy} onClick={() => void updatePlugin(plugin)} data-testid="plugin-update">
      Update to {version}
    </Button>
  );
}

/**
 * In place of the page of a plugin made for another Code Foundry: what has to be updated, and
 * Update when its source has a version that runs here. Not a failure: nothing is broken, and a
 * restart would not help.
 */
function NeedsUpdateNotice({ plugin }: { plugin: string }) {
  const p = usePluginsStore((s) => s.byName[plugin]);
  if (!p) return null;
  const name = p.displayName;
  if (p.needsUpdate === "app") {
    return (
      <StateNotice tone="attention" heading={`${name} needs a newer Code Foundry`} testId="plugin-needs-update">
        {p.dev ? p.lastError : `${name} ${p.version} was made for a newer Code Foundry. Update Code Foundry to use it.`}
      </StateNotice>
    );
  }
  return (
    <StateNotice
      tone="attention"
      heading={`${name} needs an update`}
      testId="plugin-needs-update"
      action={p.updateAvailable ? <UpdateButton plugin={plugin} version={p.updateVersion} /> : undefined}
    >
      {p.dev
        ? p.lastError
        : `${name} ${p.version} was made for an older Code Foundry. ${p.updateAvailable ? `Version ${p.updateVersion} runs here.` : "No version for this one is available yet."}`}
    </StateNotice>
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
 * tab shows or is retained (one WatchSurface) and draws its body (PluginSurfaceBody) for its linked thread or the window's selection, or says the surface is gone.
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
  // daemon registers them, so the opening bars meanwhile, not "Not available here". One
  // that cannot load has none either, and says why.
  const showCommand = usePluginsStore((s) => surfaceManifestOf(tab.kind, s)?.showCommand ?? "");
  const listed = useCommandsStore((s) => s.commands.some((c) => c.name === showCommand));
  const failed = usePluginsStore((s) => s.byName[plugin]?.state === "failed");
  // Made for another Code Foundry: it waits for an update, whether it is on or off.
  const incompatible = usePluginsStore((s) => s.byName[plugin]?.state === "incompatible");
  const coming = usePluginsStore((s) => s.byName[plugin]?.enabled === true) && !failed && !incompatible && !listed;

  // One stream while the tab shows and the surface may show here.
  // The show command answers whether this selection has a shortcut.
  // A saved target can open directly. Its watch still checks availability.
  const unavailable = !target && show === "unavailable";
  const watching = known && !off && !unavailable && !incompatible;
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
  return <PluginSurfaceBody tabId={tab.id} watchKey={watchKey} plugin={plugin} surface={surface} unavailable={unavailable && !coming} broken={failed && !listed} off={off} incompatible={incompatible} />;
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
  /** The watch the page comes from (stores/pluginSurfaces): the caller starts and stops it. */
  watchKey: string;
  plugin: string;
  surface: string;
  /** The surface does not apply to the panel's selection: a notice in place of the page. */
  unavailable?: boolean;
  /** The plugin cannot load: why, in place of the page. */
  broken?: boolean;
  /** The plugin is turned off: a notice with Enable in place of the page. */
  off?: boolean;
  /** The plugin was made for another Code Foundry: what to update in place of the page. */
  incompatible?: boolean;
}

/** The surface's manifest icon and title, over a tab that has no page to show. */
function SurfaceHeader({ name, icon, loading }: { name: string; icon: string; loading: boolean }) {
  return (
    <header className="flex min-w-0 flex-col gap-0.5 border-b border-cf-divider px-4 pt-2 pb-2.5 @max-[340px]:px-3" data-testid="plugin-header">
      <h2 className="flex min-w-0 items-center gap-1.5 text-heading">
        {createElement(iconByName(icon) ?? Puzzle, { className: "size-4 shrink-0 text-cf-text-muted", "aria-hidden": true })}
        <Tip label={name} whenTruncated>
          <span className="min-w-0 truncate" data-testid="plugin-title">{name}</span>
        </Tip>
      </h2>
      {loading && <div className="flex min-h-6 items-center text-caption" data-testid="plugin-subline">Loading…</div>}
    </header>
  );
}

/**
 * A plugin surface's page, from the watch under `watchKey`, or the host's state in its place
 * (opening, not responding, the plugin down, failed, off, not available here). A plugin
 * tab (PluginSurface), a tab whose view the plugin provides (DefaultView) and the shot page
 * (src/shot) draw it.
 */
export function PluginSurfaceBody({ watchKey, tabId = watchKey, originalView, above, location, setLocation, reusable, plugin, surface, unavailable = false, broken = false, off = false, incompatible = false }: PluginSurfaceBodyProps) {
  const kind = `plugin.${plugin}.${surface}`;
  const title = usePluginsStore((s) => surfaceManifestOf(kind, s)?.title ?? "");
  const icon = usePluginsStore((s) => surfaceManifestOf(kind, s)?.icon ?? "");
  const pluginName = usePluginsStore((s) => s.byName[plugin]?.displayName ?? plugin);
  const lastError = usePluginsStore((s) => s.byName[plugin]?.lastError ?? "");

  const phase = useSurfaceEntry(watchKey, (e) => e?.phase ?? "connecting");
  const message = useSurfaceEntry(watchKey, (e) => e?.message ?? "");
  const pluginState = useSurfaceEntry(watchKey, (e) => e?.pluginState ?? "unknown");
  const page = useSurfaceEntry(watchKey, (e) => e?.page ?? null);
  const version = useSurfaceEntry(watchKey, (e) => e?.version ?? 0);
  const instance = useSurfaceEntry(watchKey, (e) => e?.instance ?? "");
  const error = useSurfaceEntry(watchKey, (e) => e?.error ?? null);
  const away = useSurfaceEntry(watchKey, (e) => e?.away ?? false);
  const opened = useSurfaceEntry(watchKey, (e) => e?.opened);

  const down = phase === "plugin-down" || phase === "not-responding" || phase === "failed";
  const ctx = useMemo<ViewCtx>(() => ({ watchKey, instance }), [watchKey, instance]);

  let banner: ReactNode = null;
  if (incompatible || pluginState === "incompatible") {
    banner = <NeedsUpdateNotice plugin={plugin} />;
  } else if (off) {
    banner = (
      <StateNotice tone="neutral" heading={`${pluginName} is turned off`} testId="plugin-off" action={<EnableButton plugin={plugin} />}>
        Turn it on to use {title}.
      </StateNotice>
    );
  } else if (broken) {
    banner = (
      <StateNotice tone="error" heading={`${pluginName} cannot run`} testId="plugin-broken" action={<RestartButton plugin={plugin} label={pluginName} />}>
        {lastError}
      </StateNotice>
    );
  } else if (unavailable) {
    banner = (
      <StateNotice tone="neutral" heading="Not available here" testId="plugin-unavailable">
        {title} does not apply to this selection.
      </StateNotice>
    );
  } else if (away) {
    // The page stays as it is: the stream is being opened again, or the plugin starts with the daemon.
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
        {message || "Its page opens again once it runs."}
      </StateNotice>
    );
  } else if (phase === "not-responding") {
    banner = (
      <StateNotice tone="attention" heading={`${pluginName} is not responding`} testId="plugin-not-responding" action={<RestartButton plugin={plugin} label={pluginName} />}>
        {message || "It has not sent a page."}
      </StateNotice>
    );
  } else if (phase === "failed") {
    banner = (
      <StateNotice tone="error" heading={`${title} could not open`} testId="plugin-failed" action={<RestartButton plugin={plugin} label={pluginName} />}>
        {message}
      </StateNotice>
    );
  }

  // What the tab remembers of a page outlives the plugin's run (identity). Its document does not,
  // unless the next run goes on with it (opened).
  const pageDocument = page && opened && (phase === "live" || away) && !banner
    ? { tabId, identity: JSON.stringify([tabId, instance, page.key]), page, version, opened: opened.version, away }
    : undefined;
  const documentKey = pageDocument && JSON.stringify([pageDocument.identity, opened?.preferencesId]);

  // Never start a fallback behind another tab when the retained document loses its binding.
  const hidden = useShellPane()?.background;
  if (hidden && !pageDocument) return null;

  // A failed provider must not strand a host tab. Keep its watch while
  // showing the original so recovery does not require changing settings.
  if (originalView !== undefined) {
    if (banner || (phase === "live" && version > 0 && !page)) return originalView;
    if (!pageDocument) return <>{above}<Opening late /></>;
    return (
      <ViewContext.Provider value={ctx}>
        <PluginPageBody key={documentKey} {...pageDocument} provider={pluginName} above={above} location={location} setLocation={setLocation} reusable={reusable}>{originalView}</PluginPageBody>
      </ViewContext.Provider>
    );
  }

  return (
    <ViewContext.Provider value={ctx}>
      {/* @container: the header and the notices adapt to the panel's width (down to 280px). */}
      <div
        className="@container flex min-h-0 min-w-0 flex-1 flex-col"
        data-testid="plugin-surface"
        data-kind={kind}
        data-phase={phase}
        data-version={version || undefined}
      >
        {pageDocument ? <PluginPageBody key={documentKey} {...pageDocument} /> : (
          <>
            <SurfaceHeader name={title} icon={icon} loading={!page && !banner} />
            <div className="min-h-0 flex-1 overflow-auto pb-4">{banner ?? <Opening />}</div>
          </>
        )}
      </div>
    </ViewContext.Provider>
  );
}

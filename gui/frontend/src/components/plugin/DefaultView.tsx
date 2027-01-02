import { useEffect, useMemo, type ReactNode } from "react";
import { runCommand } from "@/stores/commands";
import { emptyContext } from "@/stores/context";
import { usePluginsStore, type SurfaceManifest } from "@/stores/plugins";
import { startSurfaceWatch, watchKeyOf } from "@/stores/pluginSurfaces";
import { scopesOf, useViewChoice, type ProvidedView } from "@/stores/pluginViews";
import { usePanelKey } from "@/shell/panelKeyContext";
import { useShellPane } from "@/shell/paneContext";
import { viewRoles } from "@/api/viewRoles";
import type { LocationChange } from "@/pagelib/view";
import { locationWrites } from "./locationWrites";
import type { BuiltInPage, PageLocation } from "./PluginPageBody";
import { elsewhereOf } from "./elsewhere";
import { FamilyCarry } from "./FamilyCarry";
import { PluginSurfaceBody, StandInNotice } from "./PluginSurface";
import { BuiltInFailure } from "./StateNotice";

interface ViewProps {
  tabId: string;
  /** What the view is of, as its scope names it: "pr:owner/name#42", "file:/a/path",
   * "worktree:/a/path". None for a global view. */
  target?: string;
  /** With the target gallery:<tab id>: the paths of the tab's images. A file viewer draws them
   * only with `gallery`, and only when its files have every one. */
  images?: readonly string[] | undefined;
  /** The part of the target that the tab shows (Snapshot.location), for a view that has parts.
   * Another object is sent to the page. */
  location?: PageLocation | undefined;
  /** Puts what the page sets of its location in the tab's params, checked by then. Only for a role
   * that has `keeps`. */
  keep?: (change: LocationChange) => void;
  /** What the app says above a plugin's page, and not while its own view shows. */
  above?: ReactNode;
  /** In place of the plugin's page while the daemon refuses it the tab's file, which the user has
   * not shown it (PluginSurfaceBody). Without it the app's own view shows then. */
  notShownView?: ReactNode;
  /** In place of the plugin's page while the daemon refuses it the tab's file, which pages may never
   * read (PluginSurfaceBody). Without it the app's own view shows then. */
  neverShownView?: ReactNode;
}

/** Only the body changes. Opening, moving, restoring, naming and linking
 * this tab still use the host's resource identity in the current space.
 *
 * What draws the body: the plugin chosen in Settings while it can, else the view's built-in, with
 * why the chosen one cannot above it, and nothing before the plugins are known. Every view has a
 * built-in: one that the daemon left out (builtin.go builtInPackages) has the app's card in its
 * place, never an empty tab.
 *
 * The page of a view with a target is told the thread that the tab is linked to, never the one
 * that is selected. A global view is of no thread. */
export function DefaultView({ view, ...props }: ViewProps & { view: ProvidedView }) {
  const { tabId, target = "", images } = props;
  const linked = usePanelKey();
  const threadId = !scopesOf(view).includes("global") && linked.startsWith("thread:") ? linked.slice("thread:".length) : "";
  const { chosen, builtIn, standIn } = useViewChoice(view, images ?? (target.startsWith("file:") ? target.slice("file:".length) : undefined));
  const hidden = useShellPane()?.background;
  // Until the plugins are known the app cannot tell a built-in left out from one not heard of yet.
  const known = usePluginsStore((s) => s.loaded);
  const own = builtIn
    ? <BuiltInBody view={view} panel={builtIn} threadId={threadId} {...props} above={standIn ? <>{props.above}<StandInNotice kind={standIn} /></> : props.above} />
    : <LeftOut view={view} target={target} above={props.above} />;
  const drawn = chosen ?? builtIn;
  const watchKey = drawn ? watchKeyOf([view, drawn.kind, threadId, target].join("/"), tabId) : "";
  const family = viewRoles[view].family;
  const body = chosen
    ? <ProvidedBody key={watchKey} view={view} panel={chosen} watchKey={watchKey} threadId={threadId} {...props}>{own}</ProvidedBody>
    : builtIn || (known && !hidden) ? own : null;
  return <FamilyCarry watchKey={watchKey} carries={drawn && family ? `${family}/${drawn.plugin}` : ""}>{body}</FamilyCarry>;
}

/**
 * In place of a built-in that the daemon left out: it reads the built-ins once, as it starts, so
 * Retry restarts Code Foundry (app.restart asks first when that would cut work off). The palette,
 * the keys and the CLI still move the tab meanwhile: its params are the app's.
 */
function LeftOut({ view, target, above }: { view: ProvidedView; target: string; above: ReactNode }) {
  const elsewhere = useMemo(() => elsewhereOf(view, target), [view, target]);
  return (
    <div className="@container flex min-h-0 min-w-0 flex-1 flex-col" data-testid="builtin-left-out" data-view={view}>
      {above}
      <BuiltInFailure
        heading={`${viewRoles[view].title} could not load`}
        reason="Code Foundry left this view out as it started. Retry restarts Code Foundry."
        retry={() => void runCommand("app.restart")}
        elsewhere={elsewhere}
      />
    </div>
  );
}

/** The view's built-in, as the app's own body of the tab. */
function BuiltInBody({ view, panel, threadId, ...props }: ViewProps & { view: ProvidedView; panel: SurfaceManifest; threadId: string }) {
  const { tabId, target = "" } = props;
  const watchKey = watchKeyOf([view, panel.kind, threadId, target].join("/"), tabId);
  const builtIn = useMemo(() => ({ elsewhere: elsewhereOf(view, target) }), [view, target]);
  return <ProvidedBody key={watchKey} view={view} panel={panel} watchKey={watchKey} threadId={threadId} {...props} builtIn={builtIn} />;
}

function ProvidedBody({ view, panel, tabId, watchKey, target, threadId, images, location, keep, above, notShownView, neverShownView, children, builtIn }: ViewProps & { view: ProvidedView; panel: SurfaceManifest; watchKey: string; threadId: string; children?: ReactNode; builtIn?: BuiltInPage }) {
  const { plugin, id: surface } = panel;
  const context = useMemo(() => (threadId ? { ...emptyContext, activeThreadId: threadId } : emptyContext), [threadId]);
  // The daemon reads a gallery's images from its tab when the watch opens: other images, another
  // watch. In place, not by a key: a new mount would first draw the old watch's page and take its
  // document, and then give it up as that watch ends (PluginSurface.test.tsx, "a gallery").
  const shows = images?.join("\n");
  useEffect(() => startSurfaceWatch(watchKey, { plugin, surface, context, tabId, ...(target && { target }) }), [watchKey, plugin, surface, context, tabId, target, shows]);
  const setLocation = useMemo(() => locationWrites(view, target, tabId, keep), [view, target, tabId, keep]);
  return (
    <PluginSurfaceBody
      watchKey={watchKey}
      ownView={builtIn ? undefined : children}
      builtIn={builtIn}
      notShownView={notShownView}
      neverShownView={neverShownView}
      above={above}
      tabId={tabId}
      plugin={plugin}
      surface={surface}
      location={location}
      setLocation={setLocation}
      reusable={viewRoles[view].reuse}
      family={viewRoles[view].family}
    />
  );
}

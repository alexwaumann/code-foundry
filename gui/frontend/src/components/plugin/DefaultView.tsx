import { useEffect, useMemo, type ReactNode } from "react";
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
import { PluginSurfaceBody, StandInNotice } from "./PluginSurface";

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
  /** The app's own view, for a view that has no built-in. While the app still has the original that
   * a built-in replaced (Projects), this is it: one switch away in the built-in's tab menu. */
  children?: ReactNode;
}

/** Only the body changes. Opening, moving, restoring, naming and linking
 * this tab still use the host's resource identity in the current space.
 *
 * What draws the body: the plugin chosen in Settings while it can, else the view's built-in, with
 * why the chosen one cannot above it, else (a view with no built-in) `children`, and nothing
 * before the plugins are known. While a view that has a built-in still has `children`, its
 * original, the built-in's tab menu switches to it, for the user's trial; not where the built-in
 * only stands behind a chosen plugin.
 *
 * The page of a view with a target is told the thread that the tab is linked to, never the one
 * that is selected. A global view is of no thread. */
export function DefaultView({ view, ...props }: ViewProps & { view: ProvidedView }) {
  const { tabId, target = "", images, children } = props;
  const linked = usePanelKey();
  const threadId = !scopesOf(view).includes("global") && linked.startsWith("thread:") ? linked.slice("thread:".length) : "";
  const { chosen, builtIn, standIn } = useViewChoice(view, images ?? (target.startsWith("file:") ? target.slice("file:".length) : undefined));
  const hidden = useShellPane()?.background;
  // Until the plugins are known the app cannot tell an original from the built-in that replaced it:
  // drawing the original then would only swap it for the page a moment later.
  const known = usePluginsStore((s) => s.loaded);
  const own = builtIn ? <BuiltInBody view={view} panel={builtIn} threadId={threadId} {...props} above={standIn ? <>{props.above}<StandInNotice kind={standIn} /></> : props.above}>{chosen ? null : children}</BuiltInBody> : children;
  if (!chosen) return builtIn ? own : hidden || !known ? null : children;
  const watchKey = watchKeyOf([view, chosen.kind, threadId, target].join("/"), tabId);
  return <ProvidedBody key={watchKey} view={view} panel={chosen} watchKey={watchKey} threadId={threadId} {...props} originalIsBuiltIn={!!builtIn}>{own}</ProvidedBody>;
}

/** The view's built-in, as the app's own body of the tab. */
function BuiltInBody({ view, panel, threadId, ...props }: ViewProps & { view: ProvidedView; panel: SurfaceManifest; threadId: string }) {
  const { tabId, target = "" } = props;
  const watchKey = watchKeyOf([view, panel.kind, threadId, target].join("/"), tabId);
  const builtIn = useMemo(() => ({ elsewhere: elsewhereOf(view, target, props.location) }), [view, target, props.location]);
  return <ProvidedBody key={watchKey} view={view} panel={panel} watchKey={watchKey} threadId={threadId} {...props} builtIn={builtIn} />;
}

function ProvidedBody({ view, panel, tabId, watchKey, target, threadId, images, location, keep, above, notShownView, neverShownView, children, originalIsBuiltIn, builtIn }: ViewProps & { view: ProvidedView; panel: SurfaceManifest; watchKey: string; threadId: string; originalIsBuiltIn?: boolean; builtIn?: BuiltInPage }) {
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
      originalView={builtIn ? undefined : children}
      originalIsBuiltIn={originalIsBuiltIn}
      builtIn={builtIn}
      original={builtIn ? children : undefined}
      notShownView={notShownView}
      neverShownView={neverShownView}
      above={above}
      tabId={tabId}
      plugin={plugin}
      surface={surface}
      location={location}
      setLocation={setLocation}
      reusable={viewRoles[view].reuse}
    />
  );
}

import { useEffect, useMemo, type ReactNode } from "react";
import { emptyContext } from "@/stores/context";
import type { SurfaceManifest } from "@/stores/plugins";
import { startSurfaceWatch, watchKeyOf } from "@/stores/pluginSurfaces";
import { useChosenSurface, type ProvidedView } from "@/stores/pluginViews";
import { useShellPane } from "@/shell/paneContext";
import { viewRoles } from "@/api/viewRoles";
import type { LocationChange } from "@/pagelib/view";
import { locationWrites } from "./locationWrites";
import type { PageLocation } from "./PluginPageBody";
import { PluginSurfaceBody } from "./PluginSurface";

interface ViewProps {
  tabId: string;
  /** What the view is of, as its scope names it: "pr:owner/name#42", "file:/a/path",
   * "worktree:/a/path". None for a global view. */
  target?: string;
  /** The thread of the tab, for a view that is told it. A global or pull request view gets no
   * ambient thread or project. */
  threadId?: string;
  /** The part of the target that the tab shows (Snapshot.location), for a view that has parts.
   * Another object is sent to the page. */
  location?: PageLocation | undefined;
  /** Puts what the page sets of its location in the tab's params, checked by then. Only for a role
   * that has `keeps`. */
  keep?: (change: LocationChange) => void;
  /** What the app says above a plugin's page, and not while its own view shows. */
  above?: ReactNode;
  /** The app's own view. */
  children: ReactNode;
}

/** Only the body changes. Opening, moving, restoring, naming and linking
 * this tab still use the host's resource identity in the current space. */
export function DefaultView({ view, ...props }: ViewProps & { view: ProvidedView }) {
  const { tabId, target = "", threadId = "", children } = props;
  const panel = useChosenSurface(view);
  const hidden = useShellPane()?.background;
  if (!panel) return hidden ? null : children;
  const watchKey = watchKeyOf([view, panel.kind, threadId, target].join("/"), tabId);
  return <ProvidedBody key={watchKey} view={view} panel={panel} watchKey={watchKey} {...props} />;
}

function ProvidedBody({ view, panel, tabId, watchKey, target, threadId, location, keep, above, children }: ViewProps & { view: ProvidedView; panel: SurfaceManifest; watchKey: string }) {
  const { plugin, id: surface } = panel;
  const context = useMemo(() => (threadId ? { ...emptyContext, activeThreadId: threadId } : emptyContext), [threadId]);
  useEffect(() => startSurfaceWatch(watchKey, { plugin, surface, context, ...(target && { target }) }), [watchKey, plugin, surface, context, target]);
  const setLocation = useMemo(() => locationWrites(view, tabId, keep), [view, tabId, keep]);
  return (
    <PluginSurfaceBody
      watchKey={watchKey}
      originalView={children}
      above={above}
      tabId={tabId}
      plugin={plugin}
      surface={surface}
      context={context}
      location={location}
      setLocation={setLocation}
      reusable={viewRoles[view].reuse}
    />
  );
}

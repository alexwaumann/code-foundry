import { useEffect, useMemo, type ReactNode } from "react";
import { emptyContext } from "@/stores/context";
import type { SurfaceManifest } from "@/stores/plugins";
import { startSurfaceWatch, watchKeyOf } from "@/stores/pluginSurfaces";
import { useChosenSurface, type ProvidedView } from "@/stores/pluginViews";
import { useShellPane } from "@/shell/paneContext";
import type { ViewLocation } from "@/pagelib/view";
import { PluginSurfaceBody } from "./PluginSurface";

interface ViewProps {
  tabId: string;
  /** What the view is of, as its scope names it: "pr:owner/name#42", "file:/a/path". None for a global view. */
  target?: string;
  /** The thread of the tab, for a view that is told it. A global or pull request view gets no
   * ambient thread or project. */
  threadId?: string;
  /** Where in the target the tab was opened (Snapshot.location), for a view that has places. */
  location?: ViewLocation | null | undefined;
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
  return <ProvidedBody key={watchKey} panel={panel} watchKey={watchKey} {...props} />;
}

function ProvidedBody({ panel, tabId, watchKey, target, threadId, location, children }: ViewProps & { panel: SurfaceManifest; watchKey: string }) {
  const { plugin, id: surface } = panel;
  const context = useMemo(() => (threadId ? { ...emptyContext, activeThreadId: threadId } : emptyContext), [threadId]);
  useEffect(() => startSurfaceWatch(watchKey, { plugin, surface, context, ...(target && { target }) }), [watchKey, plugin, surface, context, target]);
  return <PluginSurfaceBody watchKey={watchKey} originalView={children} tabId={tabId} plugin={plugin} surface={surface} context={context} location={location} />;
}

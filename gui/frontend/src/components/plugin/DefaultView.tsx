import { useEffect, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { emptyContext } from "@/stores/context";
import { usePluginsStore, type SurfaceManifest } from "@/stores/plugins";
import { startSurfaceWatch, watchKeyOf } from "@/stores/pluginSurfaces";
import { selectedProvider, viewSettings } from "@/stores/pluginViews";
import { useSettingValue } from "@/stores/settings";
import { useShellPane } from "@/shell/paneContext";
import type { PrRef } from "@/surfaces/pullrequestTarget";
import { PluginSurfaceBody } from "./PluginSurface";

type Destination = { view: "pull-requests" } | { view: "pull-request"; pr: PrRef };

/** Only the body changes. Opening, moving, restoring, naming and linking
 * this tab still use the host's resource identity in the current space. */
export function DefaultView(props: Destination & { tabId: string; children: ReactNode }) {
  const { view, tabId, children } = props;
  const choice = useSettingValue(viewSettings[view]);
  const panel = usePluginsStore(useShallow((s) => selectedProvider(s, view, choice)));
  const hidden = useShellPane()?.background;
  if (!panel) return hidden ? null : children;
  const target = view === "pull-request" ? `pr:${props.pr.slug.toLowerCase()}#${String(props.pr.number)}` : "";
  const watchKey = watchKeyOf(`${view}/${panel.kind}/${target}`, tabId);
  return (
    <ProvidedBody key={watchKey} panel={panel} watchKey={watchKey} tabId={tabId} target={target}>
      {children}
    </ProvidedBody>
  );
}

interface BodyProps {
  panel: SurfaceManifest;
  tabId: string;
  watchKey: string;
  target: string;
  children: ReactNode;
}

function ProvidedBody({ panel, tabId, watchKey, target, children }: BodyProps) {
  const { plugin, id: surface } = panel;
  useEffect(() => {
    // A global or pinned PR view gets no ambient thread or project.
    return startSurfaceWatch(watchKey, { plugin, surface, context: emptyContext, ...(target && { target }) });
  }, [watchKey, plugin, surface, target]);
  return <PluginSurfaceBody watchKey={watchKey} originalView={children} tabId={tabId} plugin={plugin} surface={surface} context={emptyContext} />;
}

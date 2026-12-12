import type { PluginView } from "@/api/plugin";
import { surfaceManifestOf, type PluginsState, type SurfaceManifest } from "./plugins";

export const viewSettings = {
  "pull-requests": "plugins.pull_requests_view",
  "pull-request": "plugins.pull_request_view",
} as const;
export type ProvidedView = keyof typeof viewSettings;

export function viewForSetting(key: string): ProvidedView | undefined {
  return (Object.keys(viewSettings) as ProvidedView[]).find((view) => viewSettings[view] === key);
}

/** A declaration alone neither runs a plugin nor selects it. The daemon
 * validates UI version, panel placement, scope and absence of a predicate. */
export function canProvide(view: ProvidedView, surface: Pick<SurfaceManifest, "provides" | "scope" | "when">): boolean {
  return surface.provides === view && surface.scope === (view === "pull-requests" ? "global" : "pr") && !surface.when;
}

export function providersForView(state: PluginsState, view: ProvidedView | undefined): PluginView[] {
  if (!view) return [];
  return state.order.flatMap((name) => {
    const plugin = state.byName[name];
    return plugin?.surfaces.some((panel) => canProvide(view, panel)) ? [plugin] : [];
  });
}

export function readyProvider(plugin: PluginView | undefined): boolean {
  return plugin?.enabled === true && plugin.state === "running" && !plugin.needsConsent;
}

export function selectedProvider(state: PluginsState, view: ProvidedView, kind: string | undefined): SurfaceManifest | null {
  if (!kind) return null;
  const surface = surfaceManifestOf(kind, state);
  if (!surface || !canProvide(view, surface) || !readyProvider(state.byName[surface.plugin])) return null;
  return surface;
}

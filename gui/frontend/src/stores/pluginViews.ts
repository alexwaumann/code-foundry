import { useShallow } from "zustand/react/shallow";
import type { PluginView } from "@/api/plugin";
import { viewRoles } from "@/api/viewRoles";
import { surfaceManifestOf, usePluginsStore, type PluginsState, type SurfaceManifest } from "./plugins";
import { usePluginSurfacesStore } from "./pluginSurfaces";
import { useSettingValue, useSettingsStore } from "./settings";

/** A view of the app that a plugin's surface can draw. The roles are declared in
 * pluginsdk/unstable/hostkit/view_role.go: a new one needs a declaration there and its call site here. */
export type ProvidedView = keyof typeof viewRoles;

const views = Object.keys(viewRoles) as ProvidedView[];

export function viewForSetting(key: string): ProvidedView | undefined {
  return views.find((view) => viewRoles[view].setting === key);
}

/** A declaration alone neither runs a plugin nor selects it. The daemon
 * validates panel placement, scope and absence of a predicate. */
export function canProvide(view: ProvidedView, surface: Pick<SurfaceManifest, "provides" | "scope" | "when">): boolean {
  return surface.provides === view && surface.scope === viewRoles[view].scope && !surface.when;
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

/** `onScreen`: a page of the surface is open. It stays while its plugin starts with the daemon. */
export function selectedProvider(state: PluginsState, view: ProvidedView, kind: string | undefined, onScreen = false): SurfaceManifest | null {
  if (!kind) return null;
  const surface = surfaceManifestOf(kind, state);
  if (!surface || !canProvide(view, surface)) return null;
  const plugin = state.byName[surface.plugin];
  return readyProvider(plugin) || (onScreen && plugin?.enabled && plugin.state === "starting" && !plugin.needsConsent) ? surface : null;
}

/** The surface chosen in Settings for a view, while its plugin can draw it. */
export function useChosenSurface(view: ProvidedView): SurfaceManifest | null {
  const choice = useSettingValue(viewRoles[view].setting);
  const onScreen = usePluginSurfacesStore((s) => Object.values(s.watches).some((w) => (w.away || w.phase === "live") && `plugin.${w.plugin}.${w.surface}` === choice));
  return usePluginsStore(useShallow((s) => selectedProvider(s, view, choice, onScreen)));
}

/** useChosenSurface for code outside React: the surface that draws `view` now, null for the app's own. */
export function chosenSurface(view: ProvidedView): SurfaceManifest | null {
  return selectedProvider(usePluginsStore.getState(), view, useSettingsStore.getState().snapshot?.values[viewRoles[view].setting]);
}

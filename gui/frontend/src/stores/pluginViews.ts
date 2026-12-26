import { useShallow } from "zustand/react/shallow";
import type { PluginView } from "@/api/plugin";
import { viewRoles } from "@/api/viewRoles";
import { surfaceManifestOf, usePluginsStore, type PluginsState, type SurfaceManifest } from "./plugins";
import { usePluginSurfacesStore, type PluginSurfacesState } from "./pluginSurfaces";
import { useSettingValue, useSettingsStore } from "./settings";

/** A view of the app that a plugin's surface can draw. The roles are declared in
 * pluginsdk/unstable/hostkit/view_role.go: a new one needs a declaration there and its call site here. */
export type ProvidedView = keyof typeof viewRoles;

const views = Object.keys(viewRoles) as ProvidedView[];

export function viewForSetting(key: string): ProvidedView | undefined {
  return views.find((view) => viewRoles[view].setting === key);
}

/** The scopes of a view: what one instance shows, and the kinds of target its surface takes. */
export const scopesOf = (view: ProvidedView): readonly string[] => viewRoles[view].scopes;

/** A declaration alone neither runs a plugin nor selects it. The daemon
 * validates panel placement, scope and absence of a predicate. */
export function canProvide(view: ProvidedView, surface: Pick<SurfaceManifest, "provides" | "scope" | "when">): boolean {
  return surface.provides === view && scopesOf(view).includes(surface.scope) && !surface.when;
}

/** The plugins with a surface that can draw the view in place of the app's own: the view's
 * built-in is the app's own, and is not one of them. */
export function providersForView(state: PluginsState, view: ProvidedView | undefined): PluginView[] {
  if (!view) return [];
  return state.order.flatMap((name) => {
    const plugin = state.byName[name];
    return plugin?.surfaces.some((panel) => canProvide(view, panel) && panel.builtInFor !== view) ? [plugin] : [];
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

/** The surface that draws a view as the app's own, from the app's map of built-ins (the daemon
 * says which surface that is): null for a view that has none, which keeps its original. */
export function builtInSurface(state: PluginsState, view: ProvidedView): SurfaceManifest | null {
  for (const name of state.order) {
    const plugin = state.byName[name];
    const surface = plugin?.builtIn ? plugin.surfaces.find((s) => s.builtInFor === view && canProvide(view, s)) : undefined;
    if (plugin && surface) return { ...surface, plugin: plugin.name, pluginDisplayName: plugin.displayName };
  }
  return null;
}

/** What a view draws: the surface chosen in Settings while its plugin can draw it, else the
 * built-in (null for a view that has none). `chosen` is never the built-in itself: choosing it
 * is choosing nothing. */
export interface ViewChoice {
  chosen: SurfaceManifest | null;
  builtIn: SurfaceManifest | null;
  /** The kind chosen in Settings that cannot draw the view now, for which the built-in stands
   * in: "" when there is none, or the view has no built-in to stand in. */
  standIn: string;
}

/** What a tab of the view "file" shows: a File tab's path, or the paths of a Gallery tab's images. */
export type FileShown = string | readonly string[];

/** Whether a surface of the view "file" draws what a tab shows: a surface for some files only (its
 * manifest's files) draws those, and a gallery only with `gallery` and every image one of them. */
function draws(surface: SurfaceManifest | null, shows: FileShown | undefined): boolean {
  if (!surface || shows === undefined) return true;
  if (typeof shows === "string") return surface.forFile?.(shows) !== false;
  return !!surface.gallery && (!surface.forFile || shows.every(surface.forFile));
}

/** `shows`: what a tab of the view "file" shows. A surface that does not draw it leaves it to be
 * drawn as if nothing were chosen, with no stand-in. */
export function viewChoice(state: PluginsState, view: ProvidedView, kind: string | undefined, onScreen = false, shows?: FileShown): ViewChoice {
  const found = builtInSurface(state, view);
  const builtIn = draws(found, shows) ? found : null;
  let choice = kind && kind !== found?.kind ? kind : undefined;
  if (choice && !draws(surfaceManifestOf(choice, state), shows)) choice = undefined;
  const chosen = selectedProvider(state, view, choice, onScreen);
  return { chosen, builtIn, standIn: builtIn && choice && !chosen ? choice : "" };
}

/** A page of the chosen surface is open (selectedProvider's `onScreen`). */
function onScreen(s: PluginSurfacesState, choice: string | undefined): boolean {
  return Object.values(s.watches).some((w) => (w.away || w.phase === "live") && `plugin.${w.plugin}.${w.surface}` === choice);
}

function useOnScreen(choice: string | undefined): boolean {
  return usePluginSurfacesStore((s) => onScreen(s, choice));
}

/** The surface chosen in Settings for a view, while its plugin can draw it (and the file at path). */
export function useChosenSurface(view: ProvidedView, shows?: FileShown): SurfaceManifest | null {
  return useViewChoice(view, shows).chosen;
}

/** What a view draws (viewChoice), as the settings and the plugins say now. */
export function useViewChoice(view: ProvidedView, shows?: FileShown): ViewChoice {
  const choice = useSettingValue(viewRoles[view].setting);
  const onScreen = useOnScreen(choice);
  const chosen = usePluginsStore(useShallow((s) => viewChoice(s, view, choice, onScreen, shows).chosen));
  const builtIn = usePluginsStore(useShallow((s) => viewChoice(s, view, choice, onScreen, shows).builtIn));
  const standIn = usePluginsStore((s) => viewChoice(s, view, choice, onScreen, shows).standIn);
  return { chosen, builtIn, standIn };
}

/** useViewChoice for code outside React. */
export function getViewChoice(view: ProvidedView, shows?: FileShown): ViewChoice {
  const choice = useSettingsStore.getState().snapshot?.values[viewRoles[view].setting];
  return viewChoice(usePluginsStore.getState(), view, choice, onScreen(usePluginSurfacesStore.getState(), choice), shows);
}

/** The surface whose page draws a view: the one chosen, else the view's built-in; null while the
 * app's original draws it. */
export function pageSurface(choice: ViewChoice): SurfaceManifest | null {
  return choice.chosen ?? choice.builtIn;
}

import { createContext, useContext } from "react";

/** What a surface's page needs to act: its watch and instance. */
export interface ViewCtx {
  /** The tab's watch (stores/pluginSurfaces watchKeyOf). */
  watchKey: string;
  /** The daemon's instance key. */
  instance: string;
}

export const ViewContext = createContext<ViewCtx | null>(null);

/** The surface's ViewCtx; PluginSurfaceBody always provides one. */
export function useViewCtx(): ViewCtx {
  const ctx = useContext(ViewContext);
  if (!ctx) throw new Error("a plugin page renders inside a PluginSurface");
  return ctx;
}

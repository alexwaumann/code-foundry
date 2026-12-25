import { useActiveTheme } from "@/lib/theme";
import { lookOf, useDiagram, type MermaidState } from "./useDiagram";

export { clearDiagramCache, precheck, type MermaidState } from "./useDiagram";

/** Draws `source` with Mermaid in the app's active theme, again when either changes (useDiagram). */
export function useMermaid(source: string): MermaidState {
  return useDiagram(source, lookOf(useActiveTheme()));
}

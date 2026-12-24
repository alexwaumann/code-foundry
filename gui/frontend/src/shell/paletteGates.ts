import type { LayoutState } from "@/stores/layout";

type GateState = Pick<LayoutState, "loaded" | "spaceOrder" | "currentSpaceId" | "spaces" | "panes">;

/** Per call, what the layout must hold for the daemon not to refuse it. */
const gates: Readonly<Record<string, (s: GateState) => boolean>> = {
  // "The last space stays" (space.remove's refusal).
  "space.remove": (s) => s.spaceOrder.length >= 2,
  // The focused pane needs a tab to split off and one to keep ("has one tab: nothing to split off").
  "tab.move --edge right": (s) => (s.panes[s.spaces[s.currentSpaceId]?.focus ?? ""]?.tabIds.length ?? 0) >= 2,
};

/**
 * Whether the layout lets the palette list this command (keys/bindings inPalette): the daemon
 * refuses Remove Space on the last space and Split Pane on a pane with one tab, so the palette
 * does not offer them there. Before the layout has loaded nothing is hidden (it is not known).
 */
export function layoutAllows(call: string, s: GateState): boolean {
  const gate = gates[call];
  return !gate || !s.loaded || gate(s);
}

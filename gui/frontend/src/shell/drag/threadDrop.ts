/**
 * Dropping a sidebar row's thread on the pane grid: one `thread.open` with the place, so the drop cannot
 * stop halfway. The middle of a pane opens it in that pane, a place in a strip at that index, a pane's
 * edge in a new pane there (`--split`, `--edge`), and the grid's outer edge in a new pane on that edge
 * (`--outer`). A thread whose tab is open in the space drags as that tab (ShellDnd), so this only
 * ever opens one.
 */
import { commandCall, type CommandCall } from "@/api/commandCall";
import type { DropTarget } from "./targets";

/** The thread.open of a drop of thread on target. */
export function threadDropCommand(thread: string, target: DropTarget): CommandCall<"thread.open"> {
  const id = thread;
  const focus = "true";
  switch (target.kind) {
    case "pane":
      return commandCall("thread.open", { id, focus, pane: target.pane });
    case "strip":
      // The target's index counts the strip without the new tab, as thread.open's does.
      return commandCall("thread.open", { id, focus, pane: target.pane, index: String(target.index) });
    case "edge":
      return commandCall("thread.open", { id, focus, split: target.pane, edge: target.edge });
    case "outer":
      return commandCall("thread.open", { id, focus, outer: target.edge });
  }
}

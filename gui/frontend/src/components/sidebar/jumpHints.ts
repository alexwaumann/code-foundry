import { useMemo } from "react";
import { jumpDigits, jumpOrder, type ShellRow } from "@/lib/shellSections";
import { useJumpHintsOn } from "@/keys/jumpHold";

/**
 * cmd+1..9's numbers on the sidebar while cmd is held alone (keys/jumpHold.ts, JumpHint.tsx;
 * docs/notes/sidebar-jump-numbers.md): which row shows which number, and what the number hides.
 */

/**
 * A row's part that the number takes the place of (line 1's status, time or ask): hidden, not
 * removed, while its row (`group/row`) carries `data-jump`, so nothing on the row moves.
 */
export const HIDDEN_UNDER_JUMP = "group-data-[jump]/row:invisible";

/**
 * The numbers for the rows drawn, by thread id, while they show; null otherwise. `rows` are the
 * rows as drawn (listRows.ts), `rail` the collapsed rail's (lib/shellSections.ts jumpOrder): the
 * order cmd+1..9 jump in.
 */
export function useJumpDigits(rows: readonly ShellRow[], rail = false): ReadonlyMap<string, number> | null {
  const on = useJumpHintsOn();
  return useMemo(() => (on ? jumpDigits(jumpOrder(rows, rail)) : null), [on, rows, rail]);
}

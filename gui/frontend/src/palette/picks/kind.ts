import type { UiContextView } from "@/api/command";
import type { PickerRow } from "@/lib/pickerItems";

/**
 * What the palette picks for an arg that names what a command acts on (ArgSpec.pick), where
 * nothing in front names it: the kind's rows, from the window's own stores, and the context that
 * the one picked puts in place of what is in front, in which the command then runs as it does
 * from that one's page. A kind is a file of this folder, named in index.ts.
 */
export interface PickKind {
  /** What the pick's field says when it is empty: "Search projects…". */
  placeholder: string;
  /** Whether `ctx` names one of the kind, so that the command runs on it without a pick. */
  inFront: (ctx: UiContextView) => boolean;
  /** The context of a command run on `id`, as its page runs it. */
  context: (id: string) => UiContextView;
  /** The ones to pick from, as the window has them now: none before its list has come. */
  rows: () => PickerRow[];
}

/** A row of a pick with only a name and its muted text. */
export function pickRow(id: string, name: string, detail: string): PickerRow {
  return { id, name, detail, icon: "", group: "", disabled: "" };
}

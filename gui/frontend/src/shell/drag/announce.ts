/**
 * What a screen reader hears while a tab or pane is dragged (dnd-kit's live region): what was
 * picked up, each new target, and what the drop did. Panes are named by their active tab.
 * See docs/notes/shell-14-drag.md.
 */
import type { DragSource, DropTarget } from "./targets";

/** The names the texts need: a tab's title, and a pane's (its active tab's title) with its tab count. */
export interface DragNames {
  tab: (id: string) => string;
  pane: (id: string) => string;
  tabCount: (pane: string) => number;
  /** A sidebar thread's name. */
  thread: (id: string) => string;
}

const EDGE_SIDE = {
  left: "left",
  right: "right",
  top: "top",
  bottom: "bottom",
} as const;

export function sourceText(source: DragSource, names: DragNames): string {
  if (source.kind === "tab") return `Tab ${names.tab(source.tab)}`;
  if (source.kind === "thread") return `Thread ${names.thread(source.thread)}`;
  const n = names.tabCount(source.pane);
  return `The pane of ${names.pane(source.pane)}${n > 1 ? ` (${String(n)} tabs)` : ""}`;
}

/** Where the drop would land, as a phrase ("position 2 of 3 in the pane of Diff"). */
export function targetText(source: DragSource, target: DropTarget, names: DragNames): string {
  switch (target.kind) {
    case "strip": {
      const own = source.kind === "tab" && source.pane === target.pane;
      const count = names.tabCount(target.pane) + (own ? 0 : 1);
      const at = own ? Math.min(target.index + 1, count) : target.index + 1;
      return `position ${String(at)} of ${String(count)} in the pane of ${names.pane(target.pane)}`;
    }
    case "pane":
      return `the pane of ${names.pane(target.pane)}`;
    case "edge":
      return `the ${EDGE_SIDE[target.edge]} edge of the pane of ${names.pane(target.pane)}`;
    case "outer":
      return `the ${EDGE_SIDE[target.edge]} edge of the whole pane area`;
  }
}

export function pickedUpText(source: DragSource, names: DragNames): string {
  return `Picked up ${lower(sourceText(source, names))}. Move it over a strip or an edge and release to drop it there, or press Escape to cancel.`;
}

/** `effect`: what letting go does, when the place does not say (Threads open as Panes or Single: shell/drag/modeDrop.ts). */
export function overText(source: DragSource, target: DropTarget | null, names: DragNames, effect = ""): string {
  const what = sourceText(source, names);
  return target ? `${what} is over ${targetText(source, target, names)}${effect ? `; ${effect}` : ""}.` : `${what} is over no place to drop.`;
}

/** `effect`: what the drop did, when the place does not say (overText's). */
export function droppedText(source: DragSource, target: DropTarget | null, names: DragNames, effect = ""): string {
  const what = sourceText(source, names);
  if (!target) return source.kind === "thread" ? `${what} was not opened.` : `${what} was put back.`;
  return `${what} was dropped on ${targetText(source, target, names)}${effect ? `; ${effect}` : ""}.`;
}

export function cancelledText(source: DragSource, names: DragNames): string {
  return `Moving ${lower(sourceText(source, names))} was canceled.`;
}

function lower(s: string): string {
  if (s.startsWith("Thread ")) return `thread ${s.slice(7)}`;
  return s.startsWith("The ") ? `the ${s.slice(4)}` : s.startsWith("Tab ") ? `tab ${s.slice(4)}` : s;
}

/** The sidebar's selection as one dragged thing: "3 threads (Fix login and 2 more)". */
export function groupText(ids: readonly string[], names: DragNames): string {
  const first = ids[0] ?? "";
  return `${String(ids.length)} threads (${names.thread(first)} and ${String(ids.length - 1)} more)`;
}

/**
 * A dragged selection picked up: the places that take it. The grid only under Threads open as
 * Tabs (`grid`; shell/drag/groupDrop.ts groupDropsInGrid).
 */
export function groupPickedUpText(what: string, grid: boolean): string {
  const places = grid ? "a pane, a strip, an edge, a space tab or the Archived or Snoozed header" : "a space tab or the Archived or Snoozed header";
  return `Picked up ${what}. Move them over ${places} and release to drop them there, or press Escape to cancel.`;
}

/** What a drop on a sidebar header does, as a phrase: over it, and once dropped. */
export const HEADER_DROP = {
  archived: { label: "the Archived header", over: (them: string) => `dropping archives ${them}`, done: "archived" },
  snoozed: { label: "the Snoozed header", over: (them: string) => `dropping saves ${them} for later`, done: "saved for later" },
} as const;

/** Over a header whose drop acts on `count` of the dragged threads. */
export function headerOverText(what: string, section: keyof typeof HEADER_DROP, count: number): string {
  const h = HEADER_DROP[section];
  return `${what} is over ${h.label}; ${h.over(count === 1 ? "it" : `${String(count)} threads`)}.`;
}

/** Dropped on a header. */
export function headerDroppedText(what: string, section: keyof typeof HEADER_DROP): string {
  return `${what} was dropped on ${HEADER_DROP[section].label} and ${HEADER_DROP[section].done}.`;
}

/** The instructions a draggable's aria-describedby reads. */
export const DRAG_INSTRUCTIONS =
  "To move this tab, drag it to another place in a strip, onto another pane, or onto an edge of a pane or of the whole pane area to split it off. Escape cancels a drag. A whole pane drags by the empty part of its strip. A sidebar thread also drops on a space tab, and on the Archived or Snoozed header to archive it or save it for later; a selected thread drags the whole selection.";

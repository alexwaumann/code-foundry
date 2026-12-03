/**
 * The thread the window shows next when the user closes the last thread open in a space
 * (docs/notes/next-thread-after-close.md; the spec is docs/notes/shell-model.md, "Closing the last
 * thread"). The daemon puts it in the closed thread's place; this picks it, from the sidebar as it is
 * drawn at the moment of the close:
 *
 * 1. a thread under **Needs you** (the same set and scope the section and cmd+shift+a use), the one
 *    that has waited longest first;
 * 2. else a **finished thread the user has not read** (the sidebar's "done" band, pinned ones too),
 *    newest first;
 * 3. else the **Active** row below the closed thread, else the row above.
 *
 * Only threads of the closing space count: one of another space is skipped even when Needs you shows
 * every space (the window does not switch spaces for a close). Never one of the threads being closed
 * or put away, a child thread (not in the sidebar), a snoozed or archived one, or a draft (not a thread).
 * Pure, over the sidebar's own inputs (lib/shellSections.ts).
 */
import { isSnoozed } from "./snooze";
import { buildShellSections, needsList, shellThreadOrder, type ShellListOptions, type ShellListThread } from "./shellSections";

export interface NextThreadInput {
  /** Every thread as the sidebar reads them (stores/shellList.ts getShellListThreads). */
  threads: readonly ShellListThread[];
  /** The sidebar's options; `currentSpaceId` is the closing space. */
  opts: ShellListOptions;
  /** The threads being closed or put away now. */
  closing: readonly string[];
  /** The closed thread whose place the next one takes: rule 3 reads its row. */
  anchor: string;
}

/** The thread to show next, or null when there is none (the New thread composer then shows). */
export function pickNextThread({ threads, opts, closing, anchor }: NextThreadInput): string | null {
  const byId = new Map(threads.map((t) => [t.id, t]));
  const ok = (id: string): boolean => {
    const t = byId.get(id);
    return t !== undefined && !closing.includes(id) && t.spaceId === opts.currentSpaceId && t.hidden !== true && t.archivedAtMs === null && !isSnoozed(t);
  };
  // 1. Needs you, the oldest ask first (the section lists the most recent first); unknown times last.
  const needs = needsList(threads, opts).ids.filter(ok);
  const asked = (id: string) => byId.get(id)?.statusChangedAtMs ?? null;
  const oldest = [...needs].sort((a, b) => (asked(a) ?? Infinity) - (asked(b) ?? Infinity) || 0)[0];
  if (oldest !== undefined) return oldest;
  // 2. A finished turn the user has not read, newest first, pinned or not (equal times: newest created first, as the band).
  const done = [...threads].reverse().filter((t) => t.group === "done" && ok(t.id)).sort((a, b) => (b.statusChangedAtMs ?? 0) - (a.statusChangedAtMs ?? 0));
  if (done[0]) return done[0].id;
  // 3. The Active row below the closed one as drawn (the whole list, nothing collapsed), else above.
  const open = { ...opts, needsCollapsed: false, activeCollapsed: false, workingCollapsed: false, snoozedCollapsed: false, archivedCollapsed: false };
  const active = buildShellSections(threads, open).main.flatMap((r) => (r.kind === "thread" && r.section !== "needs" ? [r.threadId] : []));
  const order = shellThreadOrder(threads, open);
  const at = order.indexOf(anchor);
  const pos = (id: string) => order.indexOf(id);
  const candidates = active.filter(ok);
  if (at < 0) return candidates[0] ?? null;
  return candidates.find((id) => pos(id) > at) ?? candidates.filter((id) => pos(id) < at).at(-1) ?? null;
}

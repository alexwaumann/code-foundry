/**
 * An archive's undo (internal/store/thread/archive_undo.go): a part for each thread the call
 * archived, the live threads below one included, put back by thread.archive --archived=false
 * while the thread is still archived as the call left it, with its pin and its time or save for
 * later (internal/command/commands_thread_archive_undo.go). A stopped turn does not come back,
 * so it is compensating, and its words say so.
 */
import type { UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import type { InvokeOut } from "../gitops";
import { undoPrincipal } from "../undoCaller";
import type { MockThread, World } from "../world";
import { msgOf, unarchive } from "./lifecycleBackend";
import { archiveInterrupts, midTurn } from "./lifecycleWords";

/** What a thread was before the archive, of what its undo puts back. */
interface Before {
  id: string;
  pinned: boolean;
  snoozedUntil: Date | null;
  savedAt: Date | null;
}

/** What an archive of ids is about to change: the live threads among them, the ones below them, and the words of its undo. */
export interface ArchiveShot {
  threads: Before[];
  label: string;
  loses: string;
}

const named = (s: MockThread) => `“${s.name || s.id}”`;
const plural = (n: number, what: string) => `${String(n)} ${what}${n === 1 ? "" : "s"}`;

/** archiveUndoPlan and the parts' before, read before the call; under: the root's name for an archive of the threads below one. */
export function archiveShot(w: World, ids: readonly string[], under = ""): ArchiveShot {
  const roots = ids.map((id) => w.threads.get(id)).filter((s) => s !== undefined);
  const seen = new Set(roots.map((s) => s.id));
  const workers: MockThread[] = [];
  for (const r of roots) {
    for (const c of w.archiveCascade(r.id)) {
      if (seen.has(c.id) || c.archivedAt !== null) continue;
      seen.add(c.id);
      workers.push(c);
    }
  }
  const all = [...roots, ...workers];
  let label: string;
  if (under) label = `Archived ${plural(roots.length, "thread")} under “${under}”`;
  else if (roots.length === 1 && roots[0]) label = `Archived ${named(roots[0])}${workers.length === 0 ? "" : workers.length === 1 ? " and its worker thread" : ` and its ${String(workers.length)} worker threads`}`;
  else label = `Archived ${plural(roots.length, "thread")}`;
  return {
    threads: all.filter((s) => s.archivedAt === null).map((s) => ({ id: s.id, pinned: s.pinned, snoozedUntil: s.snoozedUntil, savedAt: s.savedAt })),
    label,
    loses: archiveLoses(w, all),
  };
}

/** archiveLoses: a turn that archiving cuts off, else the background work it stops. */
function archiveLoses(w: World, all: readonly MockThread[]): string {
  let background = 0;
  for (const s of all) {
    if (s.archivedAt !== null) continue;
    const t = msgOf(w, s);
    if (midTurn(t) !== "") return "Claude was stopped";
    if (archiveInterrupts(t).why !== "") background++;
  }
  if (background === 0) return "";
  return background === 1 ? "Its background work was stopped" : `The background work of ${String(background)} threads was stopped`;
}

/** out with the undo of what the archive shot before did: a part for each thread it archived. */
export function withArchiveUndo(w: World, ctx: UiContext | undefined, command: string, shot: ArchiveShot, out: InvokeOut, label = shot.label, loses = shot.loses): InvokeOut {
  const parts = shot.threads.flatMap((b) => {
    const at = w.threads.get(b.id)?.archivedAt;
    return at ? [{ ...b, at: at.getTime() }] : [];
  });
  if (parts.length === 0) return out;
  const undoJson = w.undos.record(
    undoPrincipal(ctx),
    command,
    label,
    () => {
      const done: string[] = [], refused: { part: string; code: string; error: string }[] = [];
      for (const p of parts) {
        const s = w.threads.get(p.id);
        if (!s) refused.push({ part: p.id, code: "not-found", error: "the thread was removed since" });
        else if (s.archivedAt === null) done.push(p.id);
        else if (s.archivedAt.getTime() !== p.at) refused.push({ part: p.id, code: "changed", error: "it was archived again since" });
        else {
          unarchive(s);
          s.pinned = p.pinned;
          if (s.snoozedUntil === null && s.savedAt === null) {
            s.snoozedUntil = p.snoozedUntil;
            s.savedAt = p.savedAt;
          }
          w.publishThread(s);
          done.push(p.id);
        }
      }
      return Promise.resolve({ done, refused });
    },
    { class: "compensating", ...(loses && { loses }) },
  );
  return undoJson ? { ...out, undoJson } : out;
}

/**
 * The undo of a snooze, a save for later, an unsnooze and a pin (internal/store/thread/snooze_undo.go):
 * a part for each thread whose pin or reminder the call changed, put back while the thread still
 * has what the call left; a time that passed meanwhile wakes it at once. One that unarchived a
 * thread leaves it so, says so, and is compensating (internal/command/commands_thread_snooze_undo.go).
 */
import type { UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import { ThreadStatus } from "../../src/gen/codefoundry/v1/thread_lifecycle_pb";
import type { InvokeOut } from "../gitops";
import { undoPrincipal } from "../undoCaller";
import type { MockThread, World } from "../world";
import { formatSnoozeTime } from "./lifecycleWords";

/** What a thread had before the call, or after it, of what its undo puts back. */
interface Kept {
  pinned: boolean;
  snoozedUntil: Date | null;
  savedAt: Date | null;
  snoozeEvent: MockThread["snoozeEvent"];
  autoSaved: MockThread["autoSaved"];
}

/** What a call on ids is about to change: each thread as it was, archived and woken or not. */
export type RemindedShot = (Kept & { id: string; archived: boolean; woke: boolean })[];

const kept = (s: MockThread): Kept => ({ pinned: s.pinned, snoozedUntil: s.snoozedUntil, savedAt: s.savedAt, snoozeEvent: s.snoozeEvent, autoSaved: s.autoSaved });
const woken = (s: MockThread) => s.statusReason === "snooze ended";

/** The threads of ids as they are, read before the call. */
export function remindedShot(w: World, ids: readonly string[]): RemindedShot {
  return ids.flatMap((id) => {
    const s = w.threads.get(id);
    return s ? [{ id, ...kept(s), archived: s.archivedAt !== null, woke: woken(s) }] : [];
  });
}

const sameTime = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);

/** sameReminder: the same time, save, auto-tidy mark and event. */
function sameReminder(a: Kept, b: Kept): boolean {
  const ea = a.snoozeEvent, eb = b.snoozeEvent;
  return sameTime(a.snoozedUntil, b.snoozedUntil) && sameTime(a.savedAt, b.savedAt) && (a.autoSaved?.afterMs ?? 0) === (b.autoSaved?.afterMs ?? 0) &&
    (ea === null) === (eb === null) && (ea === null || (ea.target === eb?.target && ea.condition === eb.condition));
}

/** StandsReminded's moved-on words for s, which has neither what the call left nor what it found. */
function movedWhy(s: MockThread, after: Kept): string {
  const now = kept(s);
  if (!sameReminder(now, after)) {
    if (now.snoozedUntil === null && now.savedAt === null) return woken(s) ? "it woke since" : "it was unsnoozed since";
    if (now.snoozedUntil === null && now.snoozeEvent === null) return "it was saved for later since";
    return "it was snoozed again since";
  }
  return s.pinned ? "it was pinned since" : "it was unpinned since";
}

const named = (s: { name: string; id: string }) => `“${s.name || s.id}”`;

/** snoozeUndoPlan's words, read after the call: what the first thread it changed has now. */
export function snoozeLabel(w: World, shot: RemindedShot, unsnooze: boolean): string {
  const first = w.threads.get(shot[0]?.id ?? "");
  const who = shot.length > 1 ? `${String(shot.length)} threads` : first ? named(first) : "";
  if (unsnooze) return `Unsnoozed ${who}`;
  if (first?.snoozeEvent) return `Snoozed ${who} until ${first.snoozeEvent.waitingFor}`;
  if (first?.snoozedUntil) return `Snoozed ${who} until ${formatSnoozeTime(first.snoozedUntil, new Date())}`;
  return `Saved ${who} for later`;
}

/** pinUndoPlan's words, from the thread before the pin. */
export function pinLabel(w: World, shot: RemindedShot, pinned: boolean): string {
  const b = shot[0];
  const s = w.threads.get(b?.id ?? "");
  const who = s ? named(s) : "";
  if (!pinned) return `Unpinned ${who}`;
  if (b?.archived) return `Pinned and unarchived ${who}`;
  if (b && (b.snoozedUntil !== null || b.savedAt !== null)) return `Pinned and unsnoozed ${who}`;
  return `Pinned ${who}`;
}

/** unarchivedLoses: that a thread the call unarchived stays so. */
function unarchivedLoses(shot: RemindedShot): string {
  const archived = shot.filter((b) => b.archived).length;
  if (archived === 0) return "";
  if (shot.length === 1) return "It stays unarchived";
  return archived === 1 ? "The archived thread stays unarchived" : `The ${String(archived)} archived threads stay unarchived`;
}

/** out with the undo of what the call shot before did: a part for each thread whose pin or reminder changed. */
export function withRemindedUndo(w: World, ctx: UiContext | undefined, command: string, shot: RemindedShot, out: InvokeOut, label: string): InvokeOut {
  const parts = shot.flatMap((b) => {
    const s = w.threads.get(b.id);
    if (!s) return [];
    const after = kept(s);
    const unarchived = b.archived && s.archivedAt === null;
    return unarchived || after.pinned !== b.pinned || !sameReminder(after, b) ? [{ before: b, after, woke: b.woke && !woken(s) }] : [];
  });
  if (parts.length === 0) return out;
  const loses = unarchivedLoses(shot.filter((b) => parts.some((p) => p.before.id === b.id)));
  const undoJson = w.undos.record(
    undoPrincipal(ctx),
    command,
    label,
    () => {
      const done: string[] = [], refused: { part: string; code: string; error: string }[] = [];
      for (const { before: b, after, woke } of parts) {
        const s = w.threads.get(b.id);
        const now = s && kept(s);
        if (!s || !now) refused.push({ part: b.id, code: "not-found", error: "the thread was removed since" });
        else if (s.archivedAt !== null) refused.push({ part: b.id, code: "changed", error: "it was archived since" });
        else if (now.pinned === after.pinned && sameReminder(now, after)) {
          Object.assign(s, { pinned: b.pinned, snoozedUntil: b.snoozedUntil, savedAt: b.savedAt, snoozeEvent: b.snoozeEvent, autoSaved: b.autoSaved });
          if (woke) w.setStatus(s, ThreadStatus.NEEDS_ATTENTION, "snooze ended");
          w.publishThread(s);
          // A time that passed meanwhile wakes it at once, as it would have.
          if (b.snoozedUntil && b.snoozedUntil.getTime() <= Date.now()) w.wakeThread(s.id);
          done.push(b.id);
        } else if (now.pinned === b.pinned && sameReminder(now, b)) done.push(b.id);
        else refused.push({ part: b.id, code: "changed", error: movedWhy(s, after) });
      }
      return Promise.resolve({ done, refused });
    },
    loses ? { class: "compensating", loses } : {},
  );
  return undoJson ? { ...out, undoJson } : out;
}

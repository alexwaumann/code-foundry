import type { EmberBoardView } from "@/ember/api/ember";
import type { EmberFollowUpProposalView, EmberFollowUpView } from "@/ember/api/emberFollowUps";
import { followUpStatus, nextFollowUps } from "@/ember/lib/emberFollowUps";
import { addDays, dayOf, formatClock, formatDay, sameDay, snoozeTimeShort } from "@/lib/snooze";

/** A project’s first upcoming slot determines its position. Rows within a
 * group keep their input order, including ties and reverse-ordered history. */
export function groupAgenda(items: readonly EmberFollowUpView[], key: (f: EmberFollowUpView) => string | number, limit: number) {
  const groups = new Map<string | number, EmberFollowUpView[]>();
  for (const item of items) {
    const id = key(item);
    const group = groups.get(id);
    if (group) group.push(item);
    else groups.set(id, [item]);
  }
  // Page after grouping so counts stay accurate and loading more never
  // inserts earlier projects above the reader’s position.
  const page = [];
  for (const [id, rows] of groups) {
    if (limit <= 0) break;
    page.push({ id, rows: rows.slice(0, limit), total: rows.length });
    limit -= rows.length;
  }
  return page;
}

export function agendaItems(board: EmberBoardView, now: number) {
  const items = board.followUps ?? [];
  const scheduled = nextFollowUps(board);
  const attention = items.filter((f) => f.state === "needs" || f.state === "missed").sort((a, b) => a.updatedAtMs - b.updatedAtMs);
  const running = items.filter((f) => f.state === "running").sort((a, b) => a.atMs - b.atMs);
  const history = items.filter((f) => f.state === "delivered" || f.state === "canceled").sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  const recent = history.filter((f) => followUpStatus(f, now) === "delivered");
  const projects = new Set(scheduled.map((f) => f.project).filter(Boolean)).size;
  return { scheduled, projects, attention, running, recent, history };
}

const zone = new Intl.DateTimeFormat("en-US", { timeZoneName: "short" });
const region = new Intl.DateTimeFormat("en-US", { timeZoneName: "longGeneric" });

export function timeZone(ms: number, generic = false) {
  const format = generic ? region : zone;
  return format.formatToParts(ms).find((part) => part.type === "timeZoneName")?.value ?? format.resolvedOptions().timeZone;
}

export function relativeDay(ms: number, now: number) {
  const day = dayOf(ms);
  const today = dayOf(now);
  if (sameDay(day, today)) return "Today";
  if (sameDay(day, addDays(today, 1))) return "Tomorrow";
  return "";
}

export function projectTime(ms: number, now: number) {
  const compact = snoozeTimeShort(ms, now).replace(":00 ", " ");
  return relativeDay(ms, now) === "Today" ? `Today · ${compact}` : compact;
}

/** Keep sub-minute precision when it matters for a proposed change. */
export function clockTime(ms: number) {
  const time = formatClock(ms);
  if (ms % 60_000 === 0) return time;
  const seconds = new Date(ms).toISOString().slice(16, ms % 1000 === 0 ? 19 : 23);
  return time.replace(" ", `${seconds} `);
}

export function stamp(ms: number, now: number, exact = false) {
  return `${formatDay(dayOf(ms), now)} · ${exact ? clockTime(ms) : formatClock(ms)} ${timeZone(ms)}`;
}

/** datetime-local is a wall clock. Never silently normalize Feb 30 or a
 * nonexistent hour during the spring clock change to a different slot. */
export function localMinute(ms: number) {
  const date = new Date(ms);
  return new Date(ms - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function parseLocalMinute(value: string): number | null {
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) && localMinute(ms) === value ? ms : null;
}

export function moveProblem(time: number | null, original: number, now = Date.now()) {
  if (time === null) return "Enter a valid local date and time.";
  if (time <= now) return "Choose a time in the future.";
  // Date picks the earlier instant during a fall-back. If another instant
  // has the exact same clock, require a different slot or an explicit zone.
  const shift = new Date(time + 86_400_000).getTimezoneOffset() - new Date(time).getTimezoneOffset();
  if (shift > 0 && localMinute(time + shift * 60_000) === localMinute(time)) {
    return "That local time occurs twice. Choose another time or tell Ember which offset to use.";
  }
  return time === original ? "Choose a different time." : "";
}

/** Approval is atomic. Even one expired time or changed target invalidates
 * the whole preview. The daemon checks the immutable proposal again on use. */
export function proposalProblem(proposal: EmberFollowUpProposalView, board: EmberBoardView, now: number): string {
  if (!proposal.changes.length) return "This proposal has no changes.";
  for (const change of proposal.changes) {
    if (change.action !== "cancel" && (change.atMs === null || change.atMs <= now)) {
      return "The proposed time has passed or is missing. Ask Ember for a new time.";
    }
    if (change.action === "create") continue;
    const target = board.followUps?.find((f) => f.id === change.id);
    if (!target || target.revision !== change.revision || target.atMs !== change.previousAtMs ||
        !(target.state === "scheduled" || target.state === "missed" || (target.state === "needs" && change.action === "cancel")) ||
        target.requestId !== change.requestId || target.title !== change.title || target.project !== change.project || target.instruction !== change.instruction) {
      return "A follow-up has changed since this proposal. Ask Ember for an updated proposal.";
    }
    if (target.state === "scheduled" && target.atMs <= now) return "A follow-up is already due. Ask Ember for an updated proposal.";
  }
  return "";
}

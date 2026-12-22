/**
 * Ember's sparks (docs/notes/ember-flame.md): one for each thread its board counts as
 * working or as waiting on the user, by the board's own rules (lib/ember threadsWorking,
 * threadsWaiting), what changed from one snapshot to the next, and the places they take
 * beside Ember. Pure.
 */
import type { EmberBoardView, EmberTaskView } from "@/api/ember";
import { threadNames, threadsWaiting, threadsWorking, workerMeta, workerWords, type BoardThread } from "./ember";

export interface SparkThread {
  id: string;
  name: string;
  /** What it is doing, as its row on the board says it. */
  doing: string;
  /** It waits on the user's answer. */
  asks: boolean;
}

export interface BoardSparks {
  /** Those that ask first, then the board's order. */
  threads: readonly SparkThread[];
  /** Threads the board counts but does not name (past ten of a team), and how many of them ask. */
  unnamed: number;
  unnamedAsks: number;
}

const NO_TASKS: readonly EmberTaskView[] = [];

export function boardSparks(tasks: readonly EmberTaskView[]): BoardSparks {
  const waiting = threadsWaiting(tasks);
  const working = threadsWorking(tasks);
  const names = threadNames(tasks);
  const spark = (asks: boolean) => ([id, { thread, task }]: [string, BoardThread]): SparkThread =>
    ({ id, name: thread.name || task.title || id, doing: workerMeta(thread, task.state === "doing", names).text, asks });
  return {
    threads: [
      ...Array.from(waiting.listed, spark(true)),
      ...Array.from(working.listed, spark(false)).filter((s) => !waiting.listed.has(s.id)),
    ],
    unnamed: waiting.unlisted + working.unlisted,
    unnamedAsks: waiting.unlisted,
  };
}

// ---------- what changed ----------

/** The board as the store has it at one moment. */
export interface BoardMoment {
  board: EmberBoardView | null;
  error: string | null;
  /** Which run of the board's stream it came on (stores/ember). */
  run?: number;
}

export interface SparkNews {
  /** Threads that began, and those that stopped working (`glad`: it finished what it was on). */
  started: readonly string[];
  ended: readonly { id: string; glad: boolean }[];
  /** Threads that began to wait on the user. */
  asked: readonly string[];
  /** How many of the threads without a name began and stopped. */
  startedUnnamed: number;
  endedUnnamed: number;
}

/**
 * What happened between two snapshots; null when the second one only says how things are:
 * the first, one after a reconnect, a reset, a new epoch or another resident.
 */
export function sparkNews(before: BoardMoment, now: BoardMoment): SparkNews | null {
  const a = before.board;
  const b = now.board;
  if (before.error || now.error || before.run !== now.run || !a?.status.enabled || !b?.status.enabled ||
    a.status.threadId !== b.status.threadId || a.status.epoch !== b.status.epoch || a.resetId !== b.resetId) return null;
  const was = boardSparks(a.tasks);
  const is = boardSparks(b.tasks);
  const old = new Map(was.threads.map((s) => [s.id, s]));
  const live = new Set(is.threads.map((s) => s.id));
  const came = is.threads.filter((s) => !old.has(s.id));
  const went = was.threads.filter((s) => !live.has(s.id));
  // A thread the daemon begins or stops to list by name was working all along.
  const more = is.unnamed - was.unnamed;
  const named = Math.min(came.length, Math.max(0, -more));
  const lost = Math.min(went.length, Math.max(0, more));
  return {
    started: came.slice(0, came.length - named).map((s) => s.id),
    ended: went.slice(0, went.length - lost).map((s) => ({ id: s.id, glad: finished(s.id, a.tasks, b.tasks) })),
    asked: is.threads.filter((s) => s.asks && old.get(s.id)?.asks !== true).map((s) => s.id),
    startedUnnamed: Math.max(0, more - lost),
    endedUnnamed: Math.max(0, -more - named),
  };
}

function find(id: string, tasks: readonly EmberTaskView[]): BoardThread | undefined {
  const own = tasks.find((t) => t.thread?.id === id);
  if (own?.thread) return { thread: own.thread, task: own };
  for (const task of tasks) {
    const thread = task.thread?.descendants.find((d) => d.id === id);
    if (thread) return { thread, task };
  }
  return undefined;
}

/** Whether a thread that stopped working did what it was on, rather than failed, was stopped or was put away. */
function finished(id: string, before: readonly EmberTaskView[], now: readonly EmberTaskView[]): boolean {
  const at = find(id, now);
  // A closed task names its team no more. How it closed says how the team ended.
  if (!at) return now.find((t) => t.id === find(id, before)?.task.id)?.state === "done";
  const { thread, task } = at;
  if (task.state === "cancelled" || thread.reportStatus === "failed" || thread.reportStatus === "blocked") return false;
  const words = workerWords(thread);
  if (words.tone === "red" || words.tone === "amber") return false;
  if (task.state === "done") return true;
  return words.text === "Finished" || (words.text === "Idle" && !/^(?:archived|snoozed)/.test(thread.statusReason));
}

// ---------- places ----------

/**
 * Places are numbered as they are taken: right of Ember, left, further right, further
 * left. Ten threads and the "+N" beside them is as many as anyone counts at a glance.
 */
export const MOST_PLACES = 11;
/** Center to center, in pixels: a place is a 24 px target and a little air. */
const APART = 26;
const REACH = 12;

export const sideOf = (place: number): 1 | -1 => place % 2 ? -1 : 1;

/** How far a place's middle is from Ember's, in pixels, beside an Ember this wide. */
export function placeAt(place: number, ember: number): number {
  return sideOf(place) * (Math.round(ember / 2) + 16 + Math.floor(place / 2) * APART);
}

/** The places that fit in the room on either side of Ember's middle, in the order they are taken. */
export function placesIn(room: { left: number; right: number }, ember: number): number[] {
  const out: number[] = [];
  for (let place = 0; place < MOST_PLACES; place++) {
    const x = placeAt(place, ember);
    if ((x < 0 ? room.left : room.right) >= Math.abs(x) + REACH) out.push(place);
  }
  return out;
}

export interface Seating {
  /** Each seated thread's place. */
  seats: ReadonlyMap<string, number>;
  /** Threads without a place, in order. */
  rest: readonly string[];
  /** Where "+N" goes when it is needed: past the outermost spark. Null with no room at all. */
  more: number | null;
}

/**
 * Seat the threads. Whoever has a place that still fits keeps it, and the others take the
 * first free ones. The last place is left for the "+N", so a spark never makes way for it.
 */
export function seat(before: ReadonlyMap<string, number>, ids: readonly string[], places: readonly number[]): Seating {
  const free = new Set(places.slice(0, -1));
  const seats = new Map<string, number>();
  for (const id of ids) {
    const place = before.get(id);
    if (place !== undefined && free.delete(place)) seats.set(id, place);
  }
  const rest: string[] = [];
  for (const id of ids) {
    if (seats.has(id)) continue;
    const [place] = free;
    if (place === undefined) rest.push(id);
    else {
      free.delete(place);
      seats.set(id, place);
    }
  }
  const outermost = Math.max(-1, ...seats.values());
  return { seats, rest, more: places.find((p) => p > outermost) ?? null };
}

export function sparksOf(board: EmberBoardView | null): BoardSparks {
  return boardSparks(board?.status.enabled ? board.tasks : NO_TASKS);
}

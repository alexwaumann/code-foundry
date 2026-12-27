import { describe, expect, it } from "vitest";
import type { EmberBoardView, EmberTaskThreadView, EmberTaskView } from "@/ember/api/ember";
import { EmberWorld } from "@/ember/test/emberBoard";
import { withWorkerNeeds } from "@/test/needs";
import { waitingThreads, workingThreads } from "./ember";
import { boardSparks, MOST_PLACES, placeAt, placesIn, seat, sparkNews, type BoardMoment } from "./emberSparks";

const NOTES = "s-ember-notes";
const LEAD = "s-ember-lead";
const POST = "s-ember-team-post";
const PUT = "s-ember-team-put";

const moment = (world: EmberWorld, over: Partial<BoardMoment> = {}): BoardMoment => ({ board: world.board(), error: null, run: 1, ...over });
/** What the change made of the seeded board. */
function news(change: (world: EmberWorld) => void, prepare: (world: EmberWorld) => void = () => undefined) {
  const world = new EmberWorld();
  prepare(world);
  const before = moment(world);
  change(world);
  return sparkNews(before, moment(world));
}
/** The same board, with one task's thread changed. */
function rethread(board: EmberBoardView, id: string, thread: (th: EmberTaskThreadView) => Partial<EmberTaskThreadView>): EmberBoardView {
  // What it needs follows the new status, as the daemon's would.
  const redo = (th: EmberTaskThreadView): EmberTaskThreadView => {
    const { needs: _needs, needsAnswer: _answer, ...rest } = th;
    return withWorkerNeeds({ ...rest, ...thread(th) });
  };
  return { ...board, tasks: board.tasks.map((t) => (t.thread?.id === id ? { ...t, thread: redo(t.thread) } : t)) };
}

describe("the threads that have a spark", () => {
  it("are those the board counts, teams included, with the board's own words", () => {
    const { threads, unnamed } = boardSparks(new EmberWorld().board().tasks);
    expect(threads.map((t) => [t.id, t.name, t.doing, t.asks])).toEqual([
      [NOTES, "Release notes for 0.20", "Drafting the notes", false],
      [LEAD, "Lead: notes API input validation", "Schema done; handlers in Notes API: validate POST /notes and Notes API: validate PUT /notes/:id", false],
      [POST, "Notes API: validate POST /notes", "Working", false],
      [PUT, "Notes API: validate PUT /notes/:id", "Rejecting unknown fields", false],
    ]);
    expect(unnamed).toBe(0);
  });

  it("put those that ask first", () => {
    const world = new EmberWorld();
    world.status(PUT, "attention", "question: 404 or 422?");
    const { threads } = boardSparks(world.board().tasks);
    expect(threads.map((t) => t.id)).toEqual([PUT, NOTES, LEAD, POST]);
    expect(threads[0]).toMatchObject({ asks: true, doing: "Needs input" });
  });

  it("never disagree with the number, whatever a team leaves unnamed", () => {
    const board = rethread(new EmberWorld().board(), LEAD, (th) => ({ descendantsWorking: 9, descendantsWaiting: 2, descendants: th.descendants }));
    const sparks = boardSparks(board.tasks);
    expect(sparks).toMatchObject({ unnamed: 9, unnamedAsks: 2 });
    expect(sparks.threads.length + sparks.unnamed).toBe(workingThreads(board.tasks) + waitingThreads(board.tasks));
  });

  it("have one spark each, even when a piece's worker is also in its lead's team", () => {
    const board = new EmberWorld().board();
    const lead = board.tasks.find((t) => t.thread?.id === LEAD);
    const post = lead?.thread?.descendants.find((d) => d.id === POST);
    if (!lead?.thread || !post) throw new Error("no lead");
    const piece: EmberTaskView = { ...lead, id: "t-piece", parentId: lead.id, title: "POST", thread: { ...lead.thread, ...post, descendants: [], descendantsWorking: 0, descendantsTotal: 0 } };
    expect(boardSparks([...board.tasks, piece]).threads.filter((t) => t.id === POST)).toHaveLength(1);
  });
});

describe("what is news", () => {
  it("starting, one and several at once", () => {
    const stop = (world: EmberWorld) => { for (const id of [NOTES, POST, PUT]) world.status(id, "attention", "finished"); };
    expect(news((w) => { w.status(POST, "busy", "working"); }, stop)).toMatchObject({ started: [POST], ended: [], asked: [] });
    expect(news((w) => { for (const id of [NOTES, POST, PUT]) w.status(id, "busy", "working"); }, stop)?.started).toEqual([NOTES, POST, PUT]);
  });

  it("asking is not an end, and an answer is not a start", () => {
    const ask = (w: EmberWorld) => { w.status(PUT, "attention", "permission: Bash"); };
    expect(news(ask)).toMatchObject({ started: [], ended: [], asked: [PUT] });
    expect(news((w) => { w.status(PUT, "busy", "working"); }, ask)).toMatchObject({ started: [], ended: [], asked: [] });
    // Another push while it still waits says nothing new.
    expect(news((w) => { w.report(NOTES, "progress", "Halfway"); }, ask)?.asked).toEqual([]);
  });

  it.each([
    ["finished", (w: EmberWorld) => { w.status(PUT, "attention", "finished"); }, true],
    ["finished and already seen", (w: EmberWorld) => { w.status(PUT, "idle", "at prompt"); }, true],
    ["crashed", (w: EmberWorld) => { w.status(PUT, "error", "crashed"); }, false],
    ["was interrupted", (w: EmberWorld) => { w.status(PUT, "error", "interrupted"); }, false],
    ["was put away", (w: EmberWorld) => { w.status(PUT, "idle", "archived"); }, false],
    ["reported that it failed", (w: EmberWorld) => { w.report(PUT, "failed", "No way in"); w.status(PUT, "attention", "finished"); }, false],
    ["saw its task closed as done", (w: EmberWorld) => { w.workers = w.workers.filter((x) => x.id !== PUT); w.task("t-4c5d6e7f", { state: "done" }); }, true],
    ["saw its task cancelled", (w: EmberWorld) => { w.workers = w.workers.filter((x) => x.id !== PUT); w.task("t-4c5d6e7f", { state: "cancelled" }); }, false],
  ])("a thread that %s", (_what, change, glad) => {
    expect(news(change)?.ended.find((e) => e.id === PUT)).toEqual({ id: PUT, glad });
  });

  it("counts the unnamed, and takes no one for new who only got a name", () => {
    const world = new EmberWorld();
    const team = (working: number, listed: number) => moment(world, {
      board: rethread(world.board(), LEAD, (th) => ({ descendantsWorking: working, descendants: th.descendants.slice(0, listed) })),
    });
    // The seeded team is schema (done), post and put.
    expect(sparkNews(team(5, 3), team(7, 3))).toMatchObject({ started: [], startedUnnamed: 2, endedUnnamed: 0 });
    expect(sparkNews(team(7, 3), team(6, 3))).toMatchObject({ ended: [], startedUnnamed: 0, endedUnnamed: 1 });
    expect(sparkNews(team(5, 2), team(5, 3))).toMatchObject({ started: [], startedUnnamed: 0, endedUnnamed: 0 });
    expect(sparkNews(team(5, 3), team(5, 2))).toMatchObject({ ended: [], startedUnnamed: 0, endedUnnamed: 0 });
  });

  it("nothing that only tells how things are", () => {
    const world = new EmberWorld();
    const before = moment(world);
    world.status(PUT, "attention", "finished");
    const now = moment(world);
    expect(sparkNews(before, now)).not.toBeNull();
    const board = now.board;
    if (!board) throw new Error("no board");
    const status = (over: Partial<EmberBoardView["status"]>) => ({ ...now, board: { ...board, status: { ...board.status, ...over } } });
    for (const [a, b] of [
      [{ ...before, board: null }, now],
      [{ ...before, error: "reconnecting" }, now],
      [before, { ...now, error: "reconnecting" }],
      [before, { ...now, run: 2 }],
      [before, { ...now, board: { ...board, resetId: "new-chat" } }],
      [before, status({ epoch: 3 })],
      [before, status({ threadId: "s-other" })],
      [before, status({ enabled: false })],
    ] as const) expect(sparkNews(a, b)).toBeNull();
  });
});

describe("places", () => {
  const wide = { left: 500, right: 500 };

  it("are taken right, left, right, left, a target and some air apart", () => {
    const xs = placesIn(wide, 56).map((p) => placeAt(p, 56));
    expect(xs).toHaveLength(MOST_PLACES);
    expect(xs.slice(0, 4)).toEqual([44, -44, 70, -70]);
    const sorted = [...xs].sort((a, b) => a - b);
    for (const [i, x] of sorted.entries()) if (i) expect(x - (sorted[i - 1] ?? 0)).toBeGreaterThanOrEqual(24);
  });

  it.each([
    [{ left: 500, right: 500 }, MOST_PLACES],
    [{ left: 90, right: 90 }, 4],
    [{ left: 40, right: 90 }, 2],
    [{ left: 60, right: 40 }, 1],
    [{ left: 55, right: 55 }, 0],
  ])("fit the room on each side: %o", (room, many) => {
    const places = placesIn(room, 56);
    expect(places).toHaveLength(many);
    for (const p of places) expect(Math.abs(placeAt(p, 56)) + 12).toBeLessThanOrEqual(placeAt(p, 56) < 0 ? room.left : room.right);
  });

  it("are kept for as long as a thread lives, and the first free one goes to the next", () => {
    const places = placesIn(wide, 56);
    let { seats } = seat(new Map(), ["a", "b", "c"], places);
    expect([...seats]).toEqual([["a", 0], ["b", 1], ["c", 2]]);
    ({ seats } = seat(seats, ["c", "b"], places));
    expect(seats).toEqual(new Map([["b", 1], ["c", 2]]));
    expect(seat(seats, ["d", "e", "b", "c"], places).seats).toEqual(new Map([["b", 1], ["c", 2], ["d", 0], ["e", 3]]));
  });

  it("leave the last one to the number, past the outermost spark", () => {
    const four = [0, 1, 2, 3];
    const full = seat(new Map(), ["a", "b", "c", "d", "e"], four);
    expect(full.seats.size).toBe(3);
    expect(full).toMatchObject({ rest: ["d", "e"], more: 3 });
    // No room for the outer ones: whoever sat there moves in, or into the number.
    const less = seat(full.seats, ["c", "d", "e"], [0, 1]);
    expect(less.seats).toEqual(new Map([["c", 0]]));
    expect(less).toMatchObject({ rest: ["d", "e"], more: 1 });
    expect(seat(full.seats, ["a", "b"], [0])).toMatchObject({ rest: ["a", "b"], more: 0 });
    expect(seat(full.seats, ["a", "b"], [])).toMatchObject({ rest: ["a", "b"], more: null });
  });
});

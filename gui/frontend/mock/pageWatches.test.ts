// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { Code } from "@connectrpc/connect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChangePageWatchesRequestSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import { HOME } from "./filesystem";
import { pageReadRefused } from "./pageReadFailed";
import { changePageWatches, watchPage } from "./pageWatches";
import { World } from "./world";

const stop = { at: new AbortController() };
beforeEach(() => { stop.at = new AbortController(); });
afterEach(() => { stop.at.abort(); vi.useRealTimers(); });

async function open() {
  const world = new World();
  const page = { trusted: true };
  const check = () => { if (!page.trusted) throw new Error("untrusted"); };
  const stream = watchPage(world, "s", resource => {
    if (resource === "pr.merge") throw pageReadRefused("unavailable artifact resource");
    return { path: HOME + "/a.html", view: "v", check };
  }, stop.at.signal);
  const next = async () => ((await stream.next()).value?.values ?? []).map(({ id, dataJson, ...rest }) => ({ id: Number(id), ...rest, ...(dataJson !== undefined && { data: JSON.parse(dataJson) as Record<string, unknown> }) }));
  expect(await next()).toEqual([]);
  const change = (start: [id: number, resource: string, select?: string[], args?: string][], end: number[] = []) => changePageWatches(world, create(ChangePageWatchesRequestSchema, {
    session: "s", end: end.map(BigInt), start: start.map(([id, resource, select = [], argsJson = "{}"]) => ({ id: BigInt(id), resource, argsJson, select })),
  }));
  return { world, page, next, change, stream };
}

it("tells a page in one message what one value changes for all of its watches", async () => {
  const { world: { gh }, next, change } = await open();
  const authored = '{"relation":"authored"}';
  change([[1, "pr.list", [], authored], [2, "pr.list", ["items.title"], authored], [3, "pr.list", ["account.login"], authored]]);
  expect((await next()).map(({ id }) => id)).toEqual([1, 2, 3]);
  const rename = (title: string) => {
    gh.dashboard = { ...gh.dashboard, authored: gh.dashboard.authored.slice(0, 1).map(pr => ({ ...pr, title })) };
    gh.dashboardChanged();
  };
  rename("Renamed");
  const [whole, title, ...others] = await next();
  expect(whole?.data).toMatchObject({ items: [{ title: "Renamed" }] });
  expect(title).toEqual({ id: 2, data: { items: [{ title: "Renamed" }] } });
  expect(others).toEqual([]);
  // One that starts later begins with the value of the others, and one that ended hears nothing.
  change([[4, "pr.list", ["items.title"], authored]], [2]);
  expect(await next()).toEqual([{ ...title, id: 4 }]);
  rename("Again");
  expect((await next()).map(({ id }) => id)).toEqual([1, 4]);
});

it("tells a page in one message what one change is to all of its resources", async () => {
  // A thread is read again when the next tenth of a second begins, and a change is over after pageWait at
  // the latest. The test moves that clock, so a change is under way until the test lets it end.
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const heard = () => new Promise(resolve => { setImmediate(resolve); });
  const nextTenth = () => { vi.advanceTimersByTime(100); };
  const { world, next, change } = await open();
  const thread = [...world.threads.values()].find(t => !t.archivedAt && t.projectId && !t.createdBy);
  if (!thread) throw new Error("no thread");
  const ids = { items: [{ id: thread.id }] };
  const list = (more: object) => JSON.stringify({ thread: [thread.id], ...more });
  change([[1, "thread.list", ["items.id"], list({ archived: "only" })], [2, "thread.list", ["items.archivedAt"], list({})], [3, "usage.get", ["costUsd"]]]);
  const first = new Set<number>();
  while (first.size < 3) for (const { id } of await next()) first.add(id);
  for (let i = 0; i < 3; i++) {
    world.archiveThread(thread.id, true);
    await heard();
    nextTenth();
    expect(await next()).toMatchObject([{ id: 1, data: ids }, { id: 2, data: { items: [{ archivedAt: expect.any(String) as string }] } }]);
    // One that starts now may already have what the next change leaves.
    world.archiveThread(thread.id, false);
    await heard();
    change([[10 + i, "thread.list", ["items.id"], list({ limit: 9 - i })]]);
    nextTenth();
    const restored = await next();
    expect(restored).toMatchObject([{ id: 1, data: { items: [] } }, { id: 2 }, { id: 10 + i, data: ids }]);
    expect((restored[1]?.data as { items?: { archivedAt?: string }[] } | undefined)?.items?.[0]?.archivedAt ?? "").toBe("");
    change([], [10 + i]);
  }
});

it("has the last value beside a failure for all who watch, and none once the thing is gone", async () => {
  const { world, next, change } = await open();
  const project = [...world.projects.values()].find(p => p.git !== false);
  if (!project) throw new Error("no project");
  const args = JSON.stringify({ project: project.id, worktree: project.path });
  const published = () => { world.projectEvents.publish({ event: { case: "projectUpdated", value: world.projectMsg(project) } }); };
  const failing = (why: string) => { project.error = why; published(); };
  const state = { items: [{ state: "current" }] }, path = { items: [{ path: project.path }] };
  change([[1, "worktree.list", ["items.state"], args]]);
  expect(await next()).toEqual([{ id: 1, data: state }]);
  failing("offline");
  expect(await next()).toMatchObject([{ id: 1, code: "unavailable", data: state }]);
  change([[2, "worktree.list", ["items.path"], args]]);
  expect(await next()).toMatchObject([{ id: 2, code: "unavailable", data: path }]);

  world.projects.delete(project.id);
  published();
  expect(await next()).toMatchObject([{ id: 1, code: "not-found", cleared: true }, { id: 2, code: "not-found", cleared: true }]);
  world.projects.set(project.id, project);
  published();
  const [offline] = await next();
  expect(offline).toMatchObject({ id: 1, code: "unavailable", cleared: true });
  expect(offline).not.toHaveProperty("data");
  failing("");
  expect(await next()).toEqual([{ id: 1, data: state }, { id: 2, data: path }]);
});

it("refuses a watch alone, has room for a thousand, and ends with the page", async () => {
  const { world, page, next, change, stream } = await open();
  change([[1, "pr.merge"], [2, "pr.list", ["nope"]], [3, "pr.list"]]);
  const [first, second] = await next();
  expect([first, second]).toEqual([
    { id: 1, refused: true, code: "invalid", error: "unavailable artifact resource" },
    { id: 2, refused: true, code: "invalid", error: 'pr.list has no field "nope" to select' },
  ]);
  change(Array.from({ length: 1000 }, (_, i) => [i + 10, "pr.list"]));
  const values = [...await next(), ...await next()];
  expect(values.filter(v => v.refused)).toMatchObject([{ id: 1009, code: "too-many" }]);
  page.trusted = false;
  world.gh.dashboardChanged();
  await expect(next()).rejects.toThrow("untrusted");
  expect((await stream.next()).done).toBe(true);
  expect(() => change([])).toThrow(expect.objectContaining({ code: Code.NotFound }) as Error);
});

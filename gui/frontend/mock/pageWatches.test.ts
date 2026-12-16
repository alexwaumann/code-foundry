// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { Code } from "@connectrpc/connect";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ChangePageWatchesRequestSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import { HOME } from "./filesystem";
import { pageReadRefused } from "./pageReadFailed";
import { changePageWatches, watchPage } from "./pageWatches";
import { World } from "./world";

const stop = { at: new AbortController() };
beforeEach(() => { stop.at = new AbortController(); });
afterEach(() => { stop.at.abort(); });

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
  change([[1, "pr.dashboard"], [2, "pr.dashboard", ["authored.title"]], [3, "pr.dashboard", ["viewer.login"]]]);
  expect((await next()).map(({ id }) => id)).toEqual([1, 2, 3]);
  const rename = (title: string) => {
    gh.dashboard = { ...gh.dashboard, authored: gh.dashboard.authored.slice(0, 1).map(pr => ({ ...pr, title })) };
    gh.dashboardChanged();
  };
  rename("Renamed");
  const [whole, title, ...others] = await next();
  expect(whole?.data).toMatchObject({ authored: [{ title: "Renamed" }] });
  expect(title).toEqual({ id: 2, data: { authored: [{ title: "Renamed" }] } });
  expect(others).toEqual([]);
  // One that starts later begins with the value of the others, and one that ended hears nothing.
  change([[4, "pr.dashboard", ["authored.title"]]], [2]);
  expect(await next()).toEqual([{ ...title, id: 4 }]);
  rename("Again");
  expect((await next()).map(({ id }) => id)).toEqual([1, 4]);
});

it("refuses a watch alone, has room for a thousand, and ends with the page", async () => {
  const { world, page, next, change, stream } = await open();
  change([[1, "pr.merge"], [2, "pr.dashboard", ["nope"]], [3, "pr.viewer"]]);
  const [first, second] = await next();
  expect([first, second]).toEqual([
    { id: 1, refused: true, code: "invalid", error: "unavailable artifact resource" },
    { id: 2, refused: true, code: "invalid", error: 'pr.dashboard has no field "nope" to select' },
  ]);
  change(Array.from({ length: 1000 }, (_, i) => [i + 10, "pr.viewer"]));
  const values = [...await next(), ...await next()];
  expect(values.filter(v => v.refused)).toMatchObject([{ id: 1009, code: "too-many" }]);
  page.trusted = false;
  world.gh.dashboardChanged();
  await expect(next()).rejects.toThrow("untrusted");
  expect((await stream.next()).done).toBe(true);
  expect(() => change([])).toThrow(expect.objectContaining({ code: Code.NotFound }) as Error);
});

// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { ConnectError } from "@connectrpc/connect";
import { expect, it, onTestFinished, vi } from "vitest";
import { UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { PageCallFailureSchema, PluginInstallPhase } from "../src/gen/codefoundry/v1/plugin_pb";
import type {
  BackdropPart, Notification, Notifications, PluginDetails, PluginEnvironmentList, PluginInstallList, PluginLog, Plugins, SettingSchema, SettingValues, SkillSearchResult, Theme, ThemeContrast, Themes,
} from "../src/pagelib/operations";
import { appReads } from "./appReads";
import { pageResource, watchPageResource } from "./pageResources";
import { World } from "./world";

const caller = { path: "", view: "", check: () => {} };

function reader() {
  const world = new World();
  const stop = new AbortController();
  const query = (resource: string, args: object, select: string[]) => ({ resource, argsJson: JSON.stringify(args), select });
  const read = async <T>(resource: string, args: object = {}, select: string[] = []) => JSON.parse(await pageResource(world, caller, query(resource, args, select), stop.signal)) as T;
  const failure = (resource: string, args: object) => read(resource, args).then(() => "", (err: unknown) => {
    const e = ConnectError.from(err);
    return `${e.findDetails(PageCallFailureSchema)[0]?.code ?? ""}: ${e.rawMessage}`;
  });
  const watch = (resource: string, args: object = {}, select: string[] = []) => {
    const updates = watchPageResource(world, caller, query(resource, args, select), stop.signal);
    return async <T>() => {
      const { value } = await updates.next();
      return (value?.dataJson && !value.error ? JSON.parse(value.dataJson) : value) as T;
    };
  };
  return { world, read, failure, watch, stop };
}

it("answers every read about the app in the declared shape", async () => {
  const { world, read, stop } = reader();
  world.backdrops.import("/pictures/a.png");
  const notification = (await read<Notifications>("notification.list", { closed: 5 })).items[0];
  const args: Record<string, object> = {
    "plugin.get": { name: "hello" }, "plugin.logs": { name: "hello" }, "theme.get": { id: "nord" }, "theme.check": { id: "ocean-dusk" },
    "notification.get": { id: notification?.id }, "backdrop.read": { name: world.backdrops.list()[0]?.name }, "plugin.menu": { repo: "org/repo", number: 7 },
  };
  for (const resource of Object.keys(appReads)) {
    if (resource !== "notification.get" || notification) expect(await read(resource, args[resource]), resource).toBeTypeOf("object");
  }
  expect((await read<BackdropPart>("backdrop.read", args["backdrop.read"])).mime).toBe("image/png");
  stop.abort();
});

it("gives a list and its one item the same record", async () => {
  // A plugin that crashed is always about to start again.
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => { vi.useRealTimers(); });
  const { read, stop } = reader();
  const { items: plugins } = await read<Plugins>("plugin.list");
  for (const p of plugins) expect(await read<PluginDetails>("plugin.get", { name: p.name })).toEqual(p);
  const { themes, dark } = await read<Themes>("theme.list");
  expect(themes.filter((t) => t.selected).map((t) => t.id)).toContain(dark);
  for (const t of themes) expect(await read<Theme>("theme.get", { id: t.id })).toEqual(t);
  stop.abort();
});

it("gives the names of variables, and what a page asks of the settings", async () => {
  const { read, failure, world, watch, stop } = reader();
  const { items: environments } = await read<PluginEnvironmentList>("plugin.environment", { name: "hello" });
  expect(environments).toMatchObject([{ plugin: "hello", variables: ["CF_HELLO"] }]);
  expect(environments[0]).not.toHaveProperty("env");

  const theme = { keys: ["appearance.theme"] };
  expect(await failure("settings.get", { keys: ["nope"] })).toBe('not-found: no setting "nope"');
  expect(await failure("skill.search", { limit: 501 })).toBe("invalid: limit is at most 500");
  // Its next leads through all of it, and no page that the one before does not lead to is given.
  const all = await read<SkillSearchResult>("skill.search", {}), first = await read<SkillSearchResult>("skill.search", { limit: 1 });
  expect(all.next).toBeUndefined();
  expect((await read<SkillSearchResult>("skill.search", { limit: 500, after: first.next })).items).toEqual(all.items.slice(1));
  expect(await failure("skill.search", { kind: "skill", after: (await read<SkillSearchResult>("skill.search", { kind: "plugin", limit: 1 })).next })).toMatch(/^changed: /);
  const { fields } = await read<SettingSchema>("settings.schema", theme);
  expect(fields).toHaveLength(1);
  expect(fields[0]?.options.map((o) => o.value)).toContain("system");
  const next = watch("settings.get", theme);
  const was = world.settings.value("appearance.theme");
  expect(await next<SettingValues>()).toEqual({ items: [{ key: "appearance.theme", value: was }] });
  world.settings.update({ "appearance.theme_dark": "nord" }); // is no news to this watch
  world.settings.update({ "appearance.theme": was === "dark" ? "light" : "dark" });
  expect(await next<SettingValues>()).toEqual({ items: [{ key: "appearance.theme", value: was === "dark" ? "light" : "dark" }] });
  stop.abort();
});

it("gives each setting's value as the JSON its type says", async () => {
  const { read, world, stop } = reader();
  const { fields } = await read<SettingSchema>("settings.schema");
  const values = new Map((await read<SettingValues>("settings.get")).items.map((v) => [v.key, v.value]));
  const kinds: Record<string, string> = { int: "number", bool: "boolean", list: "object" };
  for (const f of fields) {
    for (const v of [values.get(f.key), f.defaultValue]) expect(typeof v, f.key).toBe(kinds[f.type] ?? "string");
    expect([f.min, f.max].every((n) => typeof n === "number"), f.key).toBe(f.type === "int");
    if (f.dependsOn) expect(typeof f.dependsOnValue, f.key).toBe(typeof values.get(f.dependsOn));
  }
  const set = async (value: string) => {
    const out = await world.invoke("settings.set", create(UiContextSchema), { key: "threads.snooze_events", value }, true);
    return JSON.parse(typeof out === "string" ? out : out.resultJson) as unknown;
  };
  expect(await set("review, closed")).toEqual({ key: "threads.snooze_events", value: ["review", "closed"] });
  expect(await set("")).toEqual({ key: "threads.snooze_events", value: [] });
  await expect(set('["review"]')).rejects.toThrow("not as JSON");
  await expect(set("none")).rejects.toThrow("none");
  stop.abort();
});

it("follows an install, a plugin's log and a theme's check", async () => {
  const { world, watch, stop } = reader();
  const installs = watch("plugin.installs", {}, ["items.phase", "items.message"]);
  expect(await installs<PluginInstallList>()).toEqual({ items: [] });
  world.plugins.registry.progress("demo", "demo", "1.0.0", PluginInstallPhase.DOWNLOADING, "from https://me:pa55@example.com/x", 5);
  expect(await installs<PluginInstallList>()).toEqual({ items: [{ phase: "downloading", message: "from https://example.com/x" }] });

  const log = watch("plugin.logs", { name: "hello", limit: 1 }, ["items.seq", "before"]);
  const last = (await log<PluginLog>()).items[0]?.seq ?? 0;
  world.plugins.restart("hello");
  expect((await log<PluginLog>()).items[0]?.seq).toBeGreaterThan(last);

  const check = watch("theme.check", { id: "ocean-dusk" }, ["checked", "version"]);
  const { checked, version } = await check<ThemeContrast>();
  expect(checked).toBe(false);
  world.themes.publishReports([{ $typeName: "codefoundry.v1.ThemeReport", id: "ocean-dusk", version, issues: [], stale: [] }]);
  expect(await check<ThemeContrast>()).toEqual({ checked: true, version });
  stop.abort();
});

it("reads a notification that is shown and one that closed, and the closed ones page by page", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => { vi.useRealTimers(); });
  const { world, read, failure, stop } = reader();
  world.notifications.reset();
  const shown = world.notifications.post({ key: "shown", title: "Shown" });
  const gone = world.notifications.post({ key: "gone", title: "Gone" });
  const older = world.notifications.post({ key: "older", title: "Older" });
  world.notifications.withdraw("older");
  vi.advanceTimersByTime(1000);
  world.notifications.withdraw("gone");
  expect(await read<Notification>("notification.get", { id: shown.id })).toMatchObject({ id: shown.id, status: "shown" });
  expect(await read<Notification>("notification.get", { id: gone.id })).toMatchObject({ id: gone.id, status: "withdrawn" });
  expect(await failure("notification.get", { id: "n-nope" })).toBe('not-found: no notification "n-nope"');

  expect((await read<Notifications>("notification.list")).closed).toBeUndefined();
  const first = (await read<Notifications>("notification.list", { closed: 1 })).closed;
  expect(first).toMatchObject({ items: [{ id: gone.id }], more: true, total: 2 });
  const second = (await read<Notifications>("notification.list", { closed: 1, after: first?.next })).closed;
  expect(second).toEqual({ items: [expect.objectContaining({ id: older.id })], more: false, total: 2 });
  expect(await failure("notification.list", { after: first?.next })).toBe("invalid: after is a page of closed ones: give closed too");
  expect(await failure("notification.list", { closed: 1, after: "nope" })).toBe("invalid: after is not the next of a page of notification.list");
  stop.abort();
});

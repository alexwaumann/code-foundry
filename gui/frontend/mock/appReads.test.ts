// @vitest-environment node
import { ConnectError } from "@connectrpc/connect";
import { expect, it, onTestFinished, vi } from "vitest";
import { PageReadFailureSchema, PluginInstallPhase } from "../src/gen/codefoundry/v1/plugin_pb";
import type {
  BackdropPart, Notifications, PluginDetails, PluginEnvironmentList, PluginInstallList, PluginLog, Plugins, SettingSchema, SettingValues, Theme, ThemeContrast, Themes,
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
    return `${e.findDetails(PageReadFailureSchema)[0]?.code ?? ""}: ${e.rawMessage}`;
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
  const notification = (await read<Notifications>("notification.list", { closed: 5 })).notifications[0];
  const args: Record<string, object> = {
    "plugin.get": { name: "hello" }, "plugin.logs": { name: "hello" }, "theme.get": { id: "nord" }, "theme.check": { id: "ocean-dusk" },
    "notification.get": { id: notification?.id }, "backdrop.read": { name: world.backdrops.list()[0]?.name },
  };
  for (const resource of Object.keys(appReads)) {
    if (resource !== "notification.get" || notification) expect(await read(resource, args[resource]), resource).toBeTypeOf("object");
  }
  expect((await read<BackdropPart>("backdrop.read", args["backdrop.read"])).mimeType).toBe("image/png");
  stop.abort();
});

it("gives a list and its one item the same record", async () => {
  // A plugin that crashed is always about to start again.
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => { vi.useRealTimers(); });
  const { read, stop } = reader();
  const { plugins } = await read<Plugins>("plugin.list");
  for (const p of plugins) expect(await read<PluginDetails>("plugin.get", { name: p.name })).toEqual(p);
  const { themes, dark } = await read<Themes>("theme.list");
  expect(themes.filter((t) => t.selected).map((t) => t.id)).toContain(dark);
  for (const t of themes) expect(await read<Theme>("theme.get", { id: t.id })).toEqual(t);
  stop.abort();
});

it("gives the names of variables, and what a page asks of the settings", async () => {
  const { read, failure, world, watch, stop } = reader();
  const { environments } = await read<PluginEnvironmentList>("plugin.environment", { name: "hello" });
  expect(environments).toMatchObject([{ plugin: "hello", variables: ["CF_HELLO"] }]);
  expect(environments[0]).not.toHaveProperty("env");

  const theme = { keys: ["appearance.theme"] };
  expect(await failure("settings.get", { keys: ["nope"] })).toBe('not-found: no setting "nope"');
  expect(await failure("skill.search", { limit: 501 })).toBe("invalid: limit is at most 500");
  const { fields } = await read<SettingSchema>("settings.schema", theme);
  expect(fields).toHaveLength(1);
  expect(fields[0]?.options.map((o) => o.value)).toContain("system");
  const next = watch("settings.get", theme);
  const was = world.settings.value("appearance.theme");
  expect(await next<SettingValues>()).toEqual({ values: [{ key: "appearance.theme", value: was }] });
  world.settings.update({ "appearance.theme_dark": "nord" }); // is no news to this watch
  world.settings.update({ "appearance.theme": was === "dark" ? "light" : "dark" });
  expect(await next<SettingValues>()).toEqual({ values: [{ key: "appearance.theme", value: was === "dark" ? "light" : "dark" }] });
  stop.abort();
});

it("follows an install, a plugin's log and a theme's check", async () => {
  const { world, watch, stop } = reader();
  const installs = watch("plugin.installs", {}, ["installs.phase", "installs.message"]);
  expect(await installs<PluginInstallList>()).toEqual({ installs: [] });
  world.plugins.registry.progress("demo", "demo", "1.0.0", PluginInstallPhase.DOWNLOADING, "from https://me:pa55@example.com/x", 5);
  expect(await installs<PluginInstallList>()).toEqual({ installs: [{ phase: "PLUGIN_INSTALL_PHASE_DOWNLOADING", message: "from https://example.com/x" }] });

  const log = watch("plugin.logs", { name: "hello", limit: 1 }, ["lines.seq", "earlier"]);
  const last = (await log<PluginLog>()).lines[0]?.seq ?? 0;
  world.plugins.restart("hello");
  expect((await log<PluginLog>()).lines[0]?.seq).toBeGreaterThan(last);

  const check = watch("theme.check", { id: "ocean-dusk" }, ["checked", "version"]);
  const { checked, version } = await check<ThemeContrast>();
  expect(checked).toBe(false);
  world.themes.publishReports([{ $typeName: "codefoundry.v1.ThemeReport", id: "ocean-dusk", version, issues: [], stale: [] }]);
  expect(await check<ThemeContrast>()).toEqual({ checked: true, version });
  stop.abort();
});

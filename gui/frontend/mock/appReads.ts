/**
 * What answers the page reads about the app itself: its settings, themes, notifications, skills,
 * plugins and updates (internal/pageop settings.go, themes.go and the others of that name).
 * pageReads.ts has the rest, and says how an answer becomes a result.
 */
import { create, type DescMessage, type MessageInitShape } from "@bufbuild/protobuf";
import { EventSource } from "../src/gen/codefoundry/v1/events_pb";
import { ListNotificationsResponseSchema } from "../src/gen/codefoundry/v1/notification_pb";
import { BrowsePluginsResponseSchema, ListPluginsResponseSchema, PluginEnvironmentResponseSchema, PluginInstallPhase, PluginLogsResponseSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import { GetSettingsSchemaResponseSchema, ListBackdropsResponseSchema, SettingsSnapshotSchema } from "../src/gen/codefoundry/v1/settings_pb";
import { ListInstalledSkillsResponseSchema, ListSkillRegistriesResponseSchema, SearchSkillsRequestSchema, SearchSkillsResponseSchema, SkillKindSchema, SkillTierSchema } from "../src/gen/codefoundry/v1/skill_pb";
import { GetUpdateStatusResponseSchema } from "../src/gen/codefoundry/v1/update_pb";
import { daemonVersionJson } from "./daemonCommands";
import { CommandError } from "./errors";
import { CAPABILITIES } from "./gen";
import { goQuote } from "./invoke";
import { pageReadFailed, pageReadRefused } from "./pageReadFailed";
import { limited } from "./pageOwnReads";
import { WELCOME_PAGE } from "./pages";
import { REMOVALS } from "./pluginRemovals";
import { parsePublic, publicJson, publicWord } from "./publicValue";
import { groups as settingGroups, PATH as SETTINGS_PATH } from "./settings";
import { versionOf } from "./userThemes";
import type { World } from "./world";

type Json = Record<string, unknown>;
type Args = Record<string, unknown>;

const message = <D extends DescMessage>(schema: D, init: MessageInitShape<D>) => publicJson(schema, init, { alwaysEmitImplicit: true });
const list = (v: unknown) => (v ?? []) as Json[];
const word = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** A record with one of its fields under another name, where the page's name is not the message's. */
function renamed(v: Json, from: string, to: string): Json {
  const { [from]: value, ...rest } = v;
  return value === undefined ? rest : { ...rest, [to]: value };
}

/** A name that is needed: a read of nothing is refused. */
function named(v: unknown, what: string): string {
  const name = word(v);
  if (!name) throw pageReadRefused(`expected ${what}`);
  return name;
}

const missing = (what: string, name: string) => pageReadFailed(`no ${what} ${goQuote(name)}`, "not-found");

/** withoutLogin (convert.go): a text whose addresses have no user, query or fragment. */
const withoutLogin = (text: unknown) => (typeof text === "string" ? text.replace(/:\/\/[^\s"'<>]+/g, (address) => address.replace(/^:\/\/[^/]*@/, "://").replace(/[?#].*/, "")) : "");

// ---- Settings -----------------------------------------------------------------------

function keysOf({ keys }: Args): string[] {
  return [...new Set((keys as string[] | undefined ?? []).map((k) => named(k, "the key of a setting")))].sort();
}

const schemaOf = (world: World) => message(GetSettingsSchemaResponseSchema, { groups: settingGroups, fields: world.settings.fields(), pages: world.settings.pages() });

function settings(world: World) {
  const snapshot = message(SettingsSnapshotSchema, world.settings.snapshot());
  const hidden = new Set(list(schemaOf(world).fields).filter((f) => f.secret).map((f) => f.key as string));
  return { snapshot, hidden };
}

function settingsGet(world: World, args: Args) {
  const { snapshot, hidden } = settings(world);
  const values = snapshot.values as Record<string, string>;
  const asked = keysOf(args);
  return {
    values: (asked.length ? asked : Object.keys(values).sort()).map((key) => {
      const value = values[key];
      if (value === undefined) throw missing("setting", key);
      return hidden.has(key) ? { key, value: "", hidden: true, set: value !== "" } : { key, value };
    }),
  };
}

function settingsFile(world: World) {
  const { snapshot, hidden } = settings(world);
  return {
    ...snapshot, path: snapshot.path || SETTINGS_PATH, revision: Number(snapshot.revision),
    issues: list(snapshot.issues).map((i) => ({ ...i, message: hidden.has(i.key as string) ? "this value is not allowed" : withoutLogin(i.message) })),
  };
}

function settingsSchema(world: World, args: Args) {
  const schema = schemaOf(world), asked = keysOf(args);
  const fields = list(schema.fields);
  for (const key of asked) if (!fields.some((f) => f.key === key)) throw missing("setting", key);
  const texts = (v: unknown) => (v ?? []) as string[];
  return {
    ...schema,
    fields: fields.filter((f) => !asked.length || asked.includes(f.key as string)).map((f) => ({
      ...f, hidden: f.secret, min: Number(f.min), max: Number(f.max),
      options: texts(f.enumValues).map((value, i) => ({ value, label: texts(f.enumLabels)[i], description: texts(f.enumDescriptions)[i], example: texts(f.enumExamples)[i] })),
      replaced: Object.entries(f.enumReplaced as Record<string, string>).sort().map(([value, replacement]) => ({ value, replacement })),
    })),
  };
}

const PART = 1 << 20;

function backdropRead(world: World, args: Args) {
  let image;
  try { image = world.backdrops.read(args.name as string); } catch (err) {
    if (err instanceof CommandError) throw pageReadFailed(err.message, err.kind === "notfound" ? "not-found" : "invalid");
    throw err;
  }
  const from = Number(args.offset ?? 0), size = image.data.length;
  if (from > size) throw pageReadRefused(`the picture has only ${String(size)} bytes`);
  const to = Math.min(from + PART, size);
  return { size, ...(to < size && { next: to }), mime: image.mimeType, contents: Buffer.from(image.data.subarray(from, to)).toString("base64") };
}

// ---- Themes -------------------------------------------------------------------------

type Theme = ReturnType<World["themes"]["files"]>[number];

function themeRecord(world: World, { file, user, path, history }: Theme) {
  const selected = world.settings.value(file.scheme === "dark" ? "appearance.theme_dark" : "appearance.theme_light");
  return {
    ...file, user, selected: file.id === selected, version: versionOf(file),
    overrides: Object.entries(file.overrides ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)).map(([slot, color]) => ({ slot, color })),
    ...(user && { path, history }),
  };
}

function themeId(args: Args): string {
  const id = word(args.id);
  if (id.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) throw pageReadRefused("expected a theme's id");
  return id;
}

function themeGet(world: World, args: Args) {
  const id = themeId(args);
  const theme = world.themes.files().find((t) => t.file.id === id);
  if (!theme) throw missing("theme", id);
  return theme;
}

function themeCheck(world: World, args: Args) {
  const { file, user } = themeGet(world, args);
  if (!user) throw pageReadFailed(`${file.id} is the app's own theme, and only the user's are checked`, "not-found");
  const version = versionOf(file), report = world.themes.report(file.id);
  return { id: file.id, version, ...(report?.version === version ? { checked: true, issues: report.issues, stale: report.stale } : { checked: false }) };
}

// ---- Notifications ------------------------------------------------------------------

/** A button, whose kinds each have fields of their own, with them side by side. */
function button({ label, resolves, command, send, start, open }: Json): Json {
  const of = (kind: string, fields: unknown) => ({ label, resolves, kind, ...(fields as Json) });
  if (command) {
    const args = Object.entries((command as Json).args as Record<string, string>).sort().map(([name, value]) => ({ name, value }));
    return of("command", { command: (command as Json).command, args });
  }
  if (send) return of("send", { args: [], ...(send as Json) });
  if (start) return of("start", { args: [], ...(start as Json) });
  return open ? of("open", { args: [], ...(open as Json) }) : of("other", { args: [] });
}

function notifications(world: World, closed: number) {
  if (closed > 500) throw pageReadRefused("closed is at most 500");
  const res = message(ListNotificationsResponseSchema, world.notifications.listResponse(closed > 0));
  const rows = (v: unknown) => list(v).map((n) => ({ ...n, actions: list(n.actions).map(button) }));
  const snapshot = res.snapshot as Json;
  return { ...snapshot, notifications: rows(snapshot.notifications), closed: rows(res.closed).slice(0, closed) };
}

function notificationGet(world: World, args: Args) {
  const id = named(args.id, "a notification's id");
  const all = notifications(world, Infinity);
  const found = [...all.notifications, ...all.closed].find((n) => (n as Json).id === id);
  if (!found) throw missing("notification", id);
  return found;
}

// ---- Plugins ------------------------------------------------------------------------

/** A plugin as plugin.list and plugin.get give it: what ran to make its dev build ended at endedAt. */
function plugins(world: World) {
  const res = message(ListPluginsResponseSchema, { plugins: world.plugins.list(), ...world.plugins.dirs() });
  return { ...res, plugins: list(res.plugins).map((p) => (p.devBuild ? { ...p, devBuild: renamed(p.devBuild as Json, "finishedAt", "endedAt") } : p)) };
}

const pluginName = (args: Args) => named(args.name, "a plugin's name");

function installed(world: World, name: string): Json {
  const found = list(plugins(world).plugins).find((p) => p.name === name);
  if (!found) throw missing("plugin", name);
  return found;
}

function pluginLogs(world: World, args: Args) {
  const name = pluginName(args), before = Number(args.before ?? 0), limit = limited(args.limit, 200, 1000);
  installed(world, name);
  const log = message(PluginLogsResponseSchema, world.plugins.logs(name));
  const lines = list(log.lines).map((l) => ({ ...l, seq: Number(l.seq) }));
  const at = before ? lines.findIndex((l) => l.seq >= before) : -1;
  const older = at < 0 ? lines : lines.slice(0, at);
  return { path: log.path, lines: older.slice(-limit), earlier: older.length > limit };
}

function pluginEnvironment(world: World, args: Args) {
  const name = word(args.name);
  if (name) installed(world, name);
  const { environments } = message(PluginEnvironmentResponseSchema, { environments: world.plugins.environment(name) });
  return { environments: list(environments).map(({ env, ...e }) => ({ ...e, variables: list(env).map((v) => v.key) })) };
}

// ---- All of them --------------------------------------------------------------------

export const appReads: Record<string, (read: { world: World; args: Args }) => unknown> = {
  "settings.get": ({ world, args }) => settingsGet(world, args),
  "settings.file": ({ world }) => settingsFile(world),
  "settings.schema": ({ world, args }) => settingsSchema(world, args),
  "backdrop.list": ({ world }) => ({
    backdrops: list(message(ListBackdropsResponseSchema, { backdrops: world.backdrops.list() }).backdrops).map((b) => ({ ...b, size: Number(b.size) })),
  }),
  "backdrop.read": ({ world, args }) => backdropRead(world, args),

  "theme.list": ({ world }) => {
    const { issues, dir } = world.themes.snapshot();
    const [scheme, dark, light] = ["appearance.theme", "appearance.theme_dark", "appearance.theme_light"].map((k) => world.settings.value(k));
    return { scheme, dark, light, dir, issues, themes: world.themes.files().map((t) => themeRecord(world, t)) };
  },
  "theme.get": ({ world, args }) => themeRecord(world, themeGet(world, args)),
  "theme.check": ({ world, args }) => themeCheck(world, args),

  "daemon.version": () => {
    const { go_version: goVersion, source_url: sourceUrl, source_ref: sourceRef, ...v } = daemonVersionJson();
    return { commit: "", ...v, goVersion, sourceUrl, sourceRef, welcomePage: WELCOME_PAGE };
  },
  "daemon.capabilities": ({ world }) => {
    const { pages, panel, rendering, skills } = CAPABILITIES.details as {
      pages: { pages: unknown }; panel: { surfaces: unknown }; rendering: { renderings: { name: string; what: string }[] }; skills: { shipped: unknown };
    };
    return {
      commands: world.listCommands(undefined, true), pages: pages.pages, panels: panel.surfaces,
      rendering: rendering.renderings.map(({ name, what }) => ({ name, description: what })), skills: skills.shipped,
    };
  },
  "update.get": ({ world }) => {
    const { checking, lastCheckedAt, lastCheckError, ...status } = message(GetUpdateStatusResponseSchema, { status: world.update.msg() }).status as Json;
    return { ...status, refreshing: checking, ...(lastCheckedAt ? { fetchedAt: lastCheckedAt } : {}), ...(lastCheckError ? { error: lastCheckError } : {}) };
  },

  "notification.list": ({ world, args }) => notifications(world, Number(args.closed ?? 0)),
  "notification.get": ({ world, args }) => notificationGet(world, args),

  "skill.installed": ({ world }) => {
    const { installed, ...rest } = message(ListInstalledSkillsResponseSchema, world.skills.list());
    const updated = (s: Json) => renamed(s, "lastUpdated", "updatedAt");
    return { ...rest, installed: list(installed).map((s) => ({ ...updated(s), ...(s.update ? { update: updated(s.update as Json) } : {}) })) };
  },
  "skill.registries": ({ world }) => {
    const { registries, ...rest } = message(ListSkillRegistriesResponseSchema, world.skills.registries());
    return { ...rest, registries: list(registries).map((r) => ({ ...renamed(r, "refreshedAt", "fetchedAt"), url: withoutLogin(r.url), error: withoutLogin(r.error) })) };
  },
  "skill.search": ({ world, args }) => {
    if (args.tier === "public") throw pageReadRefused("a search is for the tier enterprise or community, or for all of them without one");
    const offset = Number(args.offset ?? 0);
    const { entries, total } = message(SearchSkillsResponseSchema, world.skills.search(create(SearchSkillsRequestSchema, {
      query: word(args.query), kind: parsePublic(SkillKindSchema, word(args.kind)) ?? 0, tier: parsePublic(SkillTierSchema, word(args.tier)) ?? 0,
      limit: limited(args.limit, 50, 500), offset,
    })));
    const items = list(entries).map((e) => renamed(e, "lastUpdated", "updatedAt"));
    return { items, more: offset + items.length < Number(total), total };
  },

  "plugin.list": ({ world }) => plugins(world),
  "plugin.get": ({ world, args }) => installed(world, pluginName(args)),
  "plugin.logs": ({ world, args }) => pluginLogs(world, args),
  "plugin.environment": ({ world, args }) => pluginEnvironment(world, args),
  "plugin.installs": ({ world }) => ({
    installs: world.plugins.registry.installs.map((i) => ({ ...i, phase: publicWord(PluginInstallPhase[i.phase]), message: withoutLogin(i.message), updatedAt: i.at.toISOString() })),
  }),
  "plugin.browse": ({ world }) => message(BrowsePluginsResponseSchema, world.plugins.registry.browse(false)),
  "plugin.removals": () => ({ removals: REMOVALS }),

};

/** The events after which a watch of one of them reads again (the providers' Changes). */
export const appSources: Readonly<Record<string, readonly EventSource[]>> = {
  "settings.get": [EventSource.SETTINGS],
  "settings.file": [EventSource.SETTINGS],
  "settings.schema": [EventSource.SETTINGS, EventSource.PLUGIN, EventSource.THEME],
  "backdrop.list": [EventSource.SETTINGS],
  "theme.list": [EventSource.THEME, EventSource.SETTINGS],
  "theme.get": [EventSource.THEME, EventSource.SETTINGS],
  "theme.check": [EventSource.THEME],
  "daemon.capabilities": [EventSource.PLUGIN],
  "update.get": [EventSource.UPDATE],
  "notification.list": [EventSource.NOTIFICATION],
  "notification.get": [EventSource.NOTIFICATION],
  "skill.installed": [EventSource.SKILL],
  "skill.registries": [EventSource.SKILL],
  "skill.search": [EventSource.SKILL],
  "plugin.list": [EventSource.PLUGIN],
  "plugin.get": [EventSource.PLUGIN],
  "plugin.logs": [EventSource.PLUGIN],
  "plugin.environment": [EventSource.PLUGIN],
  "plugin.installs": [EventSource.PLUGIN],
  "plugin.browse": [EventSource.PLUGIN],
};

/** What changes one of them and is no event of the app's stream. */
export function appChanges(world: World, resource: string, signal: AbortSignal): AsyncIterable<unknown> | undefined {
  switch (resource) {
    case "backdrop.list": return world.backdrops.changes.subscribe(signal);
    case "theme.check": return world.themes.reported.subscribe(signal);
    case "plugin.logs": return world.plugins.logHub.subscribe(signal);
  }
  return undefined;
}

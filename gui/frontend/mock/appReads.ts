/**
 * What answers the page reads about the app itself: its settings, themes, notifications, skills,
 * plugins and updates (internal/pageop settings.go, themes.go and the others of that name).
 * pageReads.ts has the rest, and says how an answer becomes a result.
 */
import { create, type DescMessage, type MessageInitShape } from "@bufbuild/protobuf";
import { EventSource } from "../src/gen/codefoundry/v1/events_pb";
import { BrowsePluginsResponseSchema, ListPluginsResponseSchema, PluginEnvironmentResponseSchema, PluginInstallPhase, PluginLogsResponseSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import { GetSettingsSchemaResponseSchema, ListBackdropsResponseSchema, SettingsSnapshotSchema, SettingType } from "../src/gen/codefoundry/v1/settings_pb";
import { ListInstalledSkillsResponseSchema, ListSkillRegistriesResponseSchema, SearchSkillsRequestSchema, SearchSkillsResponseSchema, SkillKindSchema, SkillTierSchema } from "../src/gen/codefoundry/v1/skill_pb";
import { GetUpdateStatusResponseSchema } from "../src/gen/codefoundry/v1/update_pb";
import { CONFIG_HOME, daemonVersionJson, SOCKET } from "./daemonCommands";
import { CommandError } from "./errors";
import { CAPABILITIES } from "./gen";
import { afterItem, cursor, moved } from "./gitCompare";
import { goQuote } from "./invoke";
import { pageReadFailed, pageReadRefused } from "./pageReadFailed";
import { MAX_CLOSED_PAGE } from "./notifications";
import { limited } from "./pageOwnReads";
import { WELCOME_PAGE } from "./pages";
import { pluginMenuList } from "./pluginMenu";
import { parsePublic, publicJson, publicWord } from "./publicValue";
import { publicSetting } from "./settingValue";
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

/** A setting's text as the public contract has it, by the setting's key. */
function publicSettings(world: World): (key: string, text: string) => unknown {
  const types = new Map(world.settings.fields().map((f) => [f.key, f.type]));
  return (key, text) => publicSetting(types.get(key) ?? SettingType.STRING, text);
}

/** A setting's field as settings.get gives it (pageop settingField). */
function settingField(f: Json, of: (key: string, text: string) => unknown) {
  const texts = (v: unknown) => (v ?? []) as string[];
  const { min, max, defaultValue, dependsOnValue, ...rest } = f;
  return {
    ...rest, hidden: f.secret, defaultValue: of(f.key as string, defaultValue as string),
    ...(f.type === "int" && { min: Number(min), max: Number(max) }),
    ...(f.dependsOn !== "" && { dependsOnValue: of(f.dependsOn as string, (dependsOnValue as string) || "true") }),
    options: texts(f.enumValues).map((value, i) => ({ value, label: texts(f.enumLabels)[i], description: texts(f.enumDescriptions)[i], example: texts(f.enumExamples)[i] })),
    replaced: Object.entries(f.enumReplaced as Record<string, string>).sort().map(([value, replacement]) => ({ value, replacement })),
  };
}

/** settings.get (pageop settings.go): the settings in the order of the settings page, what each is, and the file. */
function settingsGet(world: World, args: Args) {
  const schema = schemaOf(world), asked = keysOf(args), of = publicSettings(world);
  const { snapshot, hidden } = settings(world);
  const values = snapshot.values as Record<string, string>;
  const mine = (key: string) => !asked.length || asked.includes(key);
  const items = list(schema.fields)
    .filter((f) => mine(f.key as string) && values[f.key as string] !== undefined)
    .map((f) => {
      const key = f.key as string, value = values[key] ?? "";
      return hidden.has(key) ? { ...settingField(f, of), ...(value !== "" && { set: true }) } : { ...settingField(f, of), value: of(key, value) };
    });
  for (const key of asked) if (!items.some((i) => (i as Json).key === key)) throw missing("setting", key);
  return {
    items, path: snapshot.path || SETTINGS_PATH, ...(snapshot.loadError ? { loadError: snapshot.loadError } : {}),
    issues: list(snapshot.issues).filter((i) => mine(i.key as string)).map((i) => ({ key: i.key, message: hidden.has(i.key as string) ? "this value is not allowed" : withoutLogin(i.message) })),
    restartPending: ((snapshot.restartPending ?? []) as string[]).filter(mine),
    groups: asked.length ? [] : schema.groups,
    pages: asked.length ? [] : schema.pages,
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
    ...file, createdByThreadId: file.createdBy, user, selected: file.id === selected, version: versionOf(file),
    overrides: Object.entries(file.overrides ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)).map(([slot, color]) => ({ slot, color })),
    ...(user && { path, history, contrast: themeContrast(world, file) }),
  };
}

/** themeContrast: what the app's window found in one of the user's themes, in this version. */
function themeContrast(world: World, file: Theme["file"]) {
  const version = versionOf(file), report = world.themes.report(file.id);
  return report?.version === version ? { checked: true, issues: report.issues, stale: report.stale } : { checked: false, issues: [], stale: [] };
}

/** theme.list (pageop themes.go): every theme, or the one named. */
function themeList(world: World, args: Args) {
  const id = word(args.theme);
  if (id && (id.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id))) throw pageReadRefused("expected a theme's id");
  const { issues, dir } = world.themes.snapshot();
  const [scheme, dark, light] = ["appearance.theme", "appearance.theme_dark", "appearance.theme_light"].map((k) => world.settings.value(k));
  const themes = world.themes.files().filter((t) => !id || t.file.id === id);
  if (id && themes.length === 0) throw missing("theme", id);
  return { scheme, dark, light, dir, issues, themes: themes.map((t) => themeRecord(world, t)) };
}

// ---- Notifications ------------------------------------------------------------------

function notifications(world: World, args: Args) {
  const closed = Number(args.closed ?? 0), after = typeof args.after === "string" ? args.after : "";
  const one = word(args.notification);
  if (one && (closed > 0 || after !== "")) throw pageReadRefused("one notification takes no closed or after");
  if (one) {
    const found = world.notifications.get(one);
    if (!found) throw missing("notification", one);
    return { ...world.notifications.readList(0, ""), items: [found] };
  }
  if (closed > MAX_CLOSED_PAGE) throw pageReadRefused(`closed is at most ${String(MAX_CLOSED_PAGE)}`);
  if (after !== "" && closed === 0) throw pageReadRefused("after is a page of closed ones: give closed too");
  return world.notifications.readList(closed, after);
}



// ---- Plugins ------------------------------------------------------------------------

/** A plugin as plugin.list and plugin.get give it: what last went wrong is its error, its protocol
 * once it ran, and the last dev build that ended at endedAt, with its exit code. */
function plugins(world: World) {
  const { plugins, ...dirs } = message(ListPluginsResponseSchema, { plugins: world.plugins.list(), ...world.plugins.dirs() });
  return { ...dirs, items: list(plugins).map(({ protocol, ...p }) => renamed({ ...p, ...(protocol ? { protocol } : {}), ...(p.devBuild ? { devBuild: devBuild(p.devBuild as Json) } : {}) }, "lastError", "error")) };
}

function devBuild(b: Json): Json {
  const { exitCode, ...rest } = renamed(b, "finishedAt", "endedAt");
  return rest.endedAt ? { ...rest, exitCode } : rest;
}

const pluginName = (args: Args) => named(args.name, "a plugin's name");

function installed(world: World, name: string): Json {
  const found = plugins(world).items.find((p) => p.name === name);
  if (!found) throw missing("plugin", name);
  return found;
}

function pluginLogs(world: World, args: Args) {
  const name = pluginName(args), limit = limited(args.limit, 200, 1000);
  const [before, after] = [logCursor(args.before), logCursor(args.after)];
  if (before && after) throw pageReadRefused("before and after together: give one");
  installed(world, name);
  const log = message(PluginLogsResponseSchema, world.plugins.logs(name));
  const lines = list(log.lines).map(({ time, ...l }) => ({ ...l, seq: Number(l.seq), ...(time ? { createdAt: time } : {}) }));
  // From after on, the first lines; else the last, before before when it is given.
  let first = after ? lines.findIndex((l) => l.seq > after) : 0, end = before ? lines.findIndex((l) => l.seq >= before) : lines.length;
  if (first < 0) first = lines.length;
  if (end < 0) end = lines.length;
  if (after) end = Math.min(end, first + limit);
  else first = Math.max(first, end - limit);
  const items = lines.slice(first, end);
  return {
    items, path: log.path,
    ...(first > 0 && first < end ? { before: String(lines[first]?.seq) } : {}),
    ...(end < lines.length && first < end ? { after: String(lines[end - 1]?.seq) } : {}),
  };
}

/** The seq of a line that before or after names, 0 for none: the seq written out, which a page only gives back. */
function logCursor(cursor: unknown): number {
  if (cursor === undefined || cursor === "") return 0;
  const seq = typeof cursor === "string" && /^\d+$/.test(cursor) ? Number(cursor) : 0;
  if (!seq) throw pageReadRefused(`${goQuote(typeof cursor === "string" ? cursor : JSON.stringify(cursor))} is no before or after of plugin.logs`);
  return seq;
}

function pluginEnvironment(world: World, args: Args) {
  const name = word(args.name);
  if (name) installed(world, name);
  const { environments } = message(PluginEnvironmentResponseSchema, { environments: world.plugins.environment(name) });
  return { items: list(environments).map(({ env, ...e }) => ({ ...e, variables: list(env).map((v) => v.key) })) };
}

// ---- All of them --------------------------------------------------------------------

export const appReads: Record<string, (read: { world: World; args: Args }) => unknown> = {
  "settings.get": ({ world, args }) => settingsGet(world, args),
  "backdrop.list": ({ world }) => ({
    items: list(message(ListBackdropsResponseSchema, { backdrops: world.backdrops.list() }).backdrops).map((b) => ({ ...b, size: Number(b.size) })),
  }),
  "backdrop.read": ({ world, args }) => backdropRead(world, args),

  "theme.list": ({ world, args }) => themeList(world, args),

  "app.status": ({ world }) => {
    const { checking, lastCheckedAt, lastCheckError, ...status } = message(GetUpdateStatusResponseSchema, { status: world.update.msg() }).status as Json;
    // presence.Tracker.Current: what the GUI clients' SetClientState reports make (mock/clients.ts).
    const st = world.clients.presence();
    return {
      ...daemonVersionJson(), welcomePage: WELCOME_PAGE,
      daemon: { pid: world.pid, startedAt: new Date(world.startedAt).toISOString(), home: CONFIG_HOME, socket: SOCKET },
      window: { state: st.kind, attended: st.attended, windows: world.clients.windows() },
      update: { ...status, refreshing: checking, ...(lastCheckedAt ? { fetchedAt: lastCheckedAt } : {}), ...(lastCheckError ? { error: lastCheckError } : {}) },
    };
  },
  "daemon.capabilities": ({ world }) => {
    const commands = world.listCommands(undefined, true).map(({ name, title, category }) => ({ name, title, category }));
    return { ...CAPABILITIES.read, commands };
  },

  "notification.list": ({ world, args }) => notifications(world, args),

  "skill.installed": ({ world }) => {
    const { installed, ...rest } = message(ListInstalledSkillsResponseSchema, world.skills.list());
    const updated = (s: Json) => renamed(s, "lastUpdated", "updatedAt");
    return { ...rest, items: list(installed).map((s) => ({ ...updated(s), ...(s.update ? { update: updated(s.update as Json) } : {}) })) };
  },
  "skill.registries": ({ world }) => {
    const { registries, ...rest } = message(ListSkillRegistriesResponseSchema, world.skills.registries());
    return { ...rest, items: list(registries).map((r) => ({ ...renamed(r, "refreshedAt", "fetchedAt"), url: withoutLogin(r.url), error: withoutLogin(r.error) })) };
  },
  "skill.search": ({ world, args }) => {
    if (args.tier === "public") throw pageReadRefused("a search is for the tier enterprise or community, or for all of them without one");
    const after = word(args.after), { start } = cursor(after), limit = limited(args.limit, 50, 500);
    const search = (offset: number, limit: number) => message(SearchSkillsResponseSchema, world.skills.search(create(SearchSkillsRequestSchema, {
      query: word(args.query), kind: parsePublic(SkillKindSchema, word(args.kind)) ?? 0, tier: parsePublic(SkillTierSchema, word(args.tier)) ?? 0, limit, offset,
    })));
    const next = (at: number, e: Json | undefined) => afterItem(at, ...[e?.registry, e?.kind, e?.path, e?.name].map(word));
    if (start && next(start, list(search(start - 1, 1).entries)[0]) !== after) throw moved();
    const { entries, total } = search(start, limit);
    const items = list(entries).map((e) => renamed(e, "lastUpdated", "updatedAt")), at = start + items.length;
    const more = items.length > 0 && at < Number(total);
    return { items, more, ...(more && { next: next(at, items.at(-1)) }), total };
  },

  "plugin.list": ({ world }) => plugins(world),
  "plugin.get": ({ world, args }) => installed(world, pluginName(args)),
  "plugin.logs": ({ world, args }) => pluginLogs(world, args),
  "plugin.environment": ({ world, args }) => pluginEnvironment(world, args),
  "plugin.installs": ({ world }) => ({
    items: world.plugins.registry.installs.map((i) => ({ ...i, phase: publicWord(PluginInstallPhase[i.phase]), message: withoutLogin(i.message), updatedAt: i.at.toISOString() })),
  }),
  "plugin.browse": ({ world }) => message(BrowsePluginsResponseSchema, world.plugins.registry.browse(false)),
  "plugin.menu": ({ world, args }) => pluginMenuList(world, args),

  // pageop/requests.go: what threads asked the app to do and the user has to allow first.
  "request.list": ({ world, args }) => {
    const thread = word(args.thread);
    if (thread && !world.threads.has(thread)) throw pageReadFailed(`no thread with the id ${goQuote(thread)}`, "not-found");
    return { items: world.requests.list(thread).map((r) => world.requests.record(r)) };
  },
};

/** The events after which a watch of one of them reads again (the providers' Changes). */
export const appSources: Readonly<Record<string, readonly EventSource[]>> = {
  "settings.get": [EventSource.SETTINGS, EventSource.PLUGIN, EventSource.THEME],

  "backdrop.list": [EventSource.SETTINGS],
  "theme.list": [EventSource.THEME, EventSource.SETTINGS],
  "daemon.capabilities": [EventSource.PLUGIN],
  "app.status": [EventSource.UPDATE],
  "artifact.list": [EventSource.PROJECT, EventSource.THREAD_LIST],
  "notification.list": [EventSource.NOTIFICATION],
  "skill.installed": [EventSource.SKILL],
  "skill.registries": [EventSource.SKILL],
  "skill.search": [EventSource.SKILL],
  "plugin.list": [EventSource.PLUGIN],
  "plugin.get": [EventSource.PLUGIN],
  "plugin.logs": [EventSource.PLUGIN],
  "plugin.environment": [EventSource.PLUGIN],
  "plugin.installs": [EventSource.PLUGIN],
  "plugin.browse": [EventSource.PLUGIN],
  // A thread's facts, its project's and its branch's pull requests, and what the plugins say.
  "plugin.menu": [EventSource.PLUGIN, EventSource.THREAD, EventSource.PROJECT, EventSource.GH],
};

/** What changes one of them and is no event of the app's stream. */
export function appChanges(world: World, resource: string, signal: AbortSignal): AsyncIterable<unknown> | undefined {
  switch (resource) {
    case "artifact.list": return world.artifacts.changes.subscribe(signal);
    case "backdrop.list": return world.backdrops.changes.subscribe(signal);
    case "theme.list": return world.themes.reported.subscribe(signal);
    case "app.status": return world.clients.changes.subscribe(signal);
    case "plugin.logs": return world.plugins.logHub.subscribe(signal);
    case "request.list": return world.requests.changes.subscribe(signal);
  }
  return undefined;
}

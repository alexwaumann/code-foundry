/**
 * What a sandboxed thread's install, enable, link or update of a plugin asks the user first
 * (internal/command asks_plugin.go): what it is, where it comes from and what it can do then,
 * and the call that a yes makes, pinned to what was shown. A look-up that fails refuses the call.
 * skill.install's is mock/skills.ts's.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import type { MessageInitShape } from "@bufbuild/protobuf";
import type { PluginSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import { CommandError, wrapError } from "./errors";
import { HOME } from "./filesystem";
import { confirmDigest } from "./invoke";
import { DENY_LABEL, shown, tildePath, type MockAsk } from "./requests";
import type { World } from "./world";

type PluginInit = MessageInitShape<typeof PluginSchema>;

/** asks_plugin.go takeoverWarning. */
const TAKEOVER = " If it takes the name of a plugin from another source, that plugin's secrets, data and threads are deleted.";

const yes = (a: Record<string, string>, k: string) => a[k] === "true";

/** consentFacts: the consent text without its question. */
function consentFacts(text: string): string {
  const i = text.indexOf("? ");
  return i < 0 ? text : text.slice(i + 2);
}

/** pluginTitle: what the user knows a plugin by. */
function pluginTitle(p: PluginInit): string {
  const name = p.displayName || p.name || "";
  return p.version ? `${name} ${p.version.replace(/^v/, "")}` : name;
}

/** unworkable: asks.go's refusal of a call whose question cannot be worked out. */
export function unworkable(what: string, err: unknown): Error {
  if (err instanceof ConnectError && [Code.InvalidArgument, Code.NotFound, Code.AlreadyExists, Code.FailedPrecondition].includes(err.code)) return err;
  if (err instanceof CommandError && err.kind !== "unavailable") return err;
  const msg = err instanceof ConnectError ? err.rawMessage : err instanceof Error ? err.message : String(err);
  return new ConnectError(`what this would ask the user cannot be worked out, so nothing was done: ${what}: ${msg}`, Code.FailedPrecondition);
}

/** offersArg: the offers a question names, as askedOffersArg carries them (Go's JSON of a map: keys sorted). */
export function offersArg(offers: Record<string, string>): string {
  return JSON.stringify(Object.fromEntries(Object.entries(offers).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
}

/** installSource: what an install of ref brings, with ref pinned to the version a registry lists. One no registry lists refuses. */
function installSource(world: World, ref: string): { ref: string; what: string; from: string; runs: string } {
  const s = { ref, what: ref, from: "", runs: "It can read your files and run programs as you." };
  if (ref.startsWith("/") || ref.startsWith("~")) return { ...s, what: `in ${ref}`, from: "It is linked from that folder. " };
  if (ref.includes("/")) {
    // The title names the repository; where it comes from and which release, the line under it.
    const at = ref.indexOf("@");
    const repo = at < 0 ? ref : ref.slice(0, at);
    const version = at < 0 ? "" : ref.slice(at + 1);
    const what = repo.slice(repo.lastIndexOf("/") + 1);
    return { ...s, what, from: version ? `It comes from the GitHub release ${version} of ${repo}. ` : `It comes from the GitHub releases of ${repo}. ` };
  }
  let entries: { name?: string; displayName?: string; version?: string; registry?: string; bundled?: boolean }[];
  try {
    entries = world.plugins.registry.browse(false).entries ?? [];
  } catch (err) {
    throw unworkable("the registries", err);
  }
  const at = ref.indexOf("@");
  const name = at < 0 ? ref : ref.slice(0, at);
  const e = entries.find((x) => x.name === name);
  if (!e) throw new ConnectError(`no plugin "${name}" in the registries`, Code.NotFound);
  const version = (at < 0 ? "" : ref.slice(at + 1)) || (e.version ?? "");
  const what = `${e.displayName || name} ${version.replace(/^v/, "")}`;
  if (e.bundled) return { ...s, what, from: "It comes with the app. ", runs: "It adds pages that can read your files and use Code Foundry for you." };
  return { ...s, what, ref: `${name}@${version}`, from: `It comes from the registry ${e.registry ?? ""}. ` };
}

/** installPluginAsk: plugin.install's question. */
export function installPluginAsk(world: World, a: Record<string, string>): MockAsk {
  const ref = a.ref ?? "";
  shown("ref", ref);
  const src = installSource(world, ref);
  let note = src.from + src.runs + (yes(a, "enable") ? " It is enabled at once." : " It stays off until it is enabled, which asks again.");
  if (yes(a, "force")) note += TAKEOVER;
  return {
    title: `Install the plugin ${src.what}?`, summary: `Install the plugin ${src.ref}`, command: "", note, allow: "Install", deny: DENY_LABEL, inThread: false,
    call: { command: "plugin.install", args: { ref: src.ref, enable: String(yes(a, "enable")), force: String(yes(a, "force")) } },
  };
}

/** enablePluginAsk: plugin.enable's question; none for a plugin that is on, or for turning one off. None at all refuses. */
export function enablePluginAsk(world: World, a: Record<string, string>): MockAsk | null {
  if (a.enabled === "false") return null;
  const p = world.plugins.pluginMsg(a.plugin ?? "");
  if (!p) throw new ConnectError(`no plugin "${a.plugin ?? ""}" is installed`, Code.NotFound);
  if (p.enabled) return null;
  const args: Record<string, string> = { plugin: p.name ?? "", enabled: "true" };
  let note = "The user enabled it before. It starts again, with the access it had.";
  if (p.needsConsent) {
    note = consentFacts(p.consentText ?? "");
    args["consent-digest"] = confirmDigest(p.consentText ?? "");
  }
  const ask: MockAsk = {
    title: `Enable the plugin ${pluginTitle(p)}?`, summary: `Enable the plugin ${p.name ?? ""}`, command: "", note, allow: "Enable", deny: DENY_LABEL, inThread: false,
    call: { command: "plugin.enable", args },
  };
  // A dev plugin that is watched builds again once it is on: the card shows the build.
  const build = watchedBuild(world, p);
  if (build) {
    shown("build", build);
    Object.assign(ask, { command: build, title: `Enable the plugin ${pluginTitle(p)} and run its build outside the sandbox?`, allow: "Enable and build", note: `${note} ${buildNote(p.devPath ?? "")}` });
  }
  return ask;
}

/** updatesOn: the offered updates of the plugins that are on (asks_plugin.go updatesOfPluginsOn), by name. */
export function updatesOn(world: World, name: string): Record<string, string> {
  const on: Record<string, string> = {};
  for (const u of world.plugins.offered(name)) {
    if (!u.hostVersion && !u.installedFrom && !u.error && world.plugins.pluginMsg(u.name)?.enabled !== false) on[u.name] = u.version;
  }
  return on;
}

/**
 * updatePluginAsk: plugin.update's question, when a plugin that is on has a newer version on offer: the new code runs at
 * once. One that is off runs nothing until it is enabled, which asks. The call is held to the versions it names.
 */
export function updatePluginAsk(world: World, a: Record<string, string>): MockAsk | null {
  if (yes(a, "check")) return null;
  const name = a.plugin ?? "";
  const on = world.plugins.offered(name).filter((u) => !u.hostVersion && !u.installedFrom && !u.error && world.plugins.pluginMsg(u.name)?.enabled !== false);
  if (on.length === 0) return null;
  for (const u of on) shown("plugin", `${u.name}${u.version}${u.registry}`);
  const version = (u: (typeof on)[number]) => `${u.currentVersion.replace(/^v/, "")} to ${u.version.replace(/^v/, "")}, from the registry ${u.registry}`;
  const args: Record<string, string> = { "asked-offers": offersArg(Object.fromEntries(on.map((u) => [u.name, u.version]))) };
  const [first] = on;
  if (name && first) {
    return {
      title: `Update the plugin ${name}?`, summary: `Update the plugin ${name}`, command: "", allow: "Update", deny: DENY_LABEL, inThread: false,
      note: `From ${version(first)}. The new version starts at once, and it can read your files and run programs as you.`,
      call: { command: "plugin.update", args: { plugin: name, ...args } },
    };
  }
  const offers = on.map((u) => `${u.name} ${version(u)}`).join("; ");
  return {
    title: "Update the plugins that are on?", summary: `Update ${on.map((u) => u.name).join(", ")}`, command: "", allow: "Update", deny: DENY_LABEL, inThread: false,
    note: `On offer: ${offers}. The new versions start at once, and they can read your files and run programs as you. If another version is on offer by the time you allow it, nothing is updated.`,
    call: { command: "plugin.update", args },
  };
}

/**
 * watchedBuild: the build a dev plugin runs once it is on, as its dry run says it; "" for none. A dry run that fails fails
 * the call, as a card could not say what a yes would run.
 */
function watchedBuild(world: World, p: PluginInit): string {
  if (!p.dev || !p.devPath) return "";
  let dry;
  try {
    dry = world.plugins.dev(p.devPath, { consent: false, dryRun: true, force: false }).plugin;
  } catch (err) {
    throw wrapError(`what enabling the plugin ${p.name ?? ""} would build cannot be read from ${tildePath(p.devPath)}, so nothing was asked`, err);
  }
  return dry.devWatch ? (dry.devBuild?.command ?? "") : "";
}

/** buildNote: what a card says of a dev plugin's build in dir. */
function buildNote(dir: string): string {
  return `The build runs in ${tildePath(dir)} with your login shell, now and each time a file there changes, and does what the files there say then.`;
}

/**
 * devPluginAsk: the question of plugin.install with a folder that it enables or builds, when it links a plugin not agreed to,
 * turns one on again, or starts a build that is not running.
 */
export function devPluginAsk(world: World, a: Record<string, string>): MockAsk | null {
  const path = folderPath(a.ref ?? "");
  let dry: ReturnType<World["plugins"]["dev"]>;
  try {
    dry = world.plugins.dev(path, { consent: false, dryRun: true, force: yes(a, "force") });
  } catch (err) {
    throw unworkable(`what linking ${tildePath(path)} would run`, err);
  }
  const p = dry.plugin;
  const now = world.plugins.pluginMsg(p.name ?? "");
  const build = (a.build ?? "").trim() || (p.devBuild?.command ?? "");
  const watch = a.watch !== undefined ? yes(a, "watch") : (p.devWatch ?? false);
  const running = now !== undefined && (now.devWatch ?? false) && (now.enabled ?? false) && now.devPath === p.devPath && now.devBuild?.command === build;
  const builds = watch && build !== "" && !running;
  const enables = !(now?.enabled ?? false);
  if (!dry.needsConsent && !builds && !enables) return null;
  shown("build", build);
  // enable keeps the call on this way when it gives neither --watch nor --build.
  const args: Record<string, string> = { ref: path, enable: "true", force: String(yes(a, "force")) };
  if (a.watch !== undefined) args.watch = String(watch);
  if (a.build !== undefined) args.build = a.build;
  const ask: MockAsk = { title: "", summary: `Develop the plugin ${p.name ?? ""} in ${tildePath(p.devPath ?? "")}`, command: "", note: "", allow: "", deny: DENY_LABEL, inThread: false, call: { command: "plugin.install", args } };
  const notes: string[] = [];
  if (dry.needsConsent) {
    Object.assign(ask, { title: `Link and enable the plugin ${pluginTitle(p)}?`, allow: "Enable" });
    notes.push(consentFacts(dry.consentText ?? ""));
    args["consent-digest"] = confirmDigest(dry.consentText ?? "");
  } else if (enables) {
    Object.assign(ask, { title: `Enable the plugin ${pluginTitle(p)}?`, allow: "Enable" });
    notes.push("The user enabled it before. It starts again, with the access it had.");
  }
  if (builds) {
    ask.command = build;
    if (ask.title === "") Object.assign(ask, { title: `Run the build of the plugin ${pluginTitle(p)} outside the sandbox?`, allow: "Run the build", inThread: true });
    else Object.assign(ask, { title: `Enable the plugin ${pluginTitle(p)} and run its build outside the sandbox?`, allow: "Enable and build" });
    notes.push(buildNote(p.devPath ?? ""));
  }
  ask.note = notes.join(" ");
  return ask;
}

/** isFolderRef: a plugin.install ref that names a folder, rather than a registry's plugin or a GitHub repository. */
export const isFolderRef = (ref: string) => ref.startsWith("/") || ref.startsWith("~");

/** folderPath: a folder ref with ~ expanded, as plugin.install gives it to the dev link. */
export const folderPath = (ref: string) => (ref === "~" || ref.startsWith("~/") ? HOME + ref.slice(1) : ref);

/** runsFolder: a call of plugin.install that enables or builds a folder, the way of the dev link. */
export const runsFolder = (a: Record<string, string>) => isFolderRef(a.ref ?? "") && (yes(a, "enable") || a.watch !== undefined || a.build !== undefined);

/** installRefused: what is wrong with the combination of plugin.install's flags, "" when nothing is. */
export function installRefused(a: Record<string, string>): string {
  if (!isFolderRef(a.ref ?? "") && (a.watch !== undefined || a.build !== undefined)) return "--watch and --build are for a folder (an absolute path or ~/...), which is built there";
  if (a.enable === "false" && (a.watch !== undefined || a.build !== undefined)) return "--watch and --build run the plugin, so they go with --enable";
  return "";
}

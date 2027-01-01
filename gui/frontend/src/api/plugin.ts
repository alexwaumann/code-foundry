/**
 * Plugins mapped to view models: the plugin list (PluginService.List, the EventService
 * plugin source), a surface's updates (PageService.Open), acts, logs and the
 * session environment. The only file that uses the generated plugin types.
 */
import type {
  PluginDetails,
  PluginEnvironment as EnvironmentRecord,
  PluginLogLine as LogLineRecord,
  PluginOffer,
  PluginRegistry as RegistryRecord,
} from "@/pagelib/operations";
import type { PageResult } from "@/pagelib/result";
import { base64Encode } from "@bufbuild/protobuf/wire";
import { ConnectError } from "@connectrpc/connect";
import {
  FileNeverShownSchema,
  FileNotShownSchema,
  PageCallNotRunSchema,
  PluginIndexRelation,
  PluginInstallPhase,
  PluginService,
  PluginState,
  PluginUpdateNeed,
  SurfacePhase,
  type BrowsePluginsResponse,
  type Plugin,
  type PluginHostNeed,
  type PluginIndexEntry,
  type PluginInstallProgress,
  type PluginRegistry,
  type PluginEvent,
  type PluginSecret,
  type SurfaceUpdate,
  type SurfaceView,
  type FrontendPage,
  type PageAssets,
} from "@/gen/codefoundry/v1/plugin_pb";
import { invokeCommand, toUiContext, type UiContextView } from "./command";
import { fileMatcher, sameFiles } from "./fileGlobs";
import { read, WINDOW } from "./reads";
import { daemon, type DaemonConnection } from "./endpoint";
import { pluginPageRef } from "./pageRef";
import { prefetchPage, readPage } from "./pageRead";
import { PageService } from "@/gen/codefoundry/v1/page_pb";
import { HEARTBEAT, type Heartbeat } from "./stream";
import { callMs, pageOperations } from "./pageOperations";
import { ms } from "./timestamp";
import { heldPackage, packageFiles, rememberPackage } from "./packageFiles";

/** Text, pill and notice colour. "" is neutral. */
export type Tone = "" | "muted" | "attention" | "error" | "ok";

/** A surface's page: its document and what the plugin last published for it (pluginsdk.Page). */
export interface PluginPage {
  /** What the app shows of the page without its document. */
  details: { summary?: string; labels: Record<string, string>; requests?: string[] };
  preferencesId?: string;
  /** What Store would have answered for preferencesId as the daemon sent the view (SurfaceView.preferences):
   * `since` is when the window opened the stream that brought it (performance.now()), so that no
   * write that ended later is taken for older. None from a daemon that does not send them. */
  preferences?: PagePreferencesView;
  /** The plugin's executable publishes the model. Without it the package is only its files. */
  packaged?: boolean;
  bundle?: { packageSession?: string; backgroundOwner?: string; entry: string; assets: Record<string, { mime: string; data: string }>; reads?: string[]; commands?: string[] };
  key: string;
  title: string;
  html: string;
  model?: unknown;
  actions?: string[];
}

/** A plugin page's preferences as a view brought them (PluginPage.preferences). */
export interface PagePreferencesView { state: string; shared: string; since: number }

// ---------------------------------------------------------------------------------------
// Plugins

export type PluginStateView = "disabled" | "starting" | "running" | "crashed" | "stopping" | "stopped" | "failed" | "incompatible" | "unknown";

const pluginStates: Record<PluginState, PluginStateView> = {
  [PluginState.UNSPECIFIED]: "unknown",
  [PluginState.DISABLED]: "disabled",
  [PluginState.STARTING]: "starting",
  [PluginState.RUNNING]: "running",
  [PluginState.CRASHED]: "crashed",
  [PluginState.STOPPING]: "stopping",
  [PluginState.STOPPED]: "stopped",
  [PluginState.FAILED]: "failed",
  [PluginState.INCOMPATIBLE]: "incompatible",
};

export interface PluginCommandView {
  name: string;
  title: string;
  description: string;
}

/** One manifest surface. Availability is its show command's (the commands store). */
export interface PluginSurfaceView {
  /** Optional host view this surface can provide. */
  provides?: string;
  /** The view it is the built-in of: what draws it when no other is chosen or can (the app's map). */
  builtInFor?: string;
  /** With provides "file": the globs on a file's name that it is for, as its manifest says them,
   * and whether it is for the file at a path. Without them it is for every file. */
  files?: readonly string[];
  forFile?: (path: string) => boolean;
  /** With provides "file": it draws the app's Gallery tabs too. */
  gallery?: boolean;
  id: string;
  title: string;
  /** A kebab lucide name. */
  icon: string;
  /** global, thread, project, worktree or pr. */
  scope: string;
  when: string;
  /** plugin.<plugin>.show.<id>. */
  showCommand: string;
  /** The panel surface kind and ShowView stem: plugin.<plugin>.<id>. */
  kind: string;
}

export interface PluginView {
  /** Its open tabs keep their subscriptions while hidden (an enabled page-only plugin with background: true in plugin.json). */
  backgroundTabs?: boolean;
  /** It comes with the app and draws one of its views (a surface's builtInFor): always on, never
   * asked about, and it cannot be turned off or removed. */
  builtIn?: boolean;
  name: string;
  displayName: string;
  version: string;
  description: string;
  state: PluginStateView;
  /** With state incompatible: what has to be updated before it runs, the plugin or Code Foundry. */
  needsUpdate: UpdateNeed | null;
  enabled: boolean;
  dev: boolean;
  devPath: string;
  dir: string;
  lastError: string;
  issues: string[];
  /** When the user agreed to add it; null when never. */
  consentedAtMs: number | null;
  needsConsent: boolean;
  consentText: string;
  pid: number;
  startedAtMs: number | null;
  nextRestartAtMs: number | null;
  restarts: number;
  commands: PluginCommandView[];
  surfaces: PluginSurfaceView[];
  logPath: string;
  /** Where `plugin install` got the package; null for one put in the plugins folder by hand. */
  install: PluginInstallView | null;
  /** A registry lists a newer version (updateVersion, from updateRegistry). */
  updateAvailable: boolean;
  updateVersion: string;
  updateRegistry: string;
  /** A newer version its source lists that needs a newer Code Foundry: no update (updateAvailable stays false). */
  heldUpdate: HostNeedView | null;
  /** Its wake sources (manifest wakes): name and title. A snooze can wait on one. */
  wakes: { name: string; title: string }[];
  /** The skills it teaches every thread while enabled, by name: each one's switch. */
  skills: PluginSkillView[];
}

/** One of a plugin's skills: what threads call it (no slash), its description and the user's switch. */
export interface PluginSkillView {
  name: string;
  description: string;
  enabled: boolean;
}

/**
 * What has to be updated before a version of a plugin runs here: the plugin, made for an older
 * Code Foundry, or Code Foundry itself.
 */
export type UpdateNeed = "plugin" | "app";

function toUpdateNeed(n: PluginUpdateNeed): UpdateNeed | null {
  switch (n) {
    case PluginUpdateNeed.PLUGIN:
      return "plugin";
    case PluginUpdateNeed.APP:
      return "app";
    default:
      return null;
  }
}

/** A plugin version this Code Foundry is too old for (PluginHostNeed): versions without a leading v. */
export interface HostNeedView {
  /** The plugin's version on offer. */
  version: string;
  /** The oldest Code Foundry it runs on, "" when only the version it was made for says so. */
  minHostVersion: string;
  /** This Code Foundry's version. */
  hostVersion: string;
}

function toHostNeed(n: PluginHostNeed | undefined): HostNeedView | null {
  return n ? { version: n.version, minHostVersion: n.minHostVersion, hostVersion: n.hostVersion } : null;
}

export function toPluginView(p: Plugin): PluginView {
  return {
    backgroundTabs: p.backgroundTabs,
    builtIn: p.builtIn,
    name: p.name,
    displayName: p.displayName || p.name,
    version: p.version,
    description: p.description,
    state: pluginStates[p.state],
    needsUpdate: toUpdateNeed(p.needsUpdate),
    enabled: p.enabled,
    dev: p.dev,
    devPath: p.devPath,
    dir: p.dir,
    lastError: p.lastError,
    issues: [...p.issues],
    consentedAtMs: ms(p.consentedAt),
    needsConsent: p.needsConsent,
    consentText: p.consentText,
    pid: p.pid,
    startedAtMs: ms(p.startedAt),
    nextRestartAtMs: ms(p.nextRestartAt),
    restarts: p.restarts,
    commands: p.commands.map((c) => ({ name: c.name, title: c.title, description: c.description })),
    surfaces: p.surfaces.map((s) => ({
      id: s.id,
      provides: s.provides,
      builtInFor: s.builtInFor || undefined,
      ...(s.files.length > 0 && { files: sameFiles(s.files), forFile: fileMatcher(s.filesPattern) }),
      ...(s.gallery && { gallery: true }),
      title: s.title,
      icon: s.icon,
      scope: s.scope,
      when: s.when,
      showCommand: s.showCommand,
      kind: s.kind,
    })),
    logPath: p.logPath,
    install: p.install
      ? { kind: p.install.kind, source: p.install.source, version: p.install.version, sha256: p.install.sha256, installedAtMs: ms(p.install.installedAt) }
      : null,
    updateAvailable: p.updateAvailable,
    updateVersion: p.updateVersion,
    updateRegistry: p.updateRegistry,
    heldUpdate: toHostNeed(p.heldUpdate),
    wakes: p.wakes.map((w) => ({ name: w.name, title: w.title })),
    skills: p.skills.map((k) => ({ name: k.name, description: k.description, enabled: k.enabled })),
  };
}

/** An RFC 3339 time of a record as epoch milliseconds; null when it is left out. */
const at = (t: string | undefined): number | null => (t ? Date.parse(t) : null);

/** A plugin as plugin.list's record has it: the same view as the event stream's. */
export function fromPluginRecord(p: PluginDetails): PluginView {
  return {
    backgroundTabs: p.backgroundTabs ?? false,
    builtIn: p.builtIn ?? false,
    name: p.name,
    displayName: p.displayName || p.name,
    version: p.version ?? "",
    description: p.description ?? "",
    state: p.state,
    needsUpdate: p.needsUpdate ?? null,
    enabled: p.enabled,
    dev: p.dev ?? false,
    devPath: p.devPath ?? "",
    dir: p.dir ?? "",
    lastError: p.error ?? "",
    issues: [...p.issues],
    consentedAtMs: at(p.consentedAt),
    needsConsent: p.needsConsent,
    consentText: p.consentText ?? "",
    pid: p.pid ?? 0,
    startedAtMs: at(p.startedAt),
    nextRestartAtMs: at(p.nextRestartAt),
    restarts: p.restarts,
    commands: p.commands.map((c) => ({ name: c.name, title: c.title, description: c.description ?? "" })),
    surfaces: p.surfaces.map((s) => ({
      id: s.id, provides: s.provides ?? "", builtInFor: s.builtInFor || undefined, title: s.title, icon: s.icon ?? "", scope: s.scope, when: s.when ?? "", showCommand: s.showCommand, kind: s.kind,
    })),
    logPath: p.logPath,
    install: p.install
      ? { kind: p.install.kind, source: p.install.source, version: p.install.version, sha256: p.install.sha256 ?? "", installedAtMs: at(p.install.installedAt) }
      : null,
    updateAvailable: p.updateAvailable,
    updateVersion: p.updateVersion ?? "",
    updateRegistry: p.updateRegistry ?? "",
    heldUpdate: p.heldUpdate ? { version: p.heldUpdate.version, minHostVersion: p.heldUpdate.minHostVersion ?? "", hostVersion: p.heldUpdate.hostVersion } : null,
    wakes: p.wakes.map((w) => ({ name: w.name, title: w.title })),
    skills: p.skills.map((k) => ({ name: k.name, description: k.description, enabled: k.enabled })),
  };
}

/** One item of the plugin source (EventService) or PluginService.Watch. */
export type PluginEventView =
  | { kind: "snapshot"; plugins: PluginView[] }
  | { kind: "updated"; plugin: PluginView }
  | { kind: "removed"; name: string }
  /** Availability may have changed: re-list commands. */
  | { kind: "availability"; epoch: number }
  /** A step of an install or update. */
  | { kind: "install-progress"; progress: InstallProgressView }
  /** The registries' merged index changed: Browse again. */
  | { kind: "registry"; epoch: number };

export function toPluginEventView(ev: PluginEvent): PluginEventView | null {
  const e = ev.event;
  switch (e.case) {
    case "snapshot":
      return { kind: "snapshot", plugins: e.value.plugins.map(toPluginView) };
    case "updated":
      return { kind: "updated", plugin: toPluginView(e.value) };
    case "removedName":
      return { kind: "removed", name: e.value };
    case "availabilityEpoch":
      return { kind: "availability", epoch: Number(e.value) };
    case "installProgress":
      return { kind: "install-progress", progress: toInstallProgress(e.value) };
    case "registryEpoch":
      return { kind: "registry", epoch: Number(e.value) };
    default:
      return null;
  }
}

export interface PluginLogLineView {
  seq: number;
  timeMs: number | null;
  /** stderr, log or host. */
  source: string;
  level: string;
  text: string;
}

/** Where the daemon keeps plugins: the packages, and the parent of each plugin's data dir (<dataDir>/<name>). */
export interface PluginDirsView {
  pluginsDir: string;
  dataDir: string;
}

/** The daemon's plugin directories (plugin.list's, without the plugins). */
export async function pluginDirs(signal?: AbortSignal, conn: DaemonConnection = daemon): Promise<PluginDirsView> {
  const res = await read("plugin.list", {}, { conn, signal, select: ["pluginsDir", "dataDir"] });
  return { pluginsDir: res.pluginsDir, dataDir: res.dataDir };
}

/** Every installed plugin with its manifest's surfaces (plugin.list), for a window without the event stream. */
export async function listPlugins(signal?: AbortSignal, conn: DaemonConnection = daemon): Promise<PluginView[]> {
  const res = await read("plugin.list", {}, { conn, signal });
  return res.items.map(fromPluginRecord);
}

/** A secret a plugin keeps in the Keychain: its name and when it was set; never its value. */
export interface PluginSecretView {
  key: string;
  serviceOrigin?: string;
  updatedAtMs: number | null;
}

export function toSecretView(s: PluginSecret): PluginSecretView {
  return { key: s.key, updatedAtMs: ms(s.updatedAt), ...(s.serviceOrigin && { serviceOrigin: s.serviceOrigin }) };
}

/** plugin.secrets.list's JSON (internal/command PluginSecretList). */
interface SecretList {
  items: { key: string; updatedAt?: string; serviceOrigin?: string }[];
}

/** A plugin's secrets, names only (plugin.secrets.list), sorted by name. */
export async function listPluginSecrets(name: string, signal?: AbortSignal, conn: DaemonConnection = daemon): Promise<PluginSecretView[]> {
  const res = await invokeCommand("plugin.secrets.list", WINDOW, { plugin: name }, conn, { signal });
  const { items } = JSON.parse(res.resultJson) as SecretList;
  return items
    .map((s) => ({ key: s.key, updatedAtMs: at(s.updatedAt), ...(s.serviceOrigin && { serviceOrigin: s.serviceOrigin }) }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

function fromLogLine(l: LogLineRecord): PluginLogLineView {
  return { seq: l.seq, timeMs: at(l.createdAt), source: l.source, level: l.level ?? "", text: l.text };
}

/** The tail of a plugin's log (plugin.logs) and the log file's path. */
export async function pluginLogs(name: string, lines = 200, signal?: AbortSignal, conn: DaemonConnection = daemon): Promise<{ lines: PluginLogLineView[]; path: string }> {
  const res = await read("plugin.logs", { plugin: name, limit: lines }, { conn, signal });
  return { lines: res.items.map(fromLogLine), path: res.path };
}

/** What one plugin adds to new Claude threads, as applied. */
export interface PluginEnvironmentView {
  plugin: string;
  /** The variables' names: the daemon never sends a value (a plugin may push a secret). */
  env: string[];
  pathPrepend: string[];
  addDirs: string[];
  /** The threads that get it: those in these projects, and with noProject those without one. Null: every thread. */
  scope: { projects: string[]; noProject: boolean } | null;
  issues: string[];
  updatedAtMs: number | null;
}

function fromEnvironment(e: EnvironmentRecord): PluginEnvironmentView {
  return {
    plugin: e.plugin,
    env: [...e.variables],
    pathPrepend: [...e.pathPrepend],
    addDirs: [...e.addDirs],
    scope: e.scope ? { projects: [...e.scope.projects], noProject: e.scope.noProject ?? false } : null,
    issues: [...e.issues],
    updatedAtMs: at(e.updatedAt),
  };
}

/** Every plugin's contribution to new threads, as plugin.list gives it to who selects it. */
export async function pluginEnvironments(signal?: AbortSignal, conn: DaemonConnection = daemon): Promise<PluginEnvironmentView[]> {
  const res = await read("plugin.list", {}, { conn, signal, select: ["items.environment"] });
  return res.items.flatMap((p) => (p.environment ? [fromEnvironment(p.environment)] : []));
}

// ---------------------------------------------------------------------------------------
// Surfaces

/** The instance's host-side phase. */
export type SurfacePhaseView = "opening" | "live" | "not-responding" | "plugin-down" | "failed";

const phases: Record<SurfacePhase, SurfacePhaseView> = {
  [SurfacePhase.UNSPECIFIED]: "opening",
  [SurfacePhase.OPENING]: "opening",
  [SurfacePhase.LIVE]: "live",
  [SurfacePhase.NOT_RESPONDING]: "not-responding",
  [SurfacePhase.PLUGIN_DOWN]: "plugin-down",
  [SurfacePhase.FAILED]: "failed",
};

/** A plugin toast's level (pluginsdk's ToastSuccess…ToastError); attention is the app's warning. */
export type ToastLevel = "success" | "info" | "attention" | "error";
const toastLevels: readonly string[] = ["success", "info", "attention", "error"] satisfies ToastLevel[];

/** One update of a plugin's view (PageService.Open). */
export type SurfaceUpdateView =
  | { kind: "state"; instance: string; phase: SurfacePhaseView; message: string; pluginState: PluginStateView }
  /** page null: its JSON or its files did not arrive (never from a sane daemon). */
  | { kind: "view"; instance: string; version: number; page: PluginPage | null }
  /** `text` is the toast's title; `description`, when the plugin sent one, goes under it. */
  | { kind: "toast"; instance: string; level: ToastLevel; text: string; description?: string };

function documentAssets(p: FrontendPage | PageAssets, plugin = "") {
  // A package's files are kept once per session (packageFiles.ts), and a view comes without them
  // when the window said that it holds them (SurfaceRef.held_package).
  if ("packageSession" in p && p.packageSession && plugin) {
    const held = Object.keys(p.files).length ? rememberPackage(plugin, p.packageSession, p.files) : packageFiles(p.packageSession);
    const html = held?.htmls[p.entry];
    if (!held || html === undefined) return;
    return { html, bundle: { entry: p.entry, assets: held.assets } };
  }
  const html = p.files[p.entry];
  if (html?.mime !== "text/html") return;
  const assets: Record<string, { mime: string; data: string }> = {};
  for (const [path, asset] of Object.entries(p.files)) {
    if (asset.mime !== "text/html") assets[path] = { mime: asset.mime, data: base64Encode(asset.data) };
  }
  return { html: new TextDecoder().decode(html.data), bundle: { entry: p.entry, assets } };
}

/** A view's page. An executable's files come with the first view and when they change: `previous`
 * has them otherwise, so its document stays mounted under a fresh model. */
function toPage(v: SurfaceView, previous: PluginPage | undefined, plugin = "", since?: number): PluginPage | null {
  const p = JSON.parse(v.pageJson) as { key: string; title: string; summary?: string; model?: unknown; actions?: { name: string; label: string }[]; requests?: { name: string }[] };
  const own = v.frontend;
  const files = own ?? v.pageAssets;
  const doc = files ? documentAssets(files, plugin) : previous?.packaged && previous;
  if (!doc || !doc.bundle) return null;
  return {
    key: own?.entry ?? p.key, title: p.title, html: doc.html,
    model: own ? JSON.parse(own.contextJson) as unknown : p.model,
    actions: p.actions?.map((a) => a.name) ?? [],
    details: { ...(p.summary && { summary: p.summary }), labels: Object.fromEntries(p.actions?.map((a) => [a.name, a.label]) ?? []), ...(p.requests && { requests: p.requests.map((r) => r.name) }) },
    ...(v.preferencesId && { preferencesId: v.preferencesId }),
    ...(v.preferences && since !== undefined && { preferences: { state: v.preferences.stateJson, shared: v.preferences.sharedJson, since } }),
    bundle: files ? { ...doc.bundle, reads: files.reads, commands: files.commands, ...(own && { packageSession: own.packageSession, backgroundOwner: own.backgroundOwner }) } : doc.bundle,
    ...(!own && { packaged: true }),
  };
}

/** A request of the page on screen to its backend. `context` is the acting panel's, as an act's: the plugin learns which thread it came from. */
export async function requestPageBackend(req: {
  instance: string; binding: string; version: number; name: string; inputJson: string; context?: UiContextView | undefined;
}, signal: AbortSignal): Promise<PageResult<unknown>> {
  const c = await daemon.client(PageService);
  const { context, instance, binding, version, name, inputJson } = req;
  const { dataJson } = await c.backend({ page: pluginPageRef({ instance, binding, version }), name, inputJson, ...(context ? { context: toUiContext(context) } : {}) }, { signal, timeoutMs: 15000 });
  return { ok: true, data: JSON.parse(dataJson) as unknown };
}

export interface FrontendCall {
  instance: string; binding: string; version: number; command: string; argsJson: string; readOnly: boolean;
  /** For a read: the fields of the result that are wanted. Without any it is all of it. */
  select?: string[];
  /** The page's yes to the question the command asks first. */
  yes?: boolean;
  /** The command's dialog in the app asks the user, and the page waits for what they do there. */
  ask?: boolean;
  /** The command's picker in the app has the user pick, and the page gets what they picked. */
  pick?: boolean;
  /** For a read that nobody needs yet: the daemon keeps the answer for the next of the same, and this one has no data. */
  prefetch?: boolean;
  /** The layout tab that shows the page: the file that the user showed in a File tab is its view's
   * there, and in no other tab (file.show). */
  tabId?: string;
  /** The page's question (dialog.show) while its own dialog is on top, which the window found
   * (stores/pageDialogs.ts pageDialogOnTop): it opens over that dialog at once. */
  overPageDialog?: boolean;
}

/** A plugin page's read, as the window names it: FrontendCall without what only an act has. */
export type PluginRead = Omit<FrontendCall, "readOnly" | "yes" | "ask" | "pick" | "overPageDialog">;

/** What a plugin page's read answered: the value alone, null for none. */
export interface PluginReadReply { data: unknown; message: string }

const readReply = (dataJson: string): PluginReadReply => ({ message: "", data: dataJson ? JSON.parse(dataJson) as unknown : null });

/** How long the daemon's own answer at an action's limit may take to come back: the window waits that long past it. */
const answerMs = 5000;

/**
 * How long the window waits for a page's call of command: usualMs, and for an action that takes
 * longer than callMs (takesMs), such as a clone or the save dialog's answer, as much longer, with
 * time for the daemon's answer at its limit, which says whether what it started goes on.
 */
export function pageCallMs(command: string, usualMs: number): number {
  const takesMs = pageOperations.get(command)?.takesMs;
  return takesMs ? usualMs + takesMs - callMs + answerMs : usualMs;
}

/** A plugin page's read: CommandService.Invoke with the page, or a read ahead (PrefetchResource
 * with it). Its acts are runPageAct's. */
export async function readPluginPage(req: PluginRead, signal: AbortSignal): Promise<PluginReadReply> {
  const { instance, binding, version, command, argsJson, tabId } = req;
  const page = pluginPageRef({ instance, binding, version, tabId: tabId ?? "" });
  if (req.prefetch) {
    await prefetchPage(page, command, argsJson, signal);
    return readReply("");
  }
  return readReply(await readPage(page, command, argsJson, req.select, { signal, timeoutMs: pageCallMs(command, callMs) }));
}

/**
 * Reads `resource` ahead for the page of a tab that the window is about to open, as a page reads
 * ahead for itself (FrontendCall.prefetch): the daemon keeps it for the next read or watch of the
 * same (PluginService.PrefetchResource). threadId is that tab's thread, "" for none, which the
 * page's reads are of.
 */
export async function prefetchResource(resource: string, argsJson: string, threadId: string, signal: AbortSignal): Promise<void> {
  const c = await daemon.client(PluginService);
  await c.prefetchResource({ resource, argsJson, threadId }, { signal });
}

/** A page's own values and what all pages of its surface share, as JSON ("" for none). With
 * `change`, one of them is written instead: `state` replaced, the members of `shared` merged. */
export async function pagePreferences(instance: string, preferencesId: string, change: { state?: string; shared?: string } = {}, signal?: AbortSignal): Promise<{ state: string; shared: string }> {
  const c = await daemon.client(PageService);
  const preferences = change.state !== undefined || change.shared !== undefined ? { case: "preferences" as const, value: { stateJson: change.state, sharedJson: change.shared } } : undefined;
  const { stateJson, sharedJson } = await c.store({ page: pluginPageRef({ instance, binding: preferencesId }), ...(preferences && { change: preferences }) }, { signal });
  return { state: stateJson, shared: sharedJson };
}

/** An error a page did not catch, as a line of plain text. `failed`: it ended the page. */
export interface PageErrorReport { message: string; failed: boolean; count: number }

/** Tells the daemon all that went wrong in the document on screen, for the plugin's log and the CLI. None: it is a new one. */
export async function reportPageErrors(page: { instance: string; preferencesId: string; version: number }, errors: readonly PageErrorReport[]): Promise<void> {
  const c = await daemon.client(PageService);
  await c.report({ page: pluginPageRef({ instance: page.instance, binding: page.preferencesId, version: page.version }), errors: [...errors] }, { timeoutMs: 15000 });
}

export function toSurfaceUpdateView(u: SurfaceUpdate, previous?: PluginPage, plugin = "", since?: number): SurfaceUpdateView | null {
  const e = u.update;
  switch (e.case) {
    case "state":
      return { kind: "state", instance: e.value.instance, phase: phases[e.value.phase], message: e.value.message, pluginState: pluginStates[e.value.pluginState] };
    case "view":
      return { kind: "view", instance: e.value.instance, version: Number(e.value.version), page: toPage(e.value, previous, plugin, since) };
    case "toast":
      return {
        kind: "toast",
        instance: e.value.instance,
        level: toastLevels.includes(e.value.level) ? (e.value.level as ToastLevel) : "info",
        text: e.value.text,
        ...(e.value.description ? { description: e.value.description } : {}),
      };
    default:
      return null;
  }
}

/** Which surface, for which context (the scope's part of it is what the daemon reads). */
export interface SurfaceRefView {
  /** Saved item or PR scope. The daemon validates this against the manifest. */
  target?: string;
  plugin: string;
  surface: string;
  context: UiContextView;
  /** In place of the context: the key of an instance the daemon already has (<plugin>/<surface>/<scope id>). */
  instance?: string;
  /** The layout tab that shows it: a File tab's file that pages may not read opens only in the tab where the user showed it. */
  tabId?: string;
}

/**
 * The daemon refused a view of a File tab whose file pages may not read until the user shows it
 * there (FileNotShown): the tab offers Show in its place.
 */
export function isFileNotShown(err: unknown): boolean {
  return err instanceof ConnectError && err.findDetails(FileNotShownSchema).length > 0;
}

/**
 * The daemon refused a view of a File tab whose file pages may not read and the user may not show
 * them either (FileNeverShown): the tab says that it does not show the file, with nothing to retry.
 */
export function isFileNeverShown(err: unknown): boolean {
  return err instanceof ConnectError && err.findDetails(FileNeverShownSchema).length > 0;
}

/**
 * The daemon refused a page's call before any of it ran, as the page that it names is not the one
 * mounted any more (PageCallNotRun): it may go again with the next run's page.
 */
export function isPageCallNotRun(err: unknown): boolean {
  return err instanceof ConnectError && err.findDetails(PageCallNotRunSchema).length > 0;
}

/** Holds a surface instance open, yielding its updates (HEARTBEAT for heartbeats). */
export async function* watchSurface(ref: SurfaceRefView, signal: AbortSignal, conn: DaemonConnection = daemon): AsyncGenerator<SurfaceUpdateView | Heartbeat> {
  const c = await conn.client(PageService);
  // A model is never reused across subscriptions, including reconnects; a package's files are,
  // by their session, which names one package that does not change.
  let previous: PluginPage | undefined;
  const value = { plugin: ref.plugin, surface: ref.surface, context: toUiContext(ref.context), instance: ref.instance ?? "", target: ref.target ?? "", tabId: ref.tabId ?? "" };
  let held = heldPackage(ref.plugin);
  for (;;) {
    // Leaving the loop does not end a Connect stream (its iterable has no return): this does.
    const open = new AbortController();
    let lost = false;
    // Every view of this stream was sent after this.
    const since = performance.now();
    try {
      for await (const { update: u } of c.open({ page: { case: "plugin", value: { ...value, heldPackage: held } } }, { signal: AbortSignal.any([signal, open.signal]) })) {
        if (u.case === "heartbeat") yield HEARTBEAT;
        // The files the daemon left out were let go here since (the plugin went down in between):
        // the same open again, saying that none are held.
        if (held && u.case === "plugin" && filesLost(u.value)) {
          lost = true;
          break;
        }
        const v = u.case === "plugin" ? toSurfaceUpdateView(u.value, previous, ref.plugin, since) : null;
        if (v?.kind === "view") previous = v.page ?? undefined;
        if (v) yield v;
      }
    } finally {
      open.abort();
    }
    if (!lost) return;
    held = "";
  }
}

/** A view of a package whose files the daemon left out, and that this window no longer holds. */
function filesLost(u: SurfaceUpdate): boolean {
  const f = u.update.case === "view" ? u.update.value.frontend : undefined;
  return !!f?.packageSession && Object.keys(f.files).length === 0 && !packageFiles(f.packageSession);
}

/**
 * The package part of the page that the plugin's surface would draw, for a document loaded before
 * its tab exists (SurfaceRef.ahead): its entry and package session, with the files kept in
 * packageFiles.ts. The daemon sends nothing else, and opens nothing for it.
 */
export async function loadAhead(plugin: string, surface: string, signal: AbortSignal): Promise<{ entry: string; session: string } | null> {
  const c = await daemon.client(PageService);
  const value = { plugin, surface, instance: "", target: "", tabId: "", ahead: true };
  const open = new AbortController();
  try {
    for await (const { update: u } of c.open({ page: { case: "plugin", value } }, { signal: AbortSignal.any([signal, open.signal]) })) {
      const f = u.case === "plugin" && u.value.update.case === "view" ? u.value.update.value.frontend : undefined;
      if (!f?.packageSession) continue;
      rememberPackage(plugin, f.packageSession, f.files);
      return { entry: f.entry, session: f.packageSession };
    }
    return null;
  } finally {
    open.abort();
  }
}

export interface ActRequestView {
  /** The plugin and the view whose page it is. */
  plugin: string;
  surface: string;
  instance: string;
  /** The page version acted on. */
  version: number;
  /** The page action's key. */
  action: string;
  /** The acting panel's context: the plugin learns which thread a click came from. */
  context?: UiContextView;
}

/**
 * Runs one of the page's actions on the instance on screen (plugin.act --instance, the window's
 * own), with the panel's context; rejects with the plugin's message.
 */
export async function actOnSurface(req: ActRequestView, conn: DaemonConnection = daemon): Promise<number> {
  const args = { plugin: req.plugin, view: req.surface, action: req.action, instance: req.instance, version: String(req.version) };
  const res = await invokeCommand("plugin.act", req.context ?? WINDOW, args, conn);
  return (JSON.parse(res.resultJson) as { version: number }).version;
}

// ---------------------------------------------------------------------------------------
// Registries: Browse, install progress

/** Where an installed package came from. */
export interface PluginInstallView {
  /** registry, github, path or bundled. */
  kind: string;
  /** The registry's URL, owner/repo, or the linked folder. */
  source: string;
  version: string;
  sha256: string;
  installedAtMs: number | null;
}

export type InstallPhaseView = "resolving" | "downloading" | "verifying" | "extracting" | "installing" | "done" | "failed" | "unknown";

const installPhases: Record<PluginInstallPhase, InstallPhaseView> = {
  [PluginInstallPhase.UNSPECIFIED]: "unknown",
  [PluginInstallPhase.RESOLVING]: "resolving",
  [PluginInstallPhase.DOWNLOADING]: "downloading",
  [PluginInstallPhase.VERIFYING]: "verifying",
  [PluginInstallPhase.EXTRACTING]: "extracting",
  [PluginInstallPhase.INSTALLING]: "installing",
  [PluginInstallPhase.DONE]: "done",
  [PluginInstallPhase.FAILED]: "failed",
};

/** One step of an install: phase, the daemon's words (or the failure), bytes downloaded. */
export interface InstallProgressView {
  /** What was asked for: a registry name, owner/repo or a folder. */
  ref: string;
  /** The plugin, once resolved (else ""). */
  name: string;
  version: string;
  phase: InstallPhaseView;
  message: string;
  bytes: number;
}

export function toInstallProgress(p: PluginInstallProgress): InstallProgressView {
  return { ref: p.ref, name: p.name, version: p.version, phase: installPhases[p.phase], message: p.message, bytes: Number(p.bytes) };
}

/** One registry's state after the last read. */
export interface RegistryView {
  url: string;
  fetchedAtMs: number | null;
  cached: boolean;
  /** The last fetch's failure ("" when it worked). */
  error: string;
  plugins: number;
  issues: string[];
}

function toRegistry(r: PluginRegistry): RegistryView {
  return { url: r.url, fetchedAtMs: ms(r.fetchedAt), cached: r.cached, error: r.error, plugins: r.plugins, issues: [...r.issues] };
}

/** A plugin a registry lists (its latest version) and what is installed of it. */
export interface IndexEntryView {
  /** Shipped with this app and restorable without a download. */
  bundled?: boolean;
  name: string;
  displayName: string;
  description: string;
  /** The source repository, owner/name on github.com ("" when the entry has none). */
  repo: string;
  version: string;
  /** The registry listing it. */
  registry: string;
  /** There is a build for this machine. */
  available: boolean;
  /** The installed version, null when it is not installed. */
  installedVersion: string | null;
  /** The daemon's decision of what the row offers: Install only when not-installed, Update only when update. */
  relation: EntryRelation;
  /** Where the installed plugin came from, short ("127.0.0.1:8765/index.json", "o/repo"); set only for other-source. */
  installedFrom: string;
  /** This Code Foundry does not run the version: neither Install nor Update is offered, whatever relation says. */
  needsUpdate: UpdateNeed | null;
  /** With needsUpdate "app": the versions to say so with. */
  needsHost: HostNeedView | null;
}

/**
 * How an entry stands to the installed plugin of its name (PluginIndexRelation): not
 * installed; installed (or updatable) from this entry's own source; a dev link; or
 * installed from another source, which this entry neither installs over nor updates.
 */
export type EntryRelation = "not-installed" | "installed" | "update" | "dev" | "other-source";

const entryRelations: Record<PluginIndexRelation, EntryRelation> = {
  [PluginIndexRelation.UNSPECIFIED]: "not-installed",
  [PluginIndexRelation.NOT_INSTALLED]: "not-installed",
  [PluginIndexRelation.INSTALLED]: "installed",
  [PluginIndexRelation.UPDATE]: "update",
  [PluginIndexRelation.DEV]: "dev",
  [PluginIndexRelation.OTHER_SOURCE]: "other-source",
};

export function toIndexEntry(e: PluginIndexEntry): IndexEntryView {
  return {
    name: e.name,
    displayName: e.displayName || e.name,
    description: e.description,
    repo: e.repo,
    version: e.version,
    registry: e.registry,
    bundled: e.bundled,
    available: e.available,
    installedVersion: e.installed ? e.installed.version : null,
    relation: entryRelations[e.relation],
    installedFrom: e.installedFrom,
    needsUpdate: toUpdateNeed(e.needsUpdate),
    needsHost: toHostNeed(e.needsHost),
  };
}

/** Every registry's plugins merged by name, the registries' states, and this machine's platform. */
export interface BrowseView {
  entries: IndexEntryView[];
  registries: RegistryView[];
  platform: string;
}

export function toBrowse(r: BrowsePluginsResponse): BrowseView {
  return { entries: r.entries.map(toIndexEntry), registries: r.registries.map(toRegistry), platform: r.platform };
}

function fromOffer(e: PluginOffer): IndexEntryView {
  return {
    name: e.name,
    displayName: e.displayName || e.name,
    description: e.description ?? "",
    repo: e.repo ?? "",
    version: e.version,
    registry: e.registry,
    bundled: e.bundled ?? false,
    available: e.available,
    installedVersion: e.installedVersion ?? null,
    relation: e.relation,
    installedFrom: e.installedFrom ?? "",
    needsUpdate: e.needsUpdate ?? null,
    needsHost: e.needsHost ? { version: e.needsHost.version, minHostVersion: e.needsHost.minHostVersion ?? "", hostVersion: e.needsHost.hostVersion } : null,
  };
}

function fromRegistry(r: RegistryRecord): RegistryView {
  return { url: r.url, fetchedAtMs: at(r.fetchedAt), cached: r.cached ?? false, error: r.error ?? "", plugins: r.plugins, issues: [...r.issues] };
}

/** Every registry's plugins (plugin.search): from each registry's cache (1 h) unless refresh. */
export async function browsePlugins(refresh = false, signal?: AbortSignal, conn: DaemonConnection = daemon): Promise<BrowseView> {
  const res = await read("plugin.search", refresh ? { fresh: true } : {}, { conn, signal });
  return { entries: res.entries.map(fromOffer), registries: res.registries.map(fromRegistry), platform: res.platform };
}

/** What plugin.install's result JSON (command.InstallPluginResult) says of the plugin now. */
export interface InstallOutcomeView {
  bundled: boolean;
  name: string;
  version: string;
  changed: boolean;
  enabled: boolean;
  needsConsent: boolean;
}

/** What plugin.install did, from its JSON ({plugin, changed, ...}); null when it is not that. */
export function installOutcome(resultJson: string): InstallOutcomeView | null {
  try {
    const r = JSON.parse(resultJson) as { plugin?: PluginDetails; changed?: boolean } | null;
    const p = r?.plugin;
    if (!p) return null;
    return { bundled: p.install?.kind === "bundled", name: p.name, version: p.version ?? "", changed: r.changed === true, enabled: p.enabled, needsConsent: p.needsConsent };
  } catch {
    return null;
  }
}

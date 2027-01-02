/**
 * The plugin store in the mock daemon (internal/store/plugin Manager, as PluginService
 * serves it): the installed plugins and their manifests, enable/disable/restart with the
 * states they pass through, consent and its digest, logs, secrets, the session
 * environment, plugin health cards, install/update/uninstall, folder links, and the
 * surfaces: their scopes, instances (opened, closed and reopened as their context comes
 * and goes), GetSurface and acts checked against the view version they name.
 *
 *   hello         running, dev (plugins/examples/hello/plugin.json, the real manifest);
 *                 surfaces demo (any thread), pinned (a thread the demo's Pin button
 *                 pinned) and checks (a thread's pull request whose checks GitHub Actions runs)
 *   crasher       crashed (restarts 3, last error)
 *   acme-data     disabled, never consented: enabling asks (the consent text); once
 *                 enabled its global "access" surface shows
 *   test-watcher  running, installed from the fixture registry (0.0.9, 0.1.0 offered); a
 *                 global surface "runs" (a pane's "+" menu lists it under Plugins)
 *   six more      running, no commands or surfaces: a longer Settings → Plugins list
 *
 * What the plugins' pages show and do is mock/plugins.ts; the registry is mock/pluginRegistry.ts.
 */
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { posix } from "node:path";
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import { ArgType, CallOrigin, UiContextSchema, type UiContext } from "../src/gen/codefoundry/v1/command_pb";
import {
  PageCallFailureSchema,
  PluginDevBuildSchema,
  PluginDevBuildState,
  PluginInstallPhase,
  PluginState,
  PluginUpdateNeed,
  SurfacePhase,
  type PluginEnvironmentSchema,
  type PluginLogLineSchema,
  type PluginSchema,
  type ShotSurfaceResponseSchema,
  type SurfaceActRequest,
  type SurfaceRef,
} from "../src/gen/codefoundry/v1/plugin_pb";
import type { Command, PickerResult, QuestionResult } from "../src/pagelib/operations";
import { viewRoles } from "../src/api/viewRoles";
import { bundledPlugin, isBundled } from "./bundled";
import { formatCall } from "./call";
import type { ArgDef, CommandEntry } from "./command";
import type { EmitResult } from "./emit";
import { CommandError } from "./errors";
import { drawnBy } from "./drawnBy";
import { fileGlobsPattern } from "./fileGlobs";
import { folderInfo, HOME } from "./filesystem";
import type { DeclaredArg, DeclaredCommand } from "./gen";
import type { InvokeOut } from "./gitops";
import { goJSON } from "./goJson";
import { Hub } from "./hub";
import { pageRefused } from "./fsRules";
import { askingThread, confirmDigest as confirmDigestOf, goQuote, normalizePullRequestRef, takesKeyboard, type CallContext } from "./invoke";
import { nowCalled, pageNotRun, pageReadFailed } from "./pageReadFailed";
import type { PageCaller } from "./pageResources";
import { predicateIssues } from "./pluginPredicate";
import { loadManifest, readManifest, type PluginSource, type UpdateNeed } from "./pluginSource";
import { newer } from "./pluginValidate";
import { ACME_REGISTRY, FIXTURE_REGISTRY, MockRegistry, sourceLabel, type Entry, type PluginEventInit } from "./pluginRegistry";
import { frontendOnly, PagePreferences, pageView, placeTarget, targetKinds, type PageContext, type TargetDeps } from "./pluginPages";
import {
  consentParts,
  consentText,
  consentWords,
  devFolder,
  displayName,
  HELLO_DEV_PATH,
  helloManifest,
  manifest,
  originWords,
  skillName,
  wakeSubscribeLine,
  type ConsentParts,
  type Manifest,
  type ManifestSurface,
} from "./pluginManifests";
import { backendOf, HELLO_TERMINAL, HELLO_THREAD, SurfaceInstance, type PageHost, type SurfaceUpdateInit } from "./plugins";
import { threadsWords, type InstallInit, type SurfaceInit, type UninstallFacts, type UpdateInit } from "./pluginFormat";
import { describeWake, HelloTicker, resolveWake, type WakePlugin } from "./pluginWakes";
import type { MockNotificationAction } from "./notifications";
import { navigated } from "./navigated";
import { surfaceShotError, type MockShots } from "./shots";

export type { PluginEventInit } from "./pluginRegistry";
export { HELLO_TERMINAL, HELLO_THREAD };

type PluginInit = MessageInitShape<typeof PluginSchema>;
type EnvironmentInit = MessageInitShape<typeof PluginEnvironmentSchema>;
type LogLineInit = MessageInitShape<typeof PluginLogLineSchema>;

/** InstallInit's fields other than the plugin and its consent. */
interface InstallFields {
  kind: string;
  source: string;
  version: string;
  previousVersion: string;
  changed: boolean;
  warnings: string[];
  removedThreadIds?: string[];
}

/** The daemon's home for the plugin directories (PluginService.List). */
export const MOCK_HOME = `${HOME}/.code-foundry`;

/** The store's sentinel errors as connect errors: the message carries the sentinel's words, as pluginError's does. */
function notFound(msg: string): ConnectError {
  return new ConnectError(`not found: ${msg}`, Code.NotFound);
}
function invalid(msg: string): ConnectError {
  return new ConnectError(`invalid argument: ${msg}`, Code.InvalidArgument);
}
function precondition(msg: string): ConnectError {
  return new ConnectError(`failed precondition: ${msg}`, Code.FailedPrecondition);
}
/** ErrFailedPrecondition marked with refuse.Changed: what the user was asked about moved on since. */
function changedPrecondition(msg: string): ConnectError {
  return new ConnectError(`failed precondition: ${msg}`, Code.FailedPrecondition, undefined, [{ desc: PageCallFailureSchema, value: { code: "changed" } }]);
}

/** command.TakeoverError: a name another source's plugin left its data behind under, which plugin.install asks about. */
export interface Takeover {
  name: string;
  from: string;
  to: string;
  inherits: string;
}

/** The refusal of a takeover, which carries it (a ConnectError subclass would match every ConnectError). */
function takeoverError(t: Takeover): ConnectError & { takeover: Takeover } {
  const err = precondition(
    `plugin ${t.name} came from ${t.from}, and a package from ${t.to} would inherit ${t.inherits}; --force deletes them and starts it fresh (it asks for consent again), or run \`code-foundry plugin uninstall ${t.name} --purge\` first`,
  );
  return Object.assign(err, { takeover: t });
}

/** The takeover err refuses, or null for any other error. */
export function takeoverOf(err: unknown): Takeover | null {
  return err instanceof ConnectError && "takeover" in err ? (err as { takeover: Takeover }).takeover : null;
}

/** plainWords: an error as the user reads it, without its code or the sentinel it leads with. */
function plainWords(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).replace(/^\[\w+\] /, "").replace(/^(not found|invalid argument|failed precondition): /, "");
}

/** registry.ValidName (namePattern): lowercase letters, digits and hyphens, not a hyphen first, at most 64. */
export const VALID_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** registry.ValidVersion: X.Y.Z. */
const VALID_VERSION = /^\d+\.\d+\.\d+$/;
/** secretKeyPattern. */
const SECRET_KEY = /^[A-Za-z0-9._-]{1,128}$/;

/** staleVersionError. */
function staleVersion(): ConnectError {
  return new ConnectError("the page changed before this action reached it; try again", Code.FailedPrecondition);
}

/** Runs a backend's code: what it throws is the plugin's refusal (ErrPluginRefused). */
async function refusals<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    throw new ConnectError(`plugin refused: ${err instanceof ConnectError ? err.rawMessage : err instanceof Error ? err.message : String(err)}`, Code.Aborted);
  }
}

/** Go's %q of a string. */
function q(s: string): string {
  return JSON.stringify(s);
}

/** "a, b and c". */
function andList(w: string[]): string {
  if (w.length <= 1) return w.join("");
  return `${w.slice(0, -1).join(", ")} and ${w[w.length - 1] ?? ""}`;
}

/** time.Duration's String for whole seconds ("4s", "1m4s"). */
function goSeconds(ms: number): string {
  const s = Math.max(Math.round(ms / 1000), 0);
  return s < 60 ? `${String(s)}s` : `${String(Math.floor(s / 60))}m${String(s % 60)}s`;
}

interface LogLine {
  seq: bigint;
  time: Date;
  source: string;
  level: string;
  text: string;
}

/** InstallRecord: where plugin install got a package. */
interface InstallRecord {
  kind: string;
  source: string;
  version: string;
  sha256: string;
  /** None for a bundled package, which comes with the app (bundle.record). */
  installedAt: Date | null;
}

/** The plugin's row: consent and where the consent belongs; it outlives an uninstall until a purge. */
interface Row {
  consentedAt: Date | null;
  origin: string;
}

/** discover's view of a plugin's folder (found). */
interface Found {
  m: Manifest;
  err: string;
  warnings?: string[];
  needs?: UpdateNeed;
  forAuthor?: string;
}

/** The built-in views by kind, as internal/store/plugin's builtin.go has them. A package named here
 * is always on, asks nothing and stays; one in plugins/bundled is there from the start (bundledBuiltIns). */
const appBuiltIns: Readonly<Record<string, { package: string; surface: string }>> = {
  prs: { package: "pull-requests", surface: "queue" },
  pr: { package: "pull-requests", surface: "detail" },
  file: { package: "file-viewer", surface: "file" },
  diff: { package: "diff-viewer", surface: "diff" },
  projects: { package: "projects", surface: "page" },
  project: { package: "projects", surface: "project" },
  workspace: { package: "projects", surface: "workspace" },
};
export const mockBuiltIns: Record<string, { package: string; surface: string }> = { ...appBuiltIns };

/** A daemon that left these views' built-ins out as it started, as builtInPackages does with an
 * entry that is not valid (POST /__mock/built-ins?left-out=projects): the store no longer lists
 * their packages (MockPlugins.builtInsChanged), and the tab has the app's card in its place. The
 * reset puts them back. */
export function builtInsLeftOut(kinds: readonly string[]): void {
  const unknown = kinds.filter((kind) => !Object.hasOwn(appBuiltIns, kind));
  if (unknown.length > 0) throw new Error(`no built-in for ${unknown.join(", ")}: the kinds are ${Object.keys(appBuiltIns).join(", ")}`);
  for (const kind of kinds) Reflect.deleteProperty(mockBuiltIns, kind);
}

export function resetBuiltIns(): void {
  for (const kind of Object.keys(mockBuiltIns)) Reflect.deleteProperty(mockBuiltIns, kind);
  Object.assign(mockBuiltIns, appBuiltIns);
}

/** The surfaces of a package that are built-ins, with their views. */
function builtInOf(name: string): Record<string, string> {
  return Object.fromEntries(Object.entries(mockBuiltIns).filter(([, b]) => b.package === name).map(([kind, b]) => [b.surface, kind]));
}

/** Whether name is the package of a built-in view (Manager.isBuiltIn). */
export function isBuiltInPackage(name: string): boolean {
  return Object.keys(builtInOf(name)).length > 0;
}

/** What plugin.enable with enabled false and plugin.uninstall say of a built-in (Manager.refuseBuiltIn). */
function refuseBuiltIn(name: string, doing: string): void {
  if (!isBuiltInPackage(name)) return;
  throw precondition(`${name} comes with Code Foundry and draws one of its views, so it cannot be ${doing}. To change it, copy it (Create editable copy in Settings › Plugins, or plugin new <name> --from ${name}) and choose the copy in Settings › Plugins › Default views`);
}

interface MockPlugin {
  name: string;
  manifest: Manifest;
  state: PluginState;
  enabled: boolean;
  dev: boolean;
  devPath: string;
  devWatch: boolean;
  devBuild: string;
  lastError: string;
  restarts: number;
  pid: number;
  startedAt: Date | null;
  nextRestartAt: Date | null;
  /** The protocol the plugin's handshake said (0 before its first start). */
  protocol: number;
  install: InstallRecord | null;
  /** The entry's load error: its plugin.json did not load ("manifest: …"); List shows it as the last error. */
  loadErr?: string;
  /** What has to be updated when the load error is that another Code Foundry runs it: INCOMPATIBLE. */
  needs?: UpdateNeed;
  /** ParseManifest's warnings for its plugin.json (unknown fields): the first of its Issues. */
  warnings?: string[];
  /** What the last start's initialize answered; kept while it is down, as startedAt is. */
}

/** A thread as the surfaces' scopes and when clauses read it (factEnv). */
export interface ThreadFacts {
  id: string;
  archived: boolean;
  projectId: string;
  worktreePath: string;
  workspaceId: string;
  pr?: { slug: string; number: number; url: string };
}

export interface PluginDeps {
  publish: (ev: PluginEventInit) => void;
  /** A plugin's host/invoke: a registry command run with the plugin's origin (hello's open shows the demo). */
  invoke?: (name: string, args: Record<string, string>, ctx: UiContext) => string | Promise<InvokeOut>;
  /** thread.send (hello's send command, and what its demo asks the assistant). */
  sendToThread: (id: string, text: string) => void;
  /** Questions.UserRan: the user ran one of the plugin's commands (questions.ts). */
  userRan?: (plugin: string) => void;
  /** The plugins.registries setting (mock/pluginRegistry.ts). */
  registries: () => string[];
  /** This Code Foundry's version (the mock updater's), for plugins needing a newer one. */
  hostVersion: () => string;
  /** UiIntent ShowView, to the windows: how many got it. */
  showView: (name: string) => EmitResult;
  /**
   * Opens a tab in the layout by the placement rules, or in `pane` (the daemon's plugin.TabOpener):
   * a thread surface's show command opens its tab linked to the thread, and any surface's given
   * --pane (a pane's "+" menu) opens there; without it, the command sends its ShowView.
   */
  openTab: (tab: { kind: string; thread: string; title: string }, focus: boolean, pane?: string, by?: string, keyboard?: boolean) => { space?: string; pane?: string; tab?: string; existing?: boolean; rev: number };
  thread: (id: string) => ThreadFacts | undefined;
  projectExists: (id: string) => boolean;
  workspaceExists: (id: string) => boolean;
  /** The ids of the threads an owner has, archived ones too. */
  ownedThreads: (owner: string) => string[];
  archiveThread: (id: string) => void;
  removeThread: (id: string) => void;
  /** The ids of the terminals labelled for a plugin. */
  pluginTerminals: (name: string) => string[];
  /** The total of thread.list with no arguments: what hello watches. */
  threadTotal: () => number;
  /** hello's clock terminal (running, started when it is not) and its plain text with the scrollback. */
  helloShell: () => { id: string; text: string; rows: number };
  closeTerminal: (id: string) => void;
  /** The bell, for plugin health cards (source "plugins") and a plugin's own notifications (source = its name). */
  notes: {
    post: (p: { source: string; key: string; level: "warning" | "error"; title: string; body: string; actions: MockNotificationAction[] }) => void;
    /** A plugin's own Notify: the key, the outcome and the status. */
    pluginPost: (p: { source: string; key: string; level: string; title: string; body?: string; threadId: string; timeSensitive?: boolean; actions?: { label: string; kind: "command" | "open"; arg: string; args?: Record<string, string>; resolves: boolean }[] }) => { key: string; outcome: string; status: string };
    /** A plugin's WithdrawNotification: whether one was active. */
    withdrawActive: (source: string, key: string) => boolean;
    keys: (source: string) => string[];
    retire: (source: string, key: string) => void;
    withdrawAll: (source: string) => number;
  };
  /** Ends the event snoozes waiting on the plugin's wake sources; how many. */
  endWakes: (plugin: string, display: string, why: string) => number;
  /** What is at a plugin's folder on the mock disk (mock/pluginSource.ts). */
  pluginSource?: (dir: string) => PluginSource;
  /** Whether the mock disk has a file at the path (POST /__mock/fs/write). */
  fileOnDisk?: (path: string) => boolean;
  /** The files under a folder of the mock disk, by path in it, for a page plugin's document. */
  diskFiles?: (dir: string) => Record<string, Uint8Array>;
  /** fsx.RealPath on the mock disk: where a path's links lead. */
  realOf?: (path: string) => string;
  /** PageLinks.hold: the addresses a page's file.stat has work until the returned function is called. */
  holdPage?: (view: string) => () => void;
  /** The registered checkout that holds a path. */
  checkout: TargetDeps["checkout"];
  /** The files that the user showed to a File tab's view. */
  fileGrants?: TargetDeps["fileGrants"];
  /** The window's layout tab called id: a Gallery tab's images. */
  tabOf?: TargetDeps["tabOf"];
  /** The thread store's FirePlugin: the subscriptions to the source whose args match woken; how many. */
  fireWake?: (plugin: string, display: string, source: string, match: Record<string, string>, title: string, payload: unknown) => number;
}

/** devBuildCommand: the dev watch's build, "make build" unless set. */
function devBuildCommand(b: string): string {
  return b || "make build";
}

function filler(name: string, display: string, version: string, description: string, wakes: Manifest["wakes"] = []): Manifest {
  return manifest({ name, displayName: display, version, description, wakes });
}

function seedPlugins(): { plugins: MockPlugin[]; rows: Map<string, Row> } {
  const started = new Date(Date.now() - 12 * 60_000);
  const installedAt = new Date(Date.now() - 6 * 86_400_000);
  const base = (m: Manifest, over: Partial<MockPlugin>): MockPlugin => ({
    name: m.name,
    manifest: m,
    state: PluginState.RUNNING,
    enabled: true,
    dev: false,
    devPath: "",
    devWatch: false,
    devBuild: "",
    lastError: "",
    restarts: 0,
    pid: 0,
    startedAt: started,
    nextRestartAt: null,
    protocol: 2,
    install: null,
    ...over,
  });
  const reg = (source: string, version: string): InstallRecord => ({ kind: "registry", source, version, sha256: "0".repeat(64), installedAt });
  const acme = manifest({
    name: "acme-data",
    displayName: "Acme Data",
    version: "1.2.0",
    description: "Signs you in to Acme's data warehouse and gives new threads a read-only token.",
    sessionEnv: true,
    surfaces: [{ id: "access", title: "Data access", icon: "database", scope: "global", entry: "ui/index.html" }],
  });
  const threadArg = { name: "thread", context: "thread", description: "The thread" };
  const crasher = manifest({ name: "crasher", displayName: "Crasher", version: "0.0.1", description: "Exits at start: a plugin the daemon keeps restarting." });
  const watcher = manifest({
    name: "test-watcher",
    displayName: "Test Watcher",
    version: "0.0.9",
    description: "Runs the project's tests in a thread's worktree whenever files change, shows failures and output in a tab beside the thread, tells the thread while tests fail, and sends failures to Claude.",
    surfaces: [{ id: "runs", title: "Test runs", icon: "flask-conical", scope: "global", entry: "ui/index.html" }],
    wakes: [{ name: "tests-finished", title: "Tests finished" }],
    skills: "skills",
    skillList: [
      { folder: "test-watcher", description: "Run the tests, read failures, and wait for a run to finish instead of polling." },
      { folder: "setup", description: "Find and set the test command for a project." },
    ],
    // In every thread's menu (Plugins ▸), as the sketches show them.
    commands: [
      { name: "run", title: "Run Tests Now", description: "Run the tests in a thread's worktree now.", args: [threadArg], menus: ["thread"] },
      { name: "send-failures", title: "Send Test Failures to Claude", description: "Send the last run's failures to a thread.", args: [threadArg], menus: ["thread"] },
      { name: "stop", title: "Stop Watching", description: "Stop running a thread's tests on change.", confirm: "Stop watching this thread's tests?", args: [threadArg], menus: ["thread"] },
    ],
  });
  const hello = helloManifest();
  const fillers: [Manifest, string][] = [
    [filler("linear-sync", "Linear Sync", "1.2.0", "Mirrors a thread's linked issues and posts when a pull request merges."), FIXTURE_REGISTRY],
    [filler("sentry-feed", "Sentry Feed", "0.4.2", "Shows new issues for the thread's project in a tab beside it."), ACME_REGISTRY],
    [filler("disk-watch", "Disk Watch", "0.2.1", "Warns before a worktree fills the disk.", [{ name: "low", title: "Disk low" }]), ACME_REGISTRY],
    [filler("pager-bridge", "Pager Bridge", "2.0.3", "Opens a thread when an incident pages you and links it back."), ACME_REGISTRY],
    [filler("flag-audit", "Flag Audit", "0.7.0", "Lists feature flags a branch touches and who owns them."), ACME_REGISTRY],
    [filler("doc-preview", "Doc Preview", "1.0.4", "Renders the docs a branch changes and keeps them beside the diff.", [{ name: "deploy", title: "Preview deployed" }]), ACME_REGISTRY],
  ];
  const plugins = [
    base(acme, { state: PluginState.DISABLED, enabled: false, startedAt: null, protocol: 0, install: reg(ACME_REGISTRY, "1.2.0") }),
    base(crasher, { state: PluginState.CRASHED, lastError: "exited with status 1: crasher: cannot read config", restarts: 3, startedAt: null }),
    base(hello, { dev: true, devPath: HELLO_DEV_PATH, pid: 48213, install: { kind: "path", source: HELLO_DEV_PATH, version: hello.version, sha256: "", installedAt } }),
    base(watcher, { pid: 48344, install: reg(FIXTURE_REGISTRY, "0.0.9") }),
    ...fillers.map(([m, source], i) => base(m, { pid: 48400 + i, install: reg(source, m.version) })),
  ];
  plugins.push(...bundledBuiltIns(new Set(plugins.map((p) => p.name))).map((m) => base(m, { protocol: m.protocol ?? 1, install: bundledRecord(m) })));
  // A plugin that has started keeps what its initialize answered.
  const rows = new Map<string, Row>();
  for (const p of plugins) {
    // A built-in asks nothing (bundled.go includeBuiltIn).
    if (!p.enabled || p.install?.kind === "bundled") continue;
    const origin = p.dev ? `path:${p.devPath}` : `registry:${p.install?.source ?? ""}`;
    rows.set(p.name, { consentedAt: new Date(started.getTime() - 86_400_000), origin });
  }
  return { plugins, rows };
}

/** What a bundled package's install says (bundle.record). */
const bundledRecord = (m: Manifest): InstallRecord => ({ kind: "bundled", source: "Code Foundry", version: m.version, sha256: "", installedAt: null });

/**
 * The packages of the built-in views that come with the app (bundled.go includeBuiltIn): read from
 * plugins/bundled/<name> as built, always there, on and with nothing to consent to. `seeded`: the
 * mock's own plugins, of which a test may name one as a built-in instead.
 */
function bundledBuiltIns(seeded: ReadonlySet<string>): Manifest[] {
  const names = new Set(Object.values(mockBuiltIns).map((b) => b.package));
  return [...names].filter((name) => !seeded.has(name) && isBundled(name)).map(bundledManifest);
}

/** A bundled package's plugin.json, as the store reads it. */
function bundledManifest(name: string): Manifest {
  return readManifest(bundledPlugin(name)["plugin.json"] ?? "").m;
}

/** A bundled package's files, as pageView takes them, and the package session they make: the same files, the same session. */
function bundledPackage(name: string): { files: Record<string, Uint8Array>; session: string } {
  const encoder = new TextEncoder();
  const hash = createHash("sha256");
  const files = Object.fromEntries(Object.entries(bundledPlugin(name)).sort(([a], [b]) => a.localeCompare(b)).map(([path, text]) => {
    hash.update(`${path}\0${text}\0`);
    return [path, encoder.encode(text)];
  }));
  return { files, session: `${name}-${hash.digest("hex").slice(0, 16)}` };
}

/** Secrets the plugins keep in the Keychain, names only (PluginService.ListSecrets). */
function seedSecrets(): Map<string, { key: string; updatedAt: Date }[]> {
  const ago = (ms: number) => new Date(Date.now() - ms);
  return new Map([
    ["hello", [{ key: "word", updatedAt: ago(2 * 3_600_000) }]],
    [
      "acme-data",
      [
        { key: "token", updatedAt: ago(3 * 86_400_000) },
        { key: "refresh-token", updatedAt: ago(3 * 86_400_000) },
      ],
    ],
  ]);
}

/** A log as the plugin's has it at the mock's start. */
function seedLog(p: MockPlugin): LogLine[] {
  const t = (ago: number) => new Date(Date.now() - ago * 1000);
  const line = (i: number, ago: number, source: string, level: string, text: string): LogLine => ({ seq: BigInt(i), time: t(ago), source, level, text });
  if (p.state === PluginState.CRASHED)
    return [
      line(1, 40, "host", "", `starting ${p.name} ${p.manifest.version} (pid 4210)`),
      line(2, 40, "stderr", "", "crasher: cannot read config"),
      line(3, 39, "host", "", p.lastError),
      line(4, 39, "host", "", "restarting in 4s"),
    ];
  if (!p.enabled) return [];
  return [
    line(1, 720, "host", "", `starting ${p.name} ${p.manifest.version} (pid ${String(p.pid)})`),
    line(2, 720, "host", "", "running"),
    line(3, 719, "log", "info", `${p.name} is up data_dir=${MOCK_HOME}/plugin-data/${p.name} dev=${String(p.dev)} host=dev`),
    line(4, 30, "log", "warning", "the demo backend is slow today"),
  ];
}

/** An availability: ok, or why not (unknown: a fact it reads is not known yet). */
interface Availability {
  ok: boolean;
  unknown?: boolean;
  reason: string;
}

/** One open (or closed) surface instance, and what it was opened for. */
interface Instance {
  key: string;
  plugin: string;
  surface: string;
  ref: SurfaceRef;
  view: SurfaceInstance;
  watchers: number;
  /** Closed: its context went away (closed: <why>), its plugin stopped, or no one watched it for the grace. */
  closed: boolean;
  grace: ReturnType<typeof setTimeout> | null;
  /** The context that its target gives, which is part of its key. */
  told?: PageContext;
  /** Aborted when the target is another instance's now: its watchers go on with that one. */
  moved: AbortController;
}

/** commandToProto: a context-bound arg's description, as List gives it, says its default (ContextField.Describe). */
function listed(desc: string, context: string | undefined): string {
  if (!context || desc.includes("(default:")) return desc;
  if (context === "pr") return `${desc} (default: the pull request tab, else the active thread's pull request)`;
  return `${desc} (default: the active ${context})`;
}

/** surface.go SurfaceGrace: an instance no one watches closes after this. */
const SURFACE_GRACE_MS = 10 * 60_000;
/** How soon a surface whose context went away closes (surface_close.go). */
const CLOSE_DELAY_MS = 250;
/** How long a plugin takes to answer its handshake: STARTING to RUNNING. */
const START_MS = 300;
/** How long stopping takes: STOPPING to its final state. */
const STOP_MS = 100;

const DEFAULT_SURFACE_WAIT_MS = 10_000;
const GET_SURFACE_SETTLE_MS = 200;
const MAX_SURFACE_SETTLE_MS = 30_000;

/** ShotSurface's and plugin.check's viewport bounds (internal/shot). */
export const SHOT = { minWidth: 280, maxWidth: 1600, minHeight: 200, maxHeight: 4000, width: 420, height: 900 };

export class MockPlugins {
  private plugins = new Map<string, MockPlugin>();
  private rows = new Map<string, Row>();
  /** The skills turned off, by plugin, by folder (Options.SkillChoices): test-watcher's setup is off in the seed. */
  private skillOff = new Map<string, Set<string>>([["test-watcher", new Set(["setup"])]]);
  private secrets = seedSecrets();
  private logBufs = new Map<string, LogLine[]>();
  private dataDirs = new Set<string>();
  /** Each plugin's manifest as seeded or placed: what its folder has until plugin.json is written on the mock disk. */
  private packaged = new Map<string, Manifest>();
  /** Plugins a reload dropped because their folder went: the link and the database row stay, so a reload after the folder is back brings them back. */
  private away = new Map<string, MockPlugin>();
  /** New log lines, for FollowLogs. */
  readonly logHub = new Hub<{ name: string; line: LogLine }>();
  private instances = new Map<string, Instance>();
  private preferences = new PagePreferences();
  /** Threads the demo's Pin button pinned (hello's context fact `pinned`). */
  private pinned = new Set<string>();
  private epoch = 0;
  private installing = new Set<string>();
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private recheckTimer: ReturnType<typeof setTimeout> | null = null;
  /** The daemon's run: its plugins' pages are of a package session of their own (actor.go's pageSession), so one shown again after a restart is a new document. */
  private run = 0;
  /** The folders plugin.new made (a second one there is refused: it exists and is not empty). */
  readonly scaffolded = new Set<string>();
  /** The registries and Browse (mock/pluginRegistry.ts). */
  readonly registry: MockRegistry = new MockRegistry({
    registries: () => this.deps.registries(),
    hostVersion: () => this.deps.hostVersion(),
    installed: (name) => {
      const p = this.plugins.get(name);
      return p ? { version: p.manifest.version, dev: p.dev, install: p.install ?? undefined } : null;
    },
    plugin: (name) => {
      const p = this.plugins.get(name);
      return p ? this.msg(p) : undefined;
    },
    publish: (ev) => {
      this.deps.publish(ev);
    },
    republish: () => {
      for (const p of this.plugins.values()) this.changed(p);
    },
  });
  /** The home the plugin directories are under (PluginService.List's plugins_dir and data_dir). */
  home = MOCK_HOME;

  private readonly pageHolds = new Map<string, { key: string; release: () => void }>();

  constructor(private readonly deps: PluginDeps) {
    this.reset();
  }

  reset(): void {
    // The seeded hello is running from here: its watch has the first total.
    this.helloThreads = this.deps.threadTotal();
    for (const k of this.instances.keys()) this.letGoOfPage(k);
    for (const i of this.instances.values()) {
      i.view.close();
      if (i.grace) clearTimeout(i.grace);
    }
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    if (this.recheckTimer) clearTimeout(this.recheckTimer);
    this.recheckTimer = null;
    this.instances.clear();
    this.run = 0;
    this.pinned.clear();
    this.installing.clear();
    this.scaffolded.clear();
    const seed = seedPlugins();
    this.plugins = new Map(seed.plugins.map((p) => [p.name, p]));
    this.packaged = new Map(seed.plugins.map((p) => [p.name, p.manifest]));
    this.away.clear();
    // What pages kept: one test's choice is no other's.
    this.preferences = new PagePreferences();
    this.rows = seed.rows;
    this.registry.reset();
    this.home = MOCK_HOME;
    this.secrets = seedSecrets();
    this.logBufs = new Map(seed.plugins.map((p) => [p.name, seedLog(p)]));
    this.dataDirs = new Set(["hello"]);
    this.openMs.clear();
  }

  /** How long a plugin's view takes to open, by plugin (/__mock/plugin/open-delay): a slow plugin. */
  readonly openMs = new Map<string, number>();

  /** Drops the packages of the built-ins left out since the reset (builtInsLeftOut), as a daemon
   * without them in its map would not list them: a bundled package that is no built-in is not
   * installed until the user installs it. */
  builtInsChanged(): void {
    const builtIn = new Set(Object.values(mockBuiltIns).map((b) => b.package));
    for (const p of [...this.plugins.values()]) {
      if (p.install?.kind !== "bundled" || builtIn.has(p.name)) continue;
      this.plugins.delete(p.name);
      this.packaged.delete(p.name);
      this.logBufs.delete(p.name);
      this.removed(p.name);
    }
  }

  private later(ms: number, fn: () => void): void {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, ms);
    this.timers.add(t);
  }

  /** PluginService.List's directories. */
  dirs(): { pluginsDir: string; dataDir: string } {
    return { pluginsDir: `${this.home}/plugins`, dataDir: `${this.home}/plugin-data` };
  }

  private link(name: string): string {
    return `${this.dirs().pluginsDir}/${name}`;
  }

  /** Snapshot.DrawnBy (mock/drawnBy.ts): the kind of the surface that draws `view` now, `chosen`
   * being the setting's kind and `path` the file a File tab shows. */
  drawnBy(view: string, chosen: string, path?: string): string {
    const pluginOf = (name: string) => {
      const p = this.plugins.get(name);
      return p && { runs: p.enabled && !this.needs(p) && p.state === PluginState.RUNNING, surfaces: p.manifest.surfaces };
    };
    return drawnBy(pluginOf, this.builtInKind(view), view, chosen, path);
  }

  /** Snapshot.BuiltInOf: the kind of the surface that draws `view` as the app's own, "" for none. */
  builtInKind(view: string): string {
    const b = mockBuiltIns[view];
    return b && this.plugins.has(b.package) ? `plugin.${b.package}.${b.surface}` : "";
  }

  /** filegrant releaseOf: what a grant to a plugin's view is bound to, its folder and its version; "" for a plugin that is not there or is off. */
  releaseOf(name: string): string {
    const p = this.plugins.get(name);
    return p?.enabled ? JSON.stringify([p.dev ? p.devPath : this.link(name), p.manifest.version, p.install?.version ?? "", p.install?.sha256 ?? ""]) : "";
  }

  private logPath(name: string): string {
    return `${this.home}/logs/plugins/${name}.log`;
  }

  // -------------------------------------------------------------------------------------
  // The plugins as PluginService has them

  has(name: string): boolean {
    return this.plugins.has(name);
  }

  /** The plugin, or NotFound `no plugin "x"` as the store's lookups say it. */
  private plugin(name: string): MockPlugin {
    const p = this.plugins.get(name);
    if (!p) throw notFound(`no plugin ${q(name)}`);
    return p;
  }

  private needs(p: MockPlugin): boolean {
    return !this.rows.get(p.name)?.consentedAt && Object.keys(builtInOf(p.name)).length === 0;
  }

  msg(p: MockPlugin, ctx?: UiContext | "none"): PluginInit {
    const m = p.manifest;
    const row = this.rows.get(p.name);
    return {
      name: p.name,
      displayName: m.displayName || p.name,
      version: m.version,
      description: m.description,
      state: p.state,
      needsUpdate: p.needs === "plugin" ? PluginUpdateNeed.PLUGIN : p.needs === "app" ? PluginUpdateNeed.APP : PluginUpdateNeed.UNSPECIFIED,
      enabled: p.enabled,
      dev: p.dev,
      devPath: p.devPath,
      dir: p.install?.kind === "bundled" ? "" : p.dev ? p.devPath : this.link(p.name),
      lastError: p.loadErr || p.lastError,
      issues: [...(p.warnings ?? []), ...predicateIssues(m)],
      ...(row?.consentedAt ? { consentedAt: timestampFromDate(row.consentedAt) } : {}),
      needsConsent: !p.loadErr && this.needs(p),
      consentText: !p.loadErr && this.needs(p) ? consentText(m, row?.origin || this.currentOrigin(p)) : "",
      ...(!p.loadErr && this.needs(p) ? { consent: consentParts(m, row?.origin || this.currentOrigin(p)) } : {}),
      backgroundTabs: p.enabled && frontendOnly(m) && m.background === true,
      builtIn: Object.keys(builtInOf(p.name)).length > 0,
      pid: p.pid,
      ...(p.startedAt ? { startedAt: timestampFromDate(p.startedAt) } : {}),
      ...(p.state === PluginState.CRASHED ? { nextRestartAt: timestampFromDate(this.nextRestart(p)) } : {}),
      restarts: p.restarts,
      protocol: p.protocol,
      minHostVersion: m.minHostVersion ?? "",
      commands: m.commands.map((c) => ({ name: `plugin.${p.name}.${c.name}`, title: c.title, description: c.description, menus: [...(c.menus ?? [])] })),
      surfaces: m.surfaces.map((s) => {
        const a = ctx !== undefined ? this.surfaceAvailable(p, s, ctx === "none" ? undefined : ctx) : undefined;
        return {
          id: s.id,
          title: s.title,
          icon: s.icon,
          scope: s.scope || "thread",
          when: s.when ?? "",
          provides: s.provides ?? "",
          builtInFor: builtInOf(p.name)[s.id] ?? "",
          files: [...(s.files ?? [])],
          filesPattern: fileGlobsPattern(s.files ?? []),
          gallery: s.gallery ?? false,
          // A view's built-in has no show command of its own (Manager.showCommands).
          showCommand: builtInOf(p.name)[s.id] ? "" : `plugin.${p.name}.show.${s.id}`,
          kind: `plugin.${p.name}.${s.id}`,
          ...(a ? { available: a.ok, unavailableReason: a.ok ? "" : a.reason, unknown: a.unknown ?? false } : {}),
        };
      }),
      logPath: this.logPath(p.name),
      skills: (m.skillList ?? [])
        .map((k) => ({ name: skillName(p.name, k.folder), description: k.description, enabled: !this.skillOff.get(p.name)?.has(k.folder) }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      wakes: m.wakes.map((w) => ({
        name: w.name,
        title: w.title,
        description: w.description ?? "",
        args: (w.args ?? []).map((a) => ({
          name: a.name,
          type: a.type || "string",
          description: a.description ?? "",
          required: a.required ?? false,
          enumValues: a.enum ?? [],
          defaultValue: a.default ?? "",
          context: a.context ?? "",
        })),
        subscribeLine: wakeSubscribeLine(p.name, w),
      })),
      ...(p.install
        ? { install: { kind: p.install.kind, source: p.install.source, version: p.install.version, sha256: p.install.sha256, ...(p.install.installedAt ? { installedAt: timestampFromDate(p.install.installedAt) } : {}) } }
        : {}),
      ...(p.dev
        ? { devWatch: p.devWatch, devBuild: { command: devBuildCommand(p.devBuild), state: PluginDevBuildState.UNSPECIFIED, exitCode: 0 } }
        : {}),
      ...this.registry.offer(p.name),
    };
  }

  /** The seeded crasher's next try: a few seconds from now, as the backoff keeps it. */
  private nextRestart(p: MockPlugin): Date {
    return p.nextRestartAt && p.nextRestartAt.getTime() > Date.now() ? p.nextRestartAt : new Date(Date.now() + 4000);
  }

  pluginMsg(name: string): PluginInit | undefined {
    const p = this.plugins.get(name);
    return p ? this.msg(p) : undefined;
  }

  snapshot(): PluginEventInit {
    return { event: { case: "snapshot", value: { plugins: this.list() } } };
  }

  /** PluginService.List: sorted by name; with a context, each surface's availability there. */
  list(ctx?: UiContext | "none"): PluginInit[] {
    return [...this.plugins.values()].sort((a, b) => a.name.localeCompare(b.name)).map((p) => this.msg(p, ctx));
  }

  private changed(p: MockPlugin): void {
    this.deps.publish({ event: { case: "updated", value: this.msg(p) } });
    this.health();
  }

  private removed(name: string): void {
    this.deps.publish({ event: { case: "removedName", value: name } });
    this.health();
  }

  private bumpEpoch(): void {
    this.epoch++;
    this.deps.publish({ event: { case: "availabilityEpoch", value: BigInt(this.epoch) } });
    this.scheduleRecheck();
  }

  /**
   * The plugin health cards (internal/daemon/plugin_health.go): one per plugin under source
   * "plugins". A running plugin's is withdrawn; one turned off with a reason warns; one the
   * user disabled has none; a failed one is an error with Restart and Open plugins; one made
   * for another Code Foundry a warning with Update (when a version that runs is offered) and Open
   * plugins; a crashing, starting or stopping one keeps what it has. A removed plugin's goes.
   */
  private health(): void {
    const keys = this.deps.notes.keys("plugins");
    const open: MockNotificationAction = { label: "Open plugins", kind: "command", arg: "settings.open", args: { page: "plugins" }, resolves: false };
    const isControl = (ch: string) => /\p{Cc}/u.test(ch);
    // sentence: control characters but line breaks and tabs dropped, the first letter upper case.
    const sentence = (s: string) => {
      const t = Array.from(s.trim())
        .filter((ch) => ch === "\n" || ch === "\t" || !(isControl(ch) || ch === "\ufffd"))
        .join("");
      return t.charAt(0).toUpperCase() + t.slice(1);
    };
    const clip = (s: string, max: number) => {
      const r = Array.from(s);
      return r.length <= max ? s : `${r.slice(0, max - 1).join("").trim()}…`;
    };
    // healthCard: the name on one line, clipped so the title fits; the reason clipped to the body's cap.
    const card = (p: MockPlugin, level: "error" | "warning", what: string, reason: string, actions: MockNotificationAction[]) => {
      const name = clip(displayName(p.manifest).split(/\p{Cc}+/u).filter(Boolean).join(" "), 120 - what.length - 1);
      return { source: "plugins", key: p.name, level, title: `${name} ${what}`, body: clip(sentence(reason), 1000), actions };
    };
    // healthPlan: what to retire, then what to post, as reconcilePluginHealth runs them.
    const posts: ReturnType<typeof card>[] = [];
    const retire: string[] = [];
    for (const p of this.plugins.values()) {
      if (p.state === PluginState.RUNNING || !p.enabled) {
        if (keys.includes(p.name)) retire.push(p.name);
      } else if (p.state === PluginState.FAILED && p.lastError.trim()) {
        const restart: MockNotificationAction = { label: "Restart", kind: "command", arg: "plugin.restart", args: { name: p.name }, resolves: false };
        posts.push(card(p, "error", "stopped", p.lastError, [restart, open]));
      } else if (p.state === PluginState.INCOMPATIBLE) {
        const update: MockNotificationAction = { label: "Update", kind: "command", arg: "plugin.update", args: { name: p.name }, resolves: false };
        const what = p.needs === "app" ? "needs a newer Code Foundry" : "needs an update";
        posts.push(card(p, "warning", what, p.loadErr ?? "", this.registry.offer(p.name).updateAvailable ? [update, open] : [open]));
      }
    }
    for (const k of keys) if (!this.plugins.has(k) && !retire.includes(k)) retire.push(k);
    for (const k of retire) this.deps.notes.retire("plugins", k);
    for (const p of posts) {
      try {
        this.deps.notes.post(p);
      } catch {
        // The daemon logs a post it could not make and goes on.
      }
    }
  }

  // -------------------------------------------------------------------------------------
  // Logs, secrets, environment, wake sources

  /** A line in the plugin's log (logBuffer.add). */
  log(name: string, text: string, source = "host", level = ""): void {
    const buf = this.logBufs.get(name) ?? [];
    const last = buf[buf.length - 1];
    const line: LogLine = { seq: (last?.seq ?? 0n) + 1n, time: new Date(), source, level, text };
    buf.push(line);
    if (buf.length > 1000) buf.shift();
    this.logBufs.set(name, buf);
    this.logHub.publish({ name, line });
  }

  private lineMsg(l: LogLine): LogLineInit {
    return { seq: l.seq, time: timestampFromDate(l.time), source: l.source, level: l.level, text: l.text };
  }

  /** PluginService.Logs: the last `lines` (all when 0 or less). */
  logs(name: string, lines = 0): { lines: LogLineInit[]; path: string } {
    this.plugin(name);
    const buf = this.logBufs.get(name) ?? [];
    return { lines: (lines > 0 ? buf.slice(-lines) : buf).map((l) => this.lineMsg(l)), path: this.logPath(name) };
  }

  /** PluginService.FollowLogs: the tail, then each new line. */
  async *followLogs(name: string, lines: number, signal: AbortSignal): AsyncGenerator<LogLineInit> {
    const tail = this.logs(name, lines).lines;
    const live = this.logHub.subscribe(signal);
    for (const l of tail) yield l;
    for await (const ev of live) if (ev.name === name) yield this.lineMsg(ev.line);
  }

  /** The skills every thread has (paths.Claude): the app's own that "/name" runs, and the enabled plugins' but those turned off, by name. */
  appSkills(): { name: string; description: string }[] {
    const plugins = [...this.plugins.values()].filter((p) => p.enabled && !p.loadErr && !p.needs);
    return [
      { name: "code-foundry-help", description: "Answer how-to questions about Code Foundry, the app this thread runs in." },
      { name: "code-foundry-pages", description: "Build an HTML or React page that reads Code Foundry live and acts on it." },
      { name: "code-foundry-plugin", description: "Build, debug and publish a Code Foundry plugin." },
      ...plugins.flatMap((p) => (this.pluginMsg(p.name)?.skills ?? []).filter((s) => s.enabled).map((s) => ({ name: s.name ?? "", description: s.description ?? "" }))),
    ].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** A plugin's secrets, names and when set (PluginService.ListSecrets); also an uninstalled plugin's leftovers. */
  listSecrets(name: string): { key: string; updatedAt: ReturnType<typeof timestampFromDate> }[] {
    if (!VALID_NAME.test(name)) throw invalid(`${q(name)} is not a plugin name`);
    return (this.secrets.get(name) ?? []).map((x) => ({ key: x.key, updatedAt: timestampFromDate(x.updatedAt) }));
  }

  /** Deletes one secret (plugin.secrets.delete). */
  deleteSecret(name: string, key: string): void {
    if (!VALID_NAME.test(name)) throw invalid(`${q(name)} is not a plugin name`);
    if (!SECRET_KEY.test(key)) throw invalid(`${q(key)} is not a secret key`);
    const list = this.secrets.get(name) ?? [];
    if (!list.some((x) => x.key === key)) throw notFound(`plugin ${name} has no secret ${q(key)}`);
    this.secrets.set(
      name,
      list.filter((x) => x.key !== key),
    );
    if (this.plugins.has(name)) this.log(name, `secret deleted by the user: ${key}`);
    this.secretsChanged(name);
  }

  /** secretsChanged: an open Settings reads the plugin's secrets again. */
  private secretsChanged(name: string): void {
    const p = this.plugins.get(name);
    if (p) this.changed(p);
  }

  /** hello's tick wake source (plugins/examples/hello/wakes.go): a loop per every while hello runs. */
  private readonly tick = new HelloTicker(
    (every, n) => {
      this.fireTick(every, n, false);
    },
    () => this.plugins.get("hello")?.state === PluginState.RUNNING,
  );

  /** A plugin as the wake checks read it. */
  private wakePlugin(name: string): WakePlugin | undefined {
    const p = this.plugins.get(name);
    return p && { name: p.name, enabled: p.enabled, display: displayName(p.manifest), state: stateWord(p.state), manifest: p.manifest };
  }

  /** ResolveWake for thread threadId's subscription to target "<plugin>/<source>": the args to keep, or the refusal. */
  resolveWake(threadId: string, target: string, args: Record<string, string>): Record<string, string> {
    const i = target.indexOf("/");
    const [plugin, source] = [target.slice(0, i), target.slice(i + 1)];
    const t = this.deps.thread(threadId);
    const repo = t?.pr?.slug.toLowerCase() ?? "";
    const ctx = { thread: threadId, project: t?.projectId ?? "", pr: t?.pr ? `${repo}#${String(t.pr.number)}` : "", repo };
    return resolveWake(this.wakePlugin(plugin), plugin, source, args, ctx);
  }

  /** DescribeWake: a target's name and state for listings. */
  describeWake(target: string): [string, string] {
    return describeWake(this.wakePlugin(target.slice(0, Math.max(0, target.indexOf("/")))), target);
  }

  /** WakeChanged: a subscription to a plugin's source came or went (hello arms or disarms its tick). */
  wakeChanged(id: string, target: string, args: Record<string, string>, added: boolean): void {
    if (target === "hello/tick") this.tick.changed(id, args, added);
  }

  /**
   * hello's fire: tick n for every wakes the subscriptions with that every; its notification
   * is raised only when no thread got the wake, unless time-sensitive (routeNotification).
   */
  private fireTick(every: string, n: number, timeSensitive: boolean): { woke: number; key: string; outcome: string } {
    const display = displayName(this.plugins.get("hello")?.manifest ?? helloManifest());
    // The payload as hello's Go map marshals it: keys sorted.
    const woke = this.deps.fireWake?.("hello", display, "tick", { every }, `tick ${String(n)} (every ${every})`, { at: new Date().toISOString().replace(/\.\d+Z$/, "Z"), every, n }) ?? 0;
    if (woke > 0 && !timeSensitive) return { woke, key: `tick-${every}`, outcome: "routed" };
    const r = this.hostNotify(
      {
        source: "hello",
        key: `tick-${every}`,
        level: "info",
        timeSensitive,
        threadId: "",
        title: `Tick ${String(n)} (every ${every})`,
        body: "hello's tick wake source fired.",
        actions: [{ label: "Fire again", kind: "command", arg: "fire-tick", args: { every }, resolves: true }],
      },
      `fire tick (every ${every})`,
    );
    return { woke, key: r.key, outcome: r.outcome };
  }

  /** The word hello's remember stored (its Keychain value; the mock keeps only the key's row otherwise). */
  private helloWord = "";
  /** The thread total that hello's watch last heard: its threads command says it. */
  private helloThreads = 0;

  private storeSecret(name: string, key: string): void {
    const list = (this.secrets.get(name) ?? []).filter((x) => x.key !== key);
    list.push({ key, updatedAt: new Date() });
    list.sort((a, b) => a.key.localeCompare(b.key));
    this.secrets.set(name, list);
    this.secretsChanged(name);
  }

  /** PluginService.Environment: what running plugins add to new threads; `name` narrows it to one. */
  environment(name = ""): EnvironmentInit[] {
    if (name) this.plugin(name);
    const hello = this.plugins.get("hello");
    const out: EnvironmentInit[] = [];
    if (hello?.enabled && hello.startedAt) out.push({ plugin: "hello", env: [{ key: "CF_HELLO" }], pathPrepend: [], addDirs: [], issues: [], updatedAt: timestampFromDate(hello.startedAt) });
    return name ? out.filter((e) => e.plugin === name) : out;
  }

  /**
   * The wake sources of running plugins, as the daemon's thread.snooze-options lists
   * them: target, title, the plugin's display name.
   */
  wakeSources(): { target: string; title: string; pluginName: string }[] {
    return [...this.plugins.values()]
      .filter((p) => p.state === PluginState.RUNNING)
      .flatMap((p) => p.manifest.wakes.map((w) => ({ target: `${p.name}/${w.name}`, title: w.title, pluginName: displayName(p.manifest) })))
      .sort((a, b) => a.target.localeCompare(b.target));
  }

  // -------------------------------------------------------------------------------------
  // Lifecycle

  /** startActor: STARTING, then RUNNING once the plugin answers (the crasher crashes again). */
  private start(p: MockPlugin, retry = false): void {
    // startActor publishes STARTING (a retry after a crash does not: the actor goes on), the
    // actor again as it begins (not when once refuses before the process), and once more with
    // the process's pid.
    if (!retry) {
      p.state = PluginState.STARTING;
      p.lastError = "";
      p.nextRestartAt = null;
      p.pid = 0;
      this.changed(p);
    }
    const refused = this.startRefusal(p);
    if (refused && !refused.endsWith("not found in PATH")) {
      this.refuseStart(p, `cannot start: ${refused}`);
      return;
    }
    p.state = PluginState.STARTING;
    this.changed(p);
    if (refused) {
      // childproc.Start looks the program up after the actor said it is starting.
      this.refuseStart(p, `cannot start: ${refused}`);
      return;
    }
    p.pid = frontendOnly(p.manifest) ? 0 : 50_000 + Math.floor(Math.random() * 1000);
    this.changed(p);
    if (p.pid) this.log(p.name, `starting ${p.name} ${p.manifest.version} (pid ${String(p.pid)})`);
    this.later(START_MS, () => {
      if (this.plugins.get(p.name) !== p || p.state !== PluginState.STARTING) return;
      if (p.name === "crasher") {
        const err = "exited with status 1: crasher: cannot read config";
        this.log(p.name, "crasher: cannot read config", "stderr");
        this.log(p.name, err);
        this.log(p.name, "restarting in 4s");
        Object.assign(p, { state: PluginState.CRASHED, lastError: err, pid: 0, nextRestartAt: new Date(Date.now() + 4000), restarts: p.restarts + 1 });
        this.changed(p);
        return;
      }
      p.state = PluginState.RUNNING;
      p.startedAt = new Date();
      p.protocol = p.manifest.protocol ?? 1;
      this.log(p.name, "running");
      this.changed(p);
      this.pluginUp(p);
    });
  }

  /**
   * once's checks before the process starts (actor.go): resolveExec (a
   * path inside the folder: the seeded program, a file on the mock disk, else lstat's error
   * for the first part the folder lacks), then a bare program on PATH (childproc).
   */
  private startRefusal(p: MockPlugin): string {
    const m = p.manifest;
    const bin = m.exec[0] ?? "";
    // A package of pages has no program to start.
    if (frontendOnly(m)) return "";
    if (bin === "") return "plugin.json has no exec";
    if (!bin.includes("/")) {
      const found = (process.env.PATH ?? "").split(":").some((d) => {
        try {
          const st = statSync(`${d || "."}/${bin}`);
          return st.isFile() && (st.mode & 0o111) !== 0;
        } catch {
          return false;
        }
      });
      return found ? "" : `plugin ${p.name}: ${goQuote(bin)} not found in PATH`;
    }
    const dir = p.dev ? p.devPath : this.link(p.name);
    const target = posix.join(dir, bin);
    if (target === dir) return `exec ${bin} is not an executable file`;
    const seeded = this.packaged.get(p.name)?.exec[0];
    const program = seeded?.includes("/") ? posix.join(dir, seeded) : "";
    if (target === program || this.deps.fileOnDisk?.(target)) return "";
    let at = dir;
    for (const part of posix.relative(dir, target).split("/")) {
      at = `${at}/${part}`;
      if (!program.startsWith(`${at}/`)) break;
    }
    return `exec ${bin}: lstat ${at}: no such file or directory`;
  }

  /** run after a start that cannot succeed: a dev plugin crashed and tried again soon, any other failed. */
  private refuseStart(p: MockPlugin, msg: string): void {
    this.log(p.name, msg);
    p.restarts++;
    p.pid = 0;
    p.lastError = msg;
    if (p.dev) {
      // backoff(n, 1s, 60s), at most the dev 2s.
      const delay = Math.min(1000 * 2 ** Math.min(p.restarts - 1, 6), 2000);
      this.log(p.name, `restarting in ${String(delay / 1000)}s`);
      p.state = PluginState.CRASHED;
      p.nextRestartAt = new Date(Date.now() + delay);
      this.changed(p);
      this.later(delay, () => {
        if (this.plugins.get(p.name) === p && p.state === PluginState.CRASHED && p.enabled) this.start(p, true);
      });
      return;
    }
    this.log(p.name, `failed: run \`code-foundry plugin restart ${p.name}\` to try again`);
    p.state = PluginState.FAILED;
    p.nextRestartAt = null;
    this.changed(p);
  }

  /** stopActor: STOPPING, then `final`. */
  private stop(p: MockPlugin, final: PluginState, then?: () => void, wait = false): void {
    const was = p.state;
    if (was === PluginState.RUNNING || was === PluginState.STARTING) {
      p.state = PluginState.STOPPING;
      this.changed(p);
      this.pluginDown(p);
      this.shutdownLog(p, was);
      this.log(p.name, "stopped");
    } else if (was === PluginState.CRASHED) {
      // stopActor: the actor waiting out its backoff is still there, so STOPPING first.
      p.state = PluginState.STOPPING;
      this.changed(p);
    }
    const finish = () => {
      p.state = final;
      p.pid = 0;
      p.nextRestartAt = null;
      this.changed(p);
      this.pluginDown(p);
      then?.();
    };
    if (p.state === PluginState.STOPPING && was !== PluginState.CRASHED && !wait) this.later(STOP_MS, finish);
    else finish();
  }

  /** Enable (EnableShown with a digest): consent first when the user never agreed to add it. */
  enable(name: string, consent: boolean, shown = ""): { plugin: PluginInit; needsConsent?: boolean; consentText?: string } {
    const p = this.plugins.get(name);
    if (!p) throw notFound(`no plugin ${q(name)} in ${this.dirs().pluginsDir}`);
    if (p.needs) throw precondition(p.loadErr ?? "");
    const needs = this.needs(p);
    const row = this.rows.get(name) ?? { consentedAt: null, origin: "" };
    if (!row.origin) row.origin = this.currentOrigin(p);
    const text = consentText(p.manifest, row.origin);
    if (needs && !consent) return { plugin: this.msg(p), needsConsent: true, consentText: text };
    if (needs && shown && confirmDigestOf(text) !== shown) throw changedPrecondition(`plugin ${name}: it changed since you were asked; review it again`);
    if (needs) row.consentedAt = new Date();
    this.rows.set(name, row);
    if (needs) this.log(name, `enabled with your consent, from ${originWords(row.origin)}`);
    const wasEnabled = p.enabled;
    p.enabled = true;
    if (!wasEnabled || (p.state !== PluginState.RUNNING && p.state !== PluginState.STARTING && p.state !== PluginState.CRASHED)) this.start(p);
    else this.changed(p);
    return { plugin: this.msg(p) };
  }

  /** SetSkill: one of a plugin's skills on or off (a slash before its name is fine); one it lacks is not found. */
  setSkill(name: string, skill: string, on: boolean): PluginInit {
    const p = this.plugin(name);
    const want = skill.trim().replace(/^\//, "");
    const list = p.manifest.skillList ?? [];
    const k = list.find((x) => skillName(name, x.folder) === want);
    if (!k) {
      const names = list.map((x) => `/${skillName(name, x.folder)}`).sort();
      throw notFound(`plugin ${name} has no skill ${q(want)} (its skills: ${names.length ? names.join(", ") : "none"})`);
    }
    const off = this.skillOff.get(name) ?? new Set<string>();
    if (off.has(k.folder) !== on) return this.msg(p);
    if (on) off.delete(k.folder);
    else off.add(k.folder);
    if (off.size) this.skillOff.set(name, off);
    else this.skillOff.delete(name);
    this.log(name, `skill /${want} turned ${on ? "on" : "off"}`);
    this.changed(p);
    return this.msg(p);
  }

  /** Disable: STOPPING then DISABLED, its commands gone, its threads, terminals, environment, notifications and wakes let go. */
  disable(name: string): PluginInit {
    const p = this.plugin(name);
    refuseBuiltIn(name, "turned off");
    p.enabled = false;
    // Manager.Disable waits for the process to stop, so its answer is already disabled.
    this.stop(p, p.needs ? PluginState.INCOMPATIBLE : PluginState.DISABLED, undefined, true);
    this.forget(p, "the plugin was disabled");
    this.log(name, "disabled");
    return this.msg(p);
  }

  /**
   * Restart: the folder read again (discover), refused when it is gone or the plugin is
   * disabled; else the new manifest applied and the process restarted: STOPPING, STOPPED,
   * STARTING, RUNNING, or FAILED with the manifest's error when it no longer loads.
   */
  restart(name: string): PluginInit {
    const p = this.plugin(name);
    const f = this.found(p);
    if (!f) throw notFound(`plugin ${name} is no longer in ${this.dirs().pluginsDir}`);
    if (!p.enabled) {
      this.reapply(p, f, false);
      throw precondition(`plugin ${name} is disabled: enable it first`);
    }
    this.log(name, "restart requested");
    this.reapply(p, f, true);
    if (p.state === PluginState.INCOMPATIBLE) throw precondition(p.loadErr ?? "");
    if (f.err) throw precondition(`plugin ${name} cannot run: ${f.err}`);
    return this.msg(p);
  }

  /** hello's Shutdown handler logs as it stops; a process still starting has not set it up. */
  private shutdownLog(p: MockPlugin, was: PluginState): void {
    if (p.name === "hello" && was === PluginState.RUNNING) this.log(p.name, "hello is stopping", "log", "info");
  }

  /** discover's view of p's folder: its manifest and load error, or null when the folder is gone. */
  private found(p: MockPlugin): Found | null {
    // A bundled package is the app's, read as it is built.
    if (p.install?.kind === "bundled") return { m: bundledManifest(p.name), err: "" };
    const dir = p.dev ? p.devPath : this.link(p.name);
    const src = this.deps.pluginSource?.(dir) ?? "seed";
    if (src === "gone") return null;
    if (src === "seed") return { m: this.packaged.get(p.name) ?? p.manifest, err: "" };
    if (src === "nomanifest") return { m: manifest({ name: "", version: "", exec: [], protocol: 0 }), err: `manifest: read plugin.json: stat ${dir}/plugin.json: no such file or directory` };
    return loadManifest(src.text, p.name, this.deps.hostVersion().replace(/^v/, ""));
  }

  /**
   * Manager.apply: the entry takes what its folder has (published), then a plugin whose
   * manifest no longer loads fails, a disabled one stays stopped, and an enabled one
   * starts, or restarts when the package changed (or always, for a Restart).
   */
  private reapply(p: MockPlugin, f: Found, restart: boolean): void {
    const changed = JSON.stringify(p.manifest) !== JSON.stringify(f.m) || !p.loadErr !== !f.err;
    p.manifest = f.m;
    // A dev plugin's author reads what to change.
    p.loadErr = p.dev && f.forAuthor ? f.forAuthor : f.err;
    p.needs = f.needs;
    p.warnings = f.warnings ?? [];
    const running = p.state === PluginState.RUNNING || p.state === PluginState.STARTING || p.state === PluginState.CRASHED;
    this.changed(p);
    if (f.err) {
      this.stop(p, p.needs ? PluginState.INCOMPATIBLE : PluginState.FAILED, undefined, true);
      this.changed(p);
      return;
    }
    if (!p.enabled) {
      this.stop(p, PluginState.DISABLED, undefined, true);
      return;
    }
    // register: its commands registered again, published.
    this.changed(p);
    if (running && !changed && !restart) return;
    p.restarts = 0;
    if (running) this.stop(p, PluginState.STOPPED, undefined, true);
    this.start(p);
  }

  /**
   * Reload, after a change in the plugins folder or a manifest (plugin.WatchFolder): every folder read again. A plugin whose folder went is stopped,
   * let go and dropped (removedName); one whose folder came back returns as its row left it.
   */
  reload(): void {
    for (const p of [...this.away.values()]) {
      if (!this.found(p)) continue;
      this.away.delete(p.name);
      this.plugins.set(p.name, p);
      this.logBufs.set(p.name, []);
    }
    const gone: MockPlugin[] = [];
    for (const p of [...this.plugins.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      const f = this.found(p);
      if (f) this.reapply(p, f, false);
      else gone.push(p);
    }
    for (const p of gone) {
      this.stop(p, PluginState.DISABLED, undefined, true);
      this.forget(p, "the plugin was removed");
      this.plugins.delete(p.name);
      this.logBufs.delete(p.name);
      this.away.set(p.name, p);
      this.removed(p.name);
    }
  }

  /** currentOrigin: where the package came from, which consent binds to. */
  private currentOrigin(p: MockPlugin): string {
    if (p.install) return `${p.install.kind}:${p.install.kind === "github" ? p.install.source.toLowerCase() : p.install.source}`;
    if (p.dev) return `path:${p.devPath}`;
    return `manual:${this.link(p.name)}`;
  }

  /**
   * forget: what a disabled plugin had going is let go: its threads archived, its terminals
   * closed, its session environment dropped, its notifications withdrawn, the snoozes
   * waiting on its wake sources ended.
   */
  private forget(p: MockPlugin, why: string): void {
    const threads = this.deps.ownedThreads(`plugin:${p.name}`);
    for (const id of threads) this.deps.archiveThread(id);
    if (threads.length > 0) this.log(p.name, `archived its threads: ${String(threads.length)}`);
    this.release(p, why);
  }

  /** discard: as forget, but its threads are removed (an uninstall). Returns the removed ids. */
  private discard(p: MockPlugin | undefined, name: string, why: string): string[] {
    const threads = this.deps.ownedThreads(`plugin:${name}`);
    for (const id of threads) this.deps.removeThread(id);
    if (p && threads.length > 0) this.log(name, `removed its threads: ${threads.join(", ")}`);
    if (p) this.release(p, why);
    return threads;
  }

  private release(p: MockPlugin, why: string): void {
    const terms = this.deps.pluginTerminals(p.name);
    for (const id of terms) this.deps.closeTerminal(id);
    if (terms.length > 0) this.log(p.name, `closed its terminals: ${String(terms.length)}`);
    if (p.manifest.sessionEnv) this.log(p.name, "session environment dropped: new threads no longer get it");
    const n = this.deps.notes.withdrawAll(p.name);
    if (n > 0) this.log(p.name, `withdrew its notifications: ${String(n)}`);
    const w = this.deps.endWakes(p.name, displayName(p.manifest), why);
    if (w > 0) this.log(p.name, `ended ${String(w)} wake subscriptions (${why})`);
  }

  /** The plugin went down: its open instances show why. */
  private pluginDown(p: MockPlugin): void {
    if (p.name === "hello") this.tick.setRunning(false);
    for (const i of this.instances.values()) {
      if (i.plugin !== p.name || i.closed) continue;
      i.view.phase = SurfacePhase.PLUGIN_DOWN;
      i.view.message = this.whyDown(p);
      i.view.hub.publish(i.view.state(p.state));
    }
  }

  /** The plugin answers again: its watched instances open afresh. */
  private pluginUp(p: MockPlugin): void {
    if (p.name === "hello") {
      this.tick.setRunning(true);
      this.helloThreads = this.deps.threadTotal();
      // What hello logs from Init (its slog attributes sorted, as the host writes them) and the host as hello pushes its environment and watches the thread list.
      this.log(p.name, `hello is up data_dir=${this.dirs().dataDir}/hello dev=${String(p.dev)} host=${this.deps.hostVersion()}`, "log", "info");
      this.log(p.name, "session environment: env CF_HELLO; path 0; add-dirs 0; every project and threads without a project");
      this.log(p.name, `wake subscriptions replayed count=${String(this.tick.size)}`, "log", "info");
      this.log(p.name, `threads total=${String(this.helloThreads)}`, "log", "info");
    }
    for (const i of this.instances.values()) {
      if (i.plugin !== p.name || i.closed) continue;
      this.openView(i);
    }
  }

  /** whyDown: a surface's words for a plugin that is not running. */
  private whyDown(p: MockPlugin | undefined, name = p?.name ?? ""): string {
    if (!p) return `plugin ${name} is not installed`;
    if (p.loadErr && (p.enabled || p.needs)) return p.loadErr;
    switch (p.state) {
      case PluginState.STARTING:
        return `plugin ${name} is starting; try again in a moment`;
      case PluginState.CRASHED:
        return `plugin ${name} crashed (${p.lastError}); next try in ${goSeconds(this.nextRestart(p).getTime() - Date.now())}`;
      case PluginState.FAILED:
        return `plugin ${name} failed (${p.lastError}); run \`code-foundry plugin restart ${name}\``;
      case PluginState.DISABLED:
        return `plugin ${name} is disabled`;
    }
    return `plugin ${name} is not running`;
  }

  /**
   * WhyAbsent (internal/store/plugin/absent.go): for plugin.<name>.<...> of a plugin that is
   * installed and whose commands are not registered (commands() leaves them out), why, with
   * what to do. "" for any other name.
   */
  whyAbsent(command: string): string {
    if (!command.startsWith("plugin.")) return "";
    const rest = command.slice("plugin.".length);
    const dot = rest.indexOf(".");
    if (dot < 0 || dot === rest.length - 1) return "";
    const p = this.plugins.get(rest.slice(0, dot));
    return p ? this.absent(p) : "";
  }

  /** absentLocked: why p's commands are not registered, "" when they are. */
  private absent(p: MockPlugin): string {
    const shown = displayName(p.manifest) || p.name;
    const versioned = p.manifest.version ? `${shown} ${p.manifest.version}` : shown;
    if (p.needs && p.dev) return p.loadErr ?? "";
    if (p.needs === "plugin") return `${versioned} needs an update to run here: update it in Settings → Plugins`;
    if (p.needs === "app") return `${versioned} needs a newer Code Foundry to run: update Code Foundry`;
    if (p.loadErr) return `${shown} cannot load (${p.loadErr})`;
    if (!p.enabled) return `${shown} is disabled: enable it in Settings → Plugins`;
    return "";
  }

  /** commandDownLocked: a plugin command's refusal while its plugin is not running. */
  private commandDown(p: MockPlugin | undefined, name: string): string {
    const restart = `run \`code-foundry plugin restart ${name}\``;
    if (!p) return `plugin ${name} is not installed`;
    const absent = this.absent(p);
    if (absent) return absent;
    switch (p.state) {
      case PluginState.STARTING:
        return `plugin ${name} is starting; try again in a moment`;
      case PluginState.CRASHED:
        return `plugin ${name} is crashed (${p.lastError}); it retries in ${goSeconds(this.nextRestart(p).getTime() - Date.now())}, or ${restart}`;
      case PluginState.FAILED:
        return `plugin ${name} is failed (${p.lastError}); ${restart}`;
    }
    return `plugin ${name} is ${stateWord(p.state)}; ${restart}`;
  }

  /**
   * The plugin-health control's shortcut (POST /__mock/notifications/plugin-health): the
   * plugin comes back (running) or goes down (crashed, failed: with `reason` as its last
   * error), as the daemon's own transitions leave it, and its health card follows.
   */
  setState(name: string, state: string, reason = ""): void {
    const p = this.plugin(name);
    switch (state) {
      case "running":
        p.enabled = true;
          p.state = PluginState.RUNNING;
        p.lastError = "";
        p.nextRestartAt = null;
        p.startedAt = new Date();
        p.pid = 50_000 + Math.floor(Math.random() * 1000);
        this.changed(p);
        this.pluginUp(p);
        return;
      case "crashed":
      case "failed":
        p.restarts++;
        p.pid = 0;
        if (state === "crashed") Object.assign(p, { state: PluginState.CRASHED, lastError: reason || "was killed by a signal", nextRestartAt: new Date(Date.now() + 2000) });
        else Object.assign(p, { state: PluginState.FAILED, lastError: reason || "crashed 5 times in 10m, last: exit status 2", nextRestartAt: null });
        this.changed(p);
        this.pluginDown(p);
        return;
      default:
        throw invalid(`state is running, crashed or failed, not ${q(state)}`);
    }
  }

  // -------------------------------------------------------------------------------------
  // plugin dev, install, update, uninstall

  /** checkOrigin: a package from another source than the one the name's consent, secrets and data belong to. */
  private checkOrigin(name: string, origin: string, force: boolean): { from: string; what: string[]; threads: number } | null {
    const row = this.rows.get(name);
    if (!row?.origin || row.origin === origin) return null;
    const what: string[] = [];
    if (row.consentedAt) what.push("the consent you gave it");
    const n = (this.secrets.get(name) ?? []).length;
    if (n > 0) what.push(`its ${String(n)} secret(s) in the Keychain`);
    if (this.dataDirs.has(name)) what.push(`its data in ${this.dirs().dataDir}/${name}`);
    const threads = this.deps.ownedThreads(`plugin:${name}`).length;
    if (what.length === 0 && threads === 0) return null;
    if (!force) {
      const inherits = andList(threads > 0 ? [...what, threadsWords(threads)] : what);
      throw takeoverError({ name, from: originWords(row.origin), to: originWords(origin), inherits });
    }
    return { from: row.origin, what, threads };
  }

  /** claimLocked with a takeover: what the old source left is deleted, and its threads removed. */
  private claim(name: string, origin: string, force: boolean): { warning: string; removed: string[] } | null {
    const t = this.checkOrigin(name, origin, force);
    const row = this.rows.get(name) ?? { consentedAt: null, origin: "" };
    if (!t) {
      row.origin = origin;
      this.rows.set(name, row);
      return null;
    }
    const removed = this.discard(this.plugins.get(name), name, "the plugin was replaced");
    this.secrets.delete(name);
    this.dataDirs.delete(name);
    this.rows.set(name, { consentedAt: null, origin });
    const done: string[] = [];
    if (t.what.length > 0) done.push(`deleted ${andList(t.what)}`);
    if (removed.length > 0) done.push(`removed ${threadsWords(removed.length)}`);
    return { warning: `replaced plugin ${name} from ${originWords(t.from)}: ${done.length > 0 ? done.join(" and ") : "nothing to delete"}`, removed };
  }

  /** A folder plugin dev and a folder install link: absolute, inside home, outside the plugins folder, with a plugin.json. */
  private devManifest(dir: string): { real: string; m: Manifest; warnings: string[] } {
    const real = dir.replace(/\/+$/, "") || "/";
    // filepath.EvalSymlinks first: a folder the fake home does not have is no folder.
    const inHome = real === HOME || real.startsWith(`${HOME}/`);
    const src = this.deps.pluginSource?.(real) ?? "seed";
    if (inHome && (src === "gone" || (!devFolder(real) && !folderInfo(real) && typeof src !== "object"))) throw invalid(`lstat ${real}: no such file or directory`);
    if (!inHome) throw invalid(`${real} is outside your home directory`);
    const plugins = this.dirs().pluginsDir;
    if (real === plugins) throw invalid(`${real} is the plugins folder; point at a plugin's own folder outside it`);
    if (real.startsWith(`${plugins}/`)) {
      const pkg = real.slice(plugins.length + 1).split("/")[0] ?? "";
      throw precondition(
        `${real} is inside the plugins folder, so it already runs as the installed package ${pkg} (code-foundry plugin restart ${pkg} picks up a rebuild); to develop it as a dev plugin, move it out of ${plugins} first`,
      );
    }
    // A plugin.json written on the mock disk is read as readManifest reads it.
    if (typeof src === "object") {
      const r = readManifest(src.text);
      if (r.err) throw invalid(`${real}: ${r.err}`);
      return { real, m: r.m, warnings: r.warnings };
    }
    const m = src === "nomanifest" ? undefined : devFolder(real);
    if (!m) throw invalid(`${real}: read plugin.json: stat ${real}/plugin.json: no such file or directory`);
    return { real, m, warnings: [] };
  }

  /** Puts a manifest in place under its name, as a dev link (from) or a package. */
  private place(m: Manifest, dev: string, install: InstallRecord): MockPlugin {
    const had = this.plugins.get(m.name);
    const p: MockPlugin = had ?? {
      name: m.name,
      manifest: m,
      state: PluginState.DISABLED,
      enabled: false,
      dev: false,
      devPath: "",
      devWatch: false,
      devBuild: "",
      lastError: "",
      restarts: 0,
      pid: 0,
      startedAt: null,
      nextRestartAt: null,
      protocol: 0,
      install: null,
    };
    p.manifest = m;
    p.loadErr = "";
    p.warnings = [];
    this.packaged.set(m.name, m);
    this.away.delete(m.name);
    p.dev = dev !== "";
    p.devPath = dev;
    if (!p.dev) {
      p.devWatch = false;
      p.devBuild = "";
    }
    p.install = install;
    if (!had) {
      this.plugins.set(m.name, p);
      if (!this.logBufs.has(m.name)) this.logBufs.set(m.name, []);
    }
    return p;
  }

  /** apply after a package changed: an enabled plugin restarts; a disabled one stays. */
  private apply(p: MockPlugin): void {
    if (!p.enabled) {
      this.changed(p);
      return;
    }
    this.start(p);
  }

  /** plugin.install of a folder that it enables: link the folder under its manifest's name and enable it (dry run: only what enabling would ask). */
  dev(
    dir: string,
    o: { consent: boolean; dryRun: boolean; force: boolean; shown?: string; watch?: boolean; build?: string },
  ): { plugin: PluginInit; needsConsent?: boolean; consentText?: string; consent?: ConsentParts; removedThreadIds?: string[] } {
    if (!dir.startsWith("/")) throw invalid(`${q(dir)} is not an absolute path`);
    const { real, m, warnings } = this.devManifest(dir);
    const name = m.name;
    const cur = this.plugins.get(name);
    if (cur && !cur.dev && !o.force) throw precondition(`a plugin named ${name} is installed at ${this.link(name)}; --force replaces it with a link to ${real}`);
    const origin = `path:${real}`;
    const took = this.checkOrigin(name, origin, o.force);
    const row = this.rows.get(name);
    const needs = took !== null || !row?.consentedAt;
    const parts = consentParts(m, origin);
    if (took) {
      const what = took.what.length > 0 ? `deletes ${andList(took.what)}` : "";
      const threads = took.threads > 0 ? `removes ${threadsWords(took.threads)}` : "";
      parts.takeover = `It replaces the plugin ${name} from ${originWords(took.from)}: it ${[what, threads].filter(Boolean).join(" and ")}.`;
    }
    const text = consentWords(parts);
    if (o.dryRun || (needs && !o.consent)) {
      const shown = cur ? this.msg(cur) : undefined;
      return {
        // Whether it watches once it is on, and what it builds with: plugin.install's question shows a sandboxed thread the build.
        plugin: {
          ...(shown ?? {}), name, dir: real, dev: true, devPath: real, version: m.version, displayName: displayName(m), state: cur?.state ?? PluginState.DISABLED, enabled: cur?.enabled ?? false, needsConsent: needs, issues: warnings,
          devWatch: cur?.devWatch ?? false, devBuild: create(PluginDevBuildSchema, { command: devBuildCommand(cur?.devBuild ?? "") }),
        },
        needsConsent: needs,
        consentText: text,
        consent: parts,
      };
    }
    if (needs && o.shown && confirmDigestOf(text) !== o.shown) throw changedPrecondition(`plugin ${name}: it changed since you were asked; review it again`);
    const claimed = this.claim(name, origin, o.force);
    const p = this.place(m, real, { kind: "path", source: real, version: m.version, sha256: "", installedAt: new Date() });
    p.warnings = warnings;
    if (o.watch !== undefined) {
      p.devWatch = o.watch;
      this.log(name, o.watch ? `watching ${real} (build: ${devBuildCommand(o.build ?? p.devBuild)})` : "stopped watching");
    }
    if (o.build) p.devBuild = o.build;
    else if (o.watch === undefined && o.build === undefined) p.devBuild = p.devBuild || "";
    const res = this.enable(name, true, o.shown ? confirmDigestOf(consentText(m, origin)) : "");
    return { ...res, ...(claimed ? { removedThreadIds: claimed.removed } : {}) };
  }

  /** parseRef: what a plugin install ref names. */
  private parseRef(raw: string): { kind: "path" | "github" | "registry"; target: string; version: string } {
    const ref = raw.trim();
    if (ref === "") throw invalid("what to install: a plugin name, owner/repo, or a folder");
    if (ref.startsWith("/") || ref.startsWith("~")) return { kind: "path", target: ref.startsWith("~") ? HOME + ref.slice(1) : ref, version: "" };
    if (ref.startsWith(".")) throw invalid(`${q(ref)} is a relative path: give an absolute one, or run \`code-foundry plugin install ${ref}\` in a terminal, which resolves it`);
    if (ref.includes("/")) {
      const [repo = "", tag = ""] = ref.split("@");
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || ref.split("@").length > 2) throw invalid(`${q(ref)} is not owner/repo[@vX.Y.Z]`);
      if (tag && !VALID_VERSION.test(tag.replace(/^v/, ""))) throw invalid(`${q(ref)}: the tag must be vX.Y.Z`);
      return { kind: "github", target: repo, version: tag ? `v${tag.replace(/^v/, "")}` : "" };
    }
    const at = ref.indexOf("@");
    const name = at < 0 ? ref : ref.slice(0, at);
    const version = at < 0 ? "" : ref.slice(at + 1).replace(/^v/, "");
    if (!VALID_NAME.test(name)) throw invalid(`${q(name)} is not a plugin name`);
    if (version && !VALID_VERSION.test(version)) throw invalid(`${q(version)} is not a version (X.Y.Z)`);
    return { kind: "registry", target: name, version };
  }

  /** plugin.install: a registry name, a GitHub release, or a folder (linked only; enabling one is dev). */
  async install(req: { ref: string; force: boolean; enable: boolean; consent: boolean }): Promise<InstallInit> {
    const ref = this.parseRef(req.ref);
    if (ref.kind === "path") return this.installLink(ref.target, req);
    const fail = (err: unknown, name = "", version = ""): never => {
      this.registry.progress(req.ref, name, version, PluginInstallPhase.FAILED, plainWords(err));
      throw err;
    };
    this.registry.progress(req.ref, "", "", PluginInstallPhase.RESOLVING, `resolving ${req.ref}`);
    let e: Entry;
    let kind: "registry" | "github";
    let source: string;
    try {
      if (ref.kind === "github") {
        e = this.registry.release(ref.target, ref.version);
        kind = "github";
        source = ref.target;
      } else {
        const listed = this.registry.lookup(ref.target);
        if (!ref.version || ref.version === listed.manifest.version) {
          const why = this.registry.refusal(listed);
          if (why) throw precondition(why);
          e = listed;
        } else {
          e = this.registry.release(listed.repo, `v${ref.version}`);
        }
        kind = "registry";
        source = listed.registry;
      }
    } catch (err) {
      return fail(err);
    }
    const { name, version } = e.manifest;
    if (this.installing.has(name)) return fail(pageReadFailed(`failed precondition: plugin ${name} is being installed already`, "unavailable"));
    this.installing.add(name);
    try {
      const origin = `${kind}:${kind === "github" ? source.toLowerCase() : source}`;
      this.checkOrigin(name, origin, req.force);
      const cur = this.plugins.get(name);
      if (cur?.dev && !req.force) throw precondition(`plugin ${name} is a dev link to ${cur.devPath}; --force replaces it with the ${version} package`);
      const previous = cur && !cur.dev ? cur.manifest.version : "";
      if (cur && !cur.dev && previous === version && !req.force) {
        const res = this.finish(req, { kind, source, version, previousVersion: previous, changed: false, warnings: [] }, name);
        this.registry.progress(req.ref, name, version, PluginInstallPhase.DONE, `${name} ${version} is installed already`);
        return res;
      }
      await this.registry.download(req.ref, e, this.link(name));
      const took = this.claim(name, origin, req.force);
      const warnings = took ? [took.warning] : [];
      const p = this.place({ ...e.manifest }, "", { kind, source, version, sha256: "0".repeat(64), installedAt: new Date() });
      if (took) p.enabled = false;
      this.apply(p);
      this.log(name, previous ? `updated ${previous} → ${version} from ${source}` : `installed ${version} from ${source}`);
      const res = this.finish(took ? { ...req, consent: false } : req, { kind, source, version, previousVersion: previous, changed: true, warnings, removedThreadIds: took?.removed ?? [] }, name);
      this.registry.progress(req.ref, name, version, PluginInstallPhase.DONE, `installed ${name} ${version}`);
      return res;
    } catch (err) {
      return fail(err, name, version);
    } finally {
      this.installing.delete(name);
    }
  }

  /** installLink: a folder install, linked like plugin dev but not enabled unless asked. */
  private installLink(dir: string, req: { ref: string; force: boolean; enable: boolean; consent: boolean }): InstallInit {
    const { real, m, warnings } = this.devManifest(dir);
    const name = m.name;
    const cur = this.plugins.get(name);
    if (cur && !cur.dev && !req.force) throw precondition(`plugin ${name} is installed at ${this.link(name)}; --force replaces it with a link to ${real}`);
    const took = this.claim(name, `path:${real}`, req.force);
    const previous = cur?.manifest.version ?? "";
    const p = this.place(m, real, { kind: "path", source: real, version: m.version, sha256: "", installedAt: new Date() });
    p.warnings = warnings;
    this.apply(p);
    this.log(name, `linked ${real} as a dev plugin`);
    this.registry.progress(req.ref, name, m.version, PluginInstallPhase.DONE, `linked ${real}`);
    return this.finish(took ? { ...req, consent: false } : req, { kind: "path", source: real, version: m.version, previousVersion: previous, changed: true, warnings: [...warnings, ...(took ? [took.warning] : [])], removedThreadIds: took?.removed ?? [] }, name);
  }

  /** finishLocked: enable when asked (with the install's consent), then the response. */
  private finish(req: { enable: boolean; consent: boolean }, res: InstallFields, name: string): InstallInit {
    let consent = { needsConsent: false, consentText: "" };
    if (req.enable) {
      const er = this.enable(name, req.consent);
      consent = { needsConsent: er.needsConsent ?? false, consentText: er.consentText ?? "" };
    }
    return { removedThreadIds: [], ...res, ...consent, plugin: this.pluginMsg(name) ?? {} };
  }

  /** CheckUpdates: own-source offers, held ones, and newer versions from other sources. */
  private offers(): UpdateInit[] {
    const out: UpdateInit[] = [];
    const sorted = [...this.plugins.values()].sort((a, b) => a.name.localeCompare(b.name));
    for (const p of sorted) {
      const o = this.registry.offer(p.name);
      if (o.updateAvailable) out.push({ name: p.name, currentVersion: p.manifest.version, version: o.updateVersion ?? "", registry: o.updateRegistry ?? "" });
    }
    for (const p of sorted) {
      const h = this.registry.offer(p.name).heldUpdate;
      const e = this.registry.listed().find((x) => x.manifest.name === p.name);
      if (h) out.push({ name: p.name, currentVersion: p.manifest.version, version: h.version ?? "", registry: e?.registry ?? "", needsHost: h.minHostVersion ?? "", hostVersion: h.hostVersion || this.registry.host() });
    }
    for (const { entry } of this.registry.otherSources()) {
      const p = this.plugins.get(entry.manifest.name);
      if (!p) continue;
      const o = this.registry.offer(p.name);
      if (o.updateVersion && !newer(entry.manifest.version, o.updateVersion)) continue;
      if (o.heldUpdate?.version && !newer(entry.manifest.version, o.heldUpdate.version)) continue;
      out.push({ name: p.name, currentVersion: p.manifest.version, version: entry.manifest.version, registry: entry.registry, installedFrom: sourceLabel({ dev: p.dev, devPath: p.devPath, install: p.install ?? undefined }) });
    }
    return out;
  }

  /** The offers of plugin.update --check, of one plugin or all, as they are now. */
  offered(name: string): UpdateInit[] {
    return this.offers().filter((u) => !name || u.name === name);
  }

  /** plugin.update: install the offers (of one plugin, or all); check only lists them. */
  async update(name: string, check: boolean): Promise<UpdateInit[]> {
    if (name) {
      const p = this.plugins.get(name);
      if (!p) throw notFound(`no plugin ${q(name)}`);
      if (p.dev) throw precondition(`${name} is a dev plugin (linked from ${p.devPath}): rebuild it there, or \`plugin install ${name} --force\` to replace the link`);
    }
    let offers = this.offers();
    if (name) offers = offers.filter((u) => u.name === name);
    if (check) return offers;
    for (const u of offers) {
      if (u.installedFrom || u.hostVersion) continue;
      try {
        const res = await this.install({ ref: u.name, force: false, enable: false, consent: false });
        u.updated = res.changed;
        u.version = res.version;
      } catch (err) {
        u.error = plainWords(err);
      }
    }
    return offers;
  }

  /** What plugin.uninstall's question says of a plugin (plugin.list's displayName, dev, install kind); null for none. */
  uninstallFacts(name: string): UninstallFacts | null {
    const p = this.plugins.get(name);
    return p ? { displayName: p.manifest.displayName ?? "", dev: p.dev, bundled: p.install?.kind === "bundled" } : null;
  }

  /** How many threads a plugin has, archived ones too (plugin.uninstall's confirm). */
  threadCount(name: string): number {
    return this.deps.ownedThreads(`plugin:${name}`).length;
  }

  /** plugin.uninstall: stop it, remove its threads and package; purge deletes its secrets, data, logs and consent. */
  uninstall(name: string, purge: boolean): { removed: string; purged: string[]; removedThreadIds: string[] } {
    if (!VALID_NAME.test(name)) throw invalid(`${q(name)} is not a plugin name`);
    refuseBuiltIn(name, "uninstalled");
    const p = this.plugins.get(name);
    const leftovers = this.rows.has(name) || this.dataDirs.has(name) || (this.secrets.get(name) ?? []).length > 0;
    if (!p && !(purge && leftovers)) throw notFound(`no plugin ${q(name)} in ${this.dirs().pluginsDir}`);
    const row = this.rows.get(name);
    if (p) {
      p.enabled = false;
      if (p.state === PluginState.RUNNING || p.state === PluginState.STARTING) this.pluginDown(p);
    }
    const removedThreadIds = this.discard(p, name, "the plugin was uninstalled");
    // A reinstall starts with every skill on.
    this.skillOff.delete(name);
    let removed = "";
    if (p) {
      removed = this.link(name);
      this.plugins.delete(name);
      for (const [k, i] of this.instances) {
        if (i.plugin !== name) continue;
        this.letGoOfPage(k);
        i.view.close();
        if (i.grace) clearTimeout(i.grace);
        this.instances.delete(k);
      }
      this.removed(name);
    }
    if (!purge) return { removed, purged: [], removedThreadIds };
    const purged: string[] = [];
    const n = (this.secrets.get(name) ?? []).length;
    this.secrets.delete(name);
    if (n > 0) purged.push(`${String(n)} secret(s) from the Keychain`);
    if (this.dataDirs.delete(name)) purged.push(`its data in ${this.dirs().dataDir}/${name}`);
    this.logBufs.delete(name);
    purged.push("its logs");
    if (row) {
      this.rows.delete(name);
      purged.push("its consent and settings");
    }
    return { removed, purged, removedThreadIds };
  }

  // -------------------------------------------------------------------------------------
  // Surfaces

  /** factEnv's thread, project, workspace and worktree for a context. */
  private env(ctx: UiContext | undefined): { thread?: ThreadFacts; projectId: string; workspaceId: string; worktree: string } {
    const thread = ctx?.activeThreadId ? this.deps.thread(ctx.activeThreadId) : undefined;
    const projectId = ctx?.activeProjectId || thread?.projectId || "";
    const workspaceId = ctx?.activeWorkspaceId || thread?.workspaceId || "";
    const worktree = ctx?.activeWorktreePath || thread?.worktreePath || "";
    return { thread, projectId: projectId && this.deps.projectExists(projectId) ? projectId : "", workspaceId: workspaceId && this.deps.workspaceExists(workspaceId) ? workspaceId : "", worktree };
  }

  /** scopeOf: the instance's scope id for a surface in a context, or why the context lacks it. */
  private scopeOf(s: ManifestSurface, ctx: UiContext | undefined): { scope: string; why: string; threadId: string } {
    const env = this.env(ctx);
    switch (s.scope || "thread") {
      case "global":
        return { scope: "global", why: "", threadId: "" };
      case "project":
        return env.projectId ? { scope: `project:${env.projectId}`, why: "", threadId: "" } : { scope: "", why: "it shows a project: select one (or pass --context-project)", threadId: "" };
      case "workspace":
        return env.workspaceId ? { scope: `workspace:${env.workspaceId}`, why: "", threadId: "" } : { scope: "", why: "it shows a workspace: select one (or pass --context-workspace)", threadId: "" };
      case "worktree":
        return env.worktree ? { scope: `worktree:${env.worktree}`, why: "", threadId: "" } : { scope: "", why: "it shows a worktree: select one (or pass --context-worktree)", threadId: "" };
      case "pr":
        if (env.thread?.pr) return { scope: `pr:${env.thread.pr.slug}#${String(env.thread.pr.number)}`, why: "", threadId: env.thread.id };
        if (!env.thread) return { scope: "", why: "it shows a thread's pull request: select a thread (or pass --context-thread)", threadId: "" };
        return { scope: "", why: "the thread has no pull request", threadId: "" };
      case "item":
        return { scope: "", why: "it needs an item id (pass --item)", threadId: "" };
      case "file":
        return { scope: "", why: "it shows a file: choose it in Settings to draw File tabs (or pass --file)", threadId: "" };
      default:
        if (env.thread?.archived) return { scope: "", why: "the thread is archived", threadId: "" };
        if (env.thread) return { scope: `thread:${env.thread.id}`, why: "", threadId: env.thread.id };
        return { scope: "", why: "it shows a thread: select one (or pass --context-thread)", threadId: "" };
    }
  }

  /**
   * evalPredicate for the when clauses the mock's manifests have: hello's `hello.pinned`
   * (a thread the demo's Pin button pinned) and the checks surface's provider test (a pull
   * request whose checks no GitHub Actions run). Any other clause does not hold.
   */
  private evalWhen(src: string, ctx: UiContext | undefined): Availability {
    if (!src) return { ok: true, reason: "" };
    const no = { ok: false, reason: `its condition does not hold here: ${src}` };
    if (src === "hello.pinned") return this.pinned.has(ctx?.activeThreadId ?? "") ? { ok: true, reason: "" } : no;
    return no;
  }

  /** surfaceAvailability: the scope's context, then the when clause. */
  private availability(s: ManifestSurface, ctx: UiContext | undefined): Availability {
    const { why } = this.scopeOf(s, ctx);
    if (why) return { ok: false, reason: why };
    return this.evalWhen(s.when ?? "", ctx);
  }

  private surfaceAvailable(p: MockPlugin, s: ManifestSurface, ctx: UiContext | undefined): Availability {
    if (!p.enabled) return { ok: false, reason: `plugin ${p.name} is disabled` };
    return this.availability(s, ctx);
  }

  /** resolve: the instance a ref names, made when `create` (its first view comes when the plugin answers). */
  private resolve(ref: SurfaceRef, create: boolean): Instance {
    if (ref.instance) {
      const i = this.instances.get(ref.instance);
      if (!i) throw notFound(`no surface instance ${q(ref.instance)} (open it by plugin, surface and context first)`);
      return i;
    }
    const p = this.plugins.get(ref.plugin);
    if (!p) throw notFound(`no plugin ${q(ref.plugin)}`);
    const s = p.manifest.surfaces.find((x) => x.id === ref.surface);
    if (!s) throw notFound(`plugin ${ref.plugin} has no surface ${q(ref.surface)}`);
    if (!p.enabled) throw precondition(`plugin ${ref.plugin} is disabled`);
    // tabThread (target.go): a pull request surface that draws none of the app's views is told of no thread.
    const thread = s.scope === "pr" && !s.provides ? "" : (this.env(ref.context).thread?.id ?? "");
    const target = ref.target ? placeTarget(s.scope || "thread", targetKinds({ scope: s.scope || "thread", provides: s.provides }), ref.target, thread, this.deps, { tab: ref.tabId, kind: `plugin.${ref.plugin}.${ref.surface}` }, { id: s.id, provides: s.provides, globs: s.files, gallery: s.gallery }) : undefined;
    const { scope, why, threadId } = target ? { scope: target.scope, why: "", threadId: target.context.threadId ?? "" } : this.scopeOf(s, ref.context);
    if (why) throw precondition(`${ref.plugin} ${ref.surface} is not available here: ${why}`);
    const a = this.evalWhen(s.when ?? "", ref.context);
    if (!a.ok) throw precondition(`${ref.plugin} ${ref.surface} is not available here: ${a.reason}`);
    const key = `${ref.plugin}/${ref.surface}/${scope}`;
    const had = this.instances.get(key);
    if (had) {
      had.ref = ref;
      return had;
    }
    if (!create) throw notFound(`no surface instance ${q(key)} (watch it first)`);
    const view = new SurfaceInstance(key, threadId, target?.context.path);
    const inst: Instance = { key, plugin: ref.plugin, surface: ref.surface, ref, view, watchers: 0, closed: false, grace: null, moved: new AbortController(), ...(target && { told: target.context }) };
    this.instances.set(key, inst);
    if (p.state === PluginState.RUNNING) this.openView(inst);
    else {
      view.phase = SurfacePhase.PLUGIN_DOWN;
      view.message = this.whyDown(p);
    }
    return inst;
  }

  /** surface/open: the plugin's first view comes a moment later. */
  private openView(i: Instance): void {
    const p = this.plugins.get(i.plugin);
    const s = p?.manifest.surfaces.find((x) => x.id === i.surface);
    if (!p || !s) return;
    if (i.view.phase !== SurfacePhase.OPENING) {
      i.view.phase = SurfacePhase.OPENING;
      i.view.message = "";
      i.view.hub.publish(i.view.state(p.state));
    }
    this.later(this.openMs.get(p.name) ?? 150, () => {
      if (this.instances.get(i.key) !== i || i.closed || p.state !== PluginState.RUNNING) return;
      if (frontendOnly(p.manifest)) {
        const context = i.told ?? (i.view.threadId ? { threadId: i.view.threadId } : {});
        const { files, session } = this.packageOf(p);
        i.view.extras = { ...pageView(s.entry ?? "", context, session, files), preferencesId: `page:${i.key}` };
        i.view.pageErrors = [];
        i.view.show({ key: s.id, title: s.title, summary: `${displayName(p.manifest)} ${p.manifest.version}` });
      } else i.view.open(backendOf({ name: p.name, displayName: displayName(p.manifest), version: p.manifest.version }, s));
    });
  }

  /**
   * Manager.authorizePage: the page on screen that reads name; its `check` refuses another one in its place. Another model of a backend is not one.
   * `window`: the window relays the call from its page (FrontendCall.Window), and only then is a File tab's file the page's.
   */
  pageCaller(q: { instance: string; version: bigint; binding: string; tabId?: string }, name?: string, readOnly = true, window = false, granted = window): PageCaller {
    const inst = this.instances.get(q.instance);
    const { extras, threadId } = inst?.view ?? {};
    const page = extras?.frontend ?? extras?.pageAssets;
    const stale = () => {
      const view = this.instances.get(q.instance)?.view;
      return !extras || !page || view?.extras !== extras || (extras.frontend ? q.version !== BigInt(view.version) : q.version > BigInt(view.version)) || q.binding !== extras.preferencesId;
    };
    const check = () => {
      if (stale()) throw pageReadFailed("the page changed before this action reached it; try again", "unavailable");
    };
    // Before any of it ran (frontend_call.go notRunIfStale).
    if (stale()) throw pageNotRun("the page changed before this action reached it; try again");
    if (name !== undefined && !(readOnly ? page?.reads : page?.commands)?.includes(name)) throw pageReadFailed(`this page cannot run ${goQuote(name)}${nowCalled(name)}`);
    // Manager.fileGrant: the file that the user showed in the tab that the window names, to the
    // page of that tab (`granted`: the window relays its call or its watches).
    const told = inst?.told?.path ?? "";
    const grant = granted && inst && told && q.tabId ? this.deps.fileGrants?.().grant(q.tabId, `plugin.${inst.plugin}.${inst.surface}`, told) : undefined;
    // Manager.viewFile: the file of a File tab, where its links lead, from the tab and never from
    // the page; none that pages may not read, unless the user showed it there.
    const real = window && told ? (this.deps.realOf?.(told) ?? told) : "";
    const file = real && (!pageRefused(real) || grant?.covers(real)) ? real : "";
    return { path: "", view: this.openPage(q.instance), check, ...(threadId && { thread: threadId }), ...(file && { file }), ...(window && q.tabId && { tab: q.tabId }), ...(grant && { grant }) };
  }

  /**
   * The page of an instance as long as its version is on screen (frontend_call.go WithOpenPage):
   * what a page's file.stat gives its addresses by. Another version lets go of the last one's;
   * one whose instance closes keeps them until the plugin goes, which only the mock allows.
   */
  private openPage(instance: string): string {
    const key = `plugin:${instance}:${String(this.instances.get(instance)?.view.version ?? 0)}`;
    const held = this.pageHolds.get(instance);
    if (held?.key === key) return key;
    held?.release();
    this.pageHolds.set(instance, { key, release: this.deps.holdPage?.(key) ?? (() => undefined) });
    return key;
  }

  private letGoOfPage(instance: string): void {
    this.pageHolds.get(instance)?.release();
    this.pageHolds.delete(instance);
  }

  /** PageService.Store of a plugin's page: a mounted page's own values and what its surface shares. */
  pagePreferences(q: { instance: string; preferencesId: string; stateJson?: string; sharedJson?: string }): { stateJson: string; sharedJson: string } {
    const i = this.instances.get(q.instance);
    if (!i || i.view.extras.preferencesId !== q.preferencesId) throw precondition("the page changed before this action reached it; try again");
    return this.preferences.handle(q.instance, q);
  }

  /** PageService.Report: kept for GetSurface, and each new one a line in the plugin's log. */
  reportPageErrors(q: { instance: string; preferencesId: string; version: bigint; errors: { message: string; failed: boolean; count: number }[] }): void {
    const i = this.instances.get(q.instance);
    if (!i || i.view.extras.preferencesId !== q.preferencesId || q.version !== BigInt(i.view.version)) throw precondition("the page changed before this action reached it; try again");
    for (const e of q.errors) {
      if (!i.view.pageErrors.some((o) => o.message === e.message && o.failed === e.failed)) this.log(i.plugin, `page ${i.key} ${e.failed ? "failed: " : ""}${e.message}`);
    }
    i.view.pageErrors = q.errors.map(({ message, failed, count }) => ({ message, failed, count }));
    const p = this.plugins.get(i.plugin);
    if (p) i.view.hub.publish(i.view.state(p.state));
  }

  /** A project or a worktree came or went: a target can be in another checkout now. */
  projectsChanged(): void {
    this.scheduleRecheck();
  }

  /** The open instances whose context went away close (closed: <why>); a closed one that holds again and is watched reopens. */
  threadsChanged(): void {
    this.scheduleRecheck();
    // hello's watch selects the total: it hears of a change of it, and logs it.
    if (this.plugins.get("hello")?.state !== PluginState.RUNNING) return;
    const total = this.deps.threadTotal();
    if (total === this.helloThreads) return;
    this.helloThreads = total;
    this.log("hello", `threads total=${String(total)}`, "log", "info");
  }

  private scheduleRecheck(): void {
    if (this.recheckTimer || this.instances.size === 0) return;
    this.recheckTimer = setTimeout(() => {
      this.recheckTimer = null;
      this.recheck();
    }, CLOSE_DELAY_MS);
  }

  /** Whether the target names another instance now, or none: the watchers are refused then. */
  private targetMoved(i: Instance): boolean {
    try {
      return this.resolve(i.ref, true) !== i;
    } catch {
      return true;
    }
  }

  private recheck(): void {
    for (const i of this.instances.values()) {
      const p = this.plugins.get(i.plugin);
      const s = p?.manifest.surfaces.find((x) => x.id === i.surface);
      if (!p?.enabled || !s) continue;
      if (i.told && i.watchers > 0 && this.targetMoved(i)) {
        i.moved.abort();
        i.moved = new AbortController();
        continue;
      }
      const a = i.told ? { ok: true, reason: "" } : this.availability(s, i.ref.context);
      if (!a.ok && !i.closed) {
        i.closed = true;
        i.view.phase = SurfacePhase.FAILED;
        i.view.message = `closed: ${a.reason}`;
        i.view.hub.publish(i.view.state(p.state));
      } else if (a.ok && i.closed && i.watchers > 0) {
        i.closed = false;
        if (p.state === PluginState.RUNNING) this.openView(i);
      }
    }
  }

  /** A page package's files and session, which every page of it shares in this run of the daemon. */
  private packageOf(p: MockPlugin): { files: Record<string, Uint8Array>; session: string } {
    const { files, session } = p.install?.kind === "bundled"
      ? bundledPackage(p.name)
      : { files: this.deps.diskFiles?.(p.dev ? p.devPath : this.link(p.name)) ?? {}, session: `${p.name}-${String(p.startedAt?.getTime())}` };
    return { files, session: this.run === 0 ? session : `${session}.${String(this.run)}` };
  }

  /**
   * The daemon restarted (World.restartDaemon). Its plugins ran in it: every surface's instance
   * went with it, and the streams of their pages end, as the GUI's watches of them do when the
   * daemon exits. A page watched again is a new instance, and its document a new one.
   */
  daemonRestarted(): void {
    this.run++;
    // Out of the map first: a stream that ends now leaves no grace behind (serve).
    const gone = [...this.instances];
    this.instances.clear();
    for (const [k, i] of gone) {
      this.letGoOfPage(k);
      if (i.grace) clearTimeout(i.grace);
      i.view.close();
    }
  }

  /**
   * PageService.Open with `ahead` (api.Plugin.sendAhead): the package part of the surface's page,
   * for a document loaded before its tab, and nothing opened.
   */
  ahead(ref: SurfaceRef): SurfaceUpdateInit {
    const p = this.plugins.get(ref.plugin);
    if (p?.state !== PluginState.RUNNING || !frontendOnly(p.manifest)) throw new ConnectError(`${ref.plugin} has no running page package`, Code.FailedPrecondition);
    const s = p.manifest.surfaces.find((x) => x.id === ref.surface);
    if (!s) throw new ConnectError(`${ref.plugin} has no surface ${goQuote(ref.surface)}`, Code.FailedPrecondition);
    const { files, session } = this.packageOf(p);
    const f = pageView(s.entry ?? "", {}, session, files).frontend;
    return { update: { case: "view", value: { frontend: { entry: f?.entry, files: f?.files, packageSession: f?.packageSession } } } };
  }

  /** PageService.Open of a plugin's view: the state, the view when there is one, then every update. */
  async *watch(ref: SurfaceRef, signal: AbortSignal): AsyncGenerator<SurfaceUpdateInit> {
    for (;;) {
      const inst = this.resolve(ref, true);
      const { moved } = inst;
      yield* this.serve(inst, AbortSignal.any([signal, moved.signal]));
      if (signal.aborted || !moved.signal.aborted) return;
    }
  }

  private async *serve(inst: Instance, signal: AbortSignal): AsyncGenerator<SurfaceUpdateInit> {
    const p = this.plugin(inst.plugin);
    if (inst.closed) {
      // Opening a closed instance's view reopens it from OPENING.
      const s = p.manifest.surfaces.find((x) => x.id === inst.surface);
      if (s && (inst.told || this.availability(s, inst.ref.context).ok)) {
        inst.closed = false;
        inst.view.phase = SurfacePhase.OPENING;
        inst.view.message = "";
        if (p.state === PluginState.RUNNING) this.openView(inst);
      }
    }
    // A bundled package is read as built: a page that opened before an edit to it opens again with the edit (a reload in `make drive`).
    if (p.install?.kind === "bundled" && inst.view.phase === SurfacePhase.LIVE && inst.view.extras.frontend?.packageSession !== this.packageOf(p).session) this.openView(inst);
    if (inst.grace) clearTimeout(inst.grace);
    inst.grace = null;
    inst.watchers++;
    try {
      const initial: SurfaceUpdateInit[] = [inst.view.state(p.state)];
      const v = inst.view.viewUpdate();
      if (v) initial.push(v);
      for await (const u of inst.view.hub.subscribe(signal, initial)) {
        // The real daemon sends the live state after the first view.
        yield u;
        if (u.update?.case === "view" && inst.view.phase === SurfacePhase.LIVE) yield inst.view.state(p.state);
      }
    } finally {
      inst.watchers--;
      if (inst.watchers === 0) inst.view.pageErrors = [];
      if (inst.watchers === 0 && this.instances.get(inst.key) === inst) {
        inst.grace = setTimeout(() => {
          inst.grace = null;
          if (inst.watchers > 0) return;
          inst.closed = true;
          inst.view.phase = SurfacePhase.FAILED;
          inst.view.message = "closed: no one watched it";
        }, SURFACE_GRACE_MS);
        inst.grace.unref();
      }
    }
  }

  /** plugin.check (api.Plugin.GetSurface): open it as a tab would, wait for a current view and settle. */
  async getSurface(req: { ref?: SurfaceRef; waitMs: number; settleMs: number }, outerSignal?: AbortSignal): Promise<SurfaceInit> {
    const ref = req.ref ?? ({ plugin: "", surface: "", instance: "" } as SurfaceRef);
    const ac = new AbortController();
    outerSignal?.addEventListener("abort", () => {
      ac.abort();
    });
    const stream = this.watch(ref, ac.signal);
    const out: SurfaceInit = {};
    let view: { version: bigint } | undefined;
    let pending: SurfaceInit["state"];
    const isPending = (s: SurfaceInit["state"]) =>
      s?.phase === SurfacePhase.OPENING || (s?.phase === SurfacePhase.PLUGIN_DOWN && (s.pluginState === PluginState.STARTING || s.pluginState === PluginState.STOPPING));
    const next = (ms: number) =>
      Promise.race([
        stream.next(),
        new Promise<"timeout">((r) => {
          const t = setTimeout(() => {
            r("timeout");
          }, ms);
          t.unref();
        }),
      ]);
    const wait = req.waitMs > 0 ? req.waitMs : DEFAULT_SURFACE_WAIT_MS;
    const deadline = Date.now() + wait;
    let settleAt = Infinity;
    let open = true;
    try {
      for (;;) {
        const left = Math.min(deadline, settleAt) - Date.now();
        if (left <= 0) break;
        const r = await next(left);
        if (r === "timeout") break;
        if (r.done) {
          open = false;
          break;
        }
        const u = r.value.update;
        if (u?.case === "state") {
          pending = u.value;
          out.state = u.value;
          if (u.value.phase === SurfacePhase.FAILED) break;
          if (isPending(u.value)) settleAt = Infinity;
          else if (view) settleAt = Date.now() + GET_SURFACE_SETTLE_MS;
        } else if (u?.case === "view") {
          view = { version: u.value.version ?? 0n };
          out.view = u.value;
          if (!pending || !isPending(pending)) break;
        }
      }
      const quiet = Math.min(Math.max(req.settleMs, 0), MAX_SURFACE_SETTLE_MS);
      if (open && quiet > 0 && view && out.state?.phase !== SurfacePhase.FAILED) {
        const limit = Date.now() + MAX_SURFACE_SETTLE_MS;
        let still = Date.now() + quiet;
        for (;;) {
          const left = Math.min(still, limit) - Date.now();
          if (left <= 0) break;
          const r = await next(left);
          if (r === "timeout" || r.done) break;
          const u = r.value.update;
          if (u?.case === "state") out.state = u.value;
          else if (u?.case === "view") {
            view = { version: u.value.version ?? 0n };
            out.view = u.value;
            still = Date.now() + quiet;
          }
        }
      }
    } finally {
      ac.abort();
      void stream.return(undefined);
    }
    return out;
  }

  /** PluginService.Act: one of the actions that the current page has, then the plugin's surface/act. */
  async act(req: SurfaceActRequest): Promise<bigint> {
    const instance = req.instance || this.resolve(req.ref ?? ({ plugin: "", surface: "", instance: "" } as SurfaceRef), false).key;
    const inst = this.instances.get(instance);
    if (!inst) throw notFound(`no surface instance ${q(instance)} (watch it first)`);
    const p = this.plugins.get(inst.plugin);
    if (p?.state !== PluginState.RUNNING) throw precondition(this.whyDown(p, inst.plugin));
    const { view } = inst;
    if (inst.closed || !view.page) throw precondition(`${instance} is not open (watch it first)`);
    const current = BigInt(view.version);
    if (req.version && req.version !== current) {
      this.log(inst.plugin, `act on version ${String(req.version)} of ${instance} refused: gone (the current one is ${String(current)})`);
      throw staleVersion();
    }
    const key = req.action;
    if (!key) throw invalid("name the action");
    if (!view.page.actions?.some((a) => a.name === key)) throw invalid(`the page has no action ${q(key)} now`);
    const ctx = req.context ?? (req.instance ? undefined : req.ref?.context);
    this.log(inst.plugin, `${key} on ${instance} (version ${String(current)})`);
    await refusals(() => view.act(key, this.pageHost, ctx));
    return current;
  }

  /** PageService.Backend: a request that the page on screen has, answered by its backend. */
  async requestPageBackend(q: { instance: string; version: bigint; binding: string; name: string; inputJson: string; context?: UiContext | undefined }): Promise<string> {
    const i = this.instances.get(q.instance);
    const { view } = i ?? {};
    if (!i || !view?.page || view.phase !== SurfacePhase.LIVE || q.binding !== view.extras.preferencesId || q.version !== BigInt(view.version)) throw staleVersion();
    if (!view.page.requests?.some((r) => r.name === q.name)) throw precondition(`request ${goQuote(q.name)} is unavailable on this page`);
    return goJSON(await refusals(() => view.request(q.name, this.pageHost, JSON.parse(q.inputJson) as Record<string, unknown>, q.context)));
  }

  /** What a plugin's backend reaches through its host. */
  private readonly pageHost: PageHost = {
    pin: (threadId, on) => {
      if (on) this.pinned.add(threadId);
      else this.pinned.delete(threadId);
      this.bumpEpoch();
    },
    send: (threadId, text) => {
      this.deps.sendToThread(threadId, text);
    },
    invoke: async (name, args, ctx) => {
      await this.deps.invoke?.(name, args, { ...ctx, origin: CallOrigin.PLUGIN } as UiContext);
    },
    clock: () => this.deps.helloShell().id,
  };

  /** PluginService.ShotSurface: the sizes checked, then no app to draw it (the mock has no window to capture). */
  shot(shots: MockShots, req: { ref?: SurfaceRef; instance: string; minVersion?: bigint; width: number; height: number }, signal?: AbortSignal): Promise<MessageInitShape<typeof ShotSurfaceResponseSchema>> {
    if (!req.instance && (!req.ref?.plugin || !req.ref.surface)) throw new ConnectError("name the surface: an instance or a ref", Code.InvalidArgument);
    const w = req.width || SHOT.width;
    const h = req.height || SHOT.height;
    if (w < SHOT.minWidth || w > SHOT.maxWidth) throw new ConnectError(`width ${String(w)} is out of bounds (${String(SHOT.minWidth)} to ${String(SHOT.maxWidth)})`, Code.InvalidArgument);
    if (h < SHOT.minHeight || h > SHOT.maxHeight) throw new ConnectError(`height ${String(h)} is out of bounds (${String(SHOT.minHeight)} to ${String(SHOT.maxHeight)})`, Code.InvalidArgument);
    // ShotSurface hands the shot to the app's host as asked; the host finds the surface.
    return shots.shoot({ ...(req.ref ? { ref: req.ref } : {}), instance: req.instance, minVersion: req.minVersion ?? 0n, width: w, height: h }, signal).then(
      (r) => ({ png: r.png, width: w, height: h, contentHeight: r.contentHeight }),
      (err: unknown) => {
        throw surfaceShotError(err);
      },
    );
  }

  // -------------------------------------------------------------------------------------
  // The plugins' own commands and show commands (registered while a plugin is enabled)

  /** commandsFor: an enabled plugin's manifest commands, then a show command per surface. */
  commands(): CommandEntry[] {
    const out: CommandEntry[] = [];
    for (const p of [...this.plugins.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      if (!p.enabled || p.loadErr) continue;
      const cat = displayName(p.manifest);
      for (const c of p.manifest.commands) {
        const args: ArgDef[] = [];
        const declArgs: Record<string, DeclaredArg> = {};
        for (const a of c.args ?? []) {
          const type = ARG_TYPES[a.type ?? ""] ?? ArgType.STRING;
          const context = (["thread", "project", "worktree", "terminal", "pr"] as const).find((x) => x === a.context);
          const id = type === ArgType.STRING && (a.context === "thread" || a.context === "terminal") ? a.context : undefined;
          args.push({
            name: a.name,
            type,
            required: (a.required ?? false) && !context,
            description: listed(a.description ?? "", context),
            enumValues: a.enum ?? [],
            defaultValue: a.default ?? "",
            positional: a.positional ?? false,
            ...(id ? { id: true } : {}),
            ...(context ? { contextBound: true } : {}),
          });
          // A pr arg's last default, the thread's pull request, is the plugin store's (prArgs), which refuses a required one without.
          declArgs[a.name] = { ...(context ? { context } : {}), ...(a.required && context !== "pr" ? { required: true } : {}), ...(id ? { id } : {}) };
        }
        const when = c.when ?? "";
        out.push({
          cmd: {
            name: `plugin.${p.name}.${c.name}`,
            title: c.title,
            category: cat,
            description: c.description,
            keybindings: [],
            args,
            rows: c.rows?.map((r) => ({ call: formatCall(`plugin.${p.name}.${c.name}`, args, r.args), args: r.args, title: r.title, description: r.description ?? c.description, category: cat, keybindings: [] })),
            ...(when ? { whyUnavailable: (ctx: UiContext | undefined) => this.evalWhen(when, ctx).reason, whenUnknown: (ctx: UiContext | undefined) => this.evalWhen(when, ctx).unknown ?? false } : {}),
          },
          declared: { ...(c.confirm ? { confirm: c.confirm } : {}), args: declArgs } satisfies DeclaredCommand,
          when: (ctx) => this.evalWhen(when, ctx).ok,
          run: (ctx, a) => this.runCommand(p.name, c.name, ctx, a),
        });
      }
      const builtIn = builtInOf(p.name);
      for (const s of p.manifest.surfaces) if (!builtIn[s.id]) out.push(this.showCommand(p, s));
    }
    return out;
  }

  /** contextPR: the context's pull request tab, else its thread's first pull request; "" for none. */
  private contextPR(ctx: UiContext | undefined): string {
    if (ctx?.activePullRequest) return ctx.activePullRequest;
    const pr = this.env(ctx).thread?.pr;
    return pr ? `${pr.slug.toLowerCase()}#${String(pr.number)}` : "";
  }

  /** prArgs: a command's pr args filled from the context, else the thread's pull request, and checked. */
  private prArgs(name: string, cmd: string, ctx: UiContext | undefined, a: Record<string, string>): Record<string, string> {
    const spec = this.plugins.get(name)?.manifest.commands.find((c) => c.name === cmd);
    const prArgs = new Set((spec?.args ?? []).filter((arg) => arg.context === "pr").map((arg) => arg.name));
    const out = Object.fromEntries(Object.entries(a).filter(([k]) => !prArgs.has(k)));
    for (const arg of spec?.args ?? []) {
      if (arg.context !== "pr") continue;
      const v = a[arg.name] || this.contextPR(ctx);
      if (!v) {
        if (arg.required) throw new CommandError("invalid", `missing --${arg.name} (default: the pull request tab, else the active thread's pull request; there is none)`);
        continue;
      }
      try {
        out[arg.name] = normalizePullRequestRef(v);
      } catch (err) {
        throw new CommandError("invalid", (err as Error).message);
      }
    }
    return out;
  }

  /**
   * Manager.Menu: what a thread's menu (item: its id) or a pull request's (owner/name#123)
   * offers of the enabled plugins' commands, by plugin (display name order), each in the
   * manifest's order: those that list the menu and whose when clause holds for the item, or
   * is not known yet (unavailable says why).
   */
  menu(menu: "thread" | "pr", item: string): Command[] {
    const ctx = create(UiContextSchema, menu === "pr" ? { activePullRequest: item } : { activeThreadId: item });
    const plugins = [...this.plugins.values()].filter((p) => p.enabled && !p.loadErr).sort((x, y) =>
      displayName(x.manifest).toLowerCase().localeCompare(displayName(y.manifest).toLowerCase()) || x.name.localeCompare(y.name));
    return plugins.flatMap((p) => p.manifest.commands.flatMap((c): Command[] => {
      const arg = c.args?.find((x) => x.context === menu);
      if (!arg || !(c.menus ?? []).includes(menu)) return [];
      const a = this.evalWhen(c.when ?? "", ctx);
      if (!a.ok && !a.unknown) return [];
      return [{
        name: `plugin.${p.name}.${c.name}`, title: c.title, kind: "action", category: displayName(p.manifest), args: [], result: [],
        ...((c.confirm ?? "") !== "" && { confirm: true }), plugin: p.name, arg: arg.name, ...(!a.ok && { unavailable: a.reason || "not known yet" }),
      }];
    }));
  }

  /** hello's greet-pick (plugins/examples/hello/main.go greetPick): the user picks who to greet. */
  private async greetPick(ctx: UiContext | undefined): Promise<InvokeOut> {
    const people = [
      { id: "ada", name: "Ada", icon: "user", detail: "Engines", group: "Team" },
      { id: "sam", name: "Sam", icon: "user", detail: "Compilers", group: "Team" },
      { id: "kim", name: "Kim", icon: "user", group: "Team", disabled: "Away today" },
      { id: "world", name: "The world", icon: "globe", group: "Everyone" },
    ];
    const call = { ...ctx, origin: CallOrigin.PLUGIN, dialogCaller: { name: "Hello", forUser: true } } as UiContext;
    const out = await this.deps.invoke?.("picker.show", { title: "Say hello to", placeholder: "Name…", items: JSON.stringify(people) }, call);
    const picked = typeof out === "object" ? (JSON.parse(out.resultJson || "{}") as PickerResult) : undefined;
    if (picked?.status !== "resolved") return { message: `nobody greeted (${picked?.reason ?? ""})`, resultJson: "" };
    const who = people.find((p) => p.id === picked.data?.item);
    if (!who) throw new CommandError("refused", `picker.show answered with a row it was not given: "${picked.data?.item ?? ""}"`, true);
    return { message: `Hello, ${who.name}!`, resultJson: JSON.stringify({ greeting: `Hello, ${who.name}!` }) };
  }

  /** hello's ask (plugins/examples/hello/main.go ask): a question with three buttons, and which the user pressed. */
  private async askHow(ctx: UiContext | undefined): Promise<InvokeOut> {
    const buttons = [{ id: "wave", label: "Wave" }, { id: "nod", label: "Nod" }, { id: "hug", label: "Hug" }];
    const call = { ...ctx, origin: CallOrigin.PLUGIN, dialogCaller: { name: "Hello", plugin: "hello", backend: true, forUser: true } } as UiContext;
    const out = await this.deps.invoke?.("dialog.show", { title: "How should Hello greet you?", subtitle: "A greeting from the Hello plugin", text: "Pick one, and the command says which you pressed.", buttons: JSON.stringify(buttons) }, call);
    const answer = typeof out === "object" ? (JSON.parse(out.resultJson || "{}") as QuestionResult) : undefined;
    if (answer?.status !== "resolved") {
      const how = answer?.reason ?? "";
      return { message: `You closed the question (${how})`, resultJson: JSON.stringify({ closed: how }) };
    }
    const button = buttons.find((b) => b.id === answer.data?.button);
    if (!button) throw new CommandError("refused", `dialog.show answered with a button it was not given: "${answer.data?.button ?? ""}"`, true);
    return { message: `You pressed ${button.label}`, resultJson: JSON.stringify({ pressed: button.id }) };
  }

  /** runCommand: refused while the plugin is not running; else what the plugin answers. */
  private runCommand(name: string, cmd: string, ctx: UiContext | undefined, given: Record<string, string>): string | Promise<InvokeOut> {
    const p = this.plugins.get(name);
    if (p?.state !== PluginState.RUNNING) throw new CommandError("refused", this.commandDown(p, name), true, { why: "unavailable" });
    if ((ctx as Partial<CallContext> | undefined)?.fromUser) this.deps.userRan?.(name);
    const a = this.prArgs(name, cmd, ctx, given);
    // hello's greet and minimal's hello: the greeting, and its JSON for --json.
    const greeting = (who: string) => Promise.resolve({ message: `Hello, ${who}!`, resultJson: JSON.stringify({ greeting: `Hello, ${who}!` }) });
    if (name === "minimal" && cmd === "hello") return greeting(a.name ?? "");
    if (name !== "hello") return "";
    const thread = a.thread || ctx?.activeThreadId || "";
    if (!thread && ["send", "mark", "unpin", "open"].includes(cmd)) throw new CommandError("refused", "no thread: run it from a thread, or pass --thread <id>", true);
    switch (cmd) {
      case "greet":
        return greeting(a.name ?? "");
      case "greet-pr": {
        if (!a.pr) throw new CommandError("refused", "no pull request: run it from a pull request's menu, or pass --pr owner/name#123", true);
        const said = `Hello, ${a.pr}!`;
        return Promise.resolve({ message: said, resultJson: JSON.stringify({ greeting: said, pr: a.pr }) });
      }
      case "greet-pick":
        // Who to greet, picked in the palette (picker.show) while the command runs for the user.
        return this.greetPick(ctx);
      case "ask":
        // A question in the app's dialog (dialog.show) while the command runs for the user.
        return this.askHow(ctx);
      case "send":
        this.deps.sendToThread(thread, a.text || "Hello from the hello plugin.");
        return `sent: sent to thread ${thread}`;
      case "remember":
        this.storeSecret("hello", "word");
        this.helloWord = a.word ?? "";
        return "remembered (in the Keychain)";
      case "recall":
        return (this.secrets.get("hello") ?? []).some((x) => x.key === "word") ? `the word is ${this.helloWord || "hello"}` : "nothing remembered yet (code-foundry plugin hello remember <word>)";
      case "forget":
        this.secrets.set(
          "hello",
          (this.secrets.get("hello") ?? []).filter((x) => x.key !== "word"),
        );
        this.secretsChanged("hello");
        return "forgotten";
      case "unpin":
        this.pinned.delete(thread);
        this.bumpEpoch();
        return `unpinned from ${thread}`;
      case "open":
        return this.deps.invoke?.("plugin.hello.show.demo", { focus: "true" }, { activeThreadId: thread, origin: CallOrigin.PLUGIN } as UiContext) ?? "";
      case "threads":
        // What its watch of thread.list last heard.
        return Promise.resolve({ message: `${String(this.helloThreads)} threads`, resultJson: JSON.stringify({ threads: this.helloThreads }) });
      case "read-shell": {
        // readShell: the clock terminal's text with its scrollback.
        const sh = this.deps.helloShell();
        const all = sh.text.replace(/\n+$/, "");
        const lines = all === "" ? 0 : all.split("\n").length;
        return Promise.resolve({ message: `Clock ${sh.id}: ${String(lines)} lines\n${all}`, resultJson: goJSON({ lines, terminalId: sh.id, text: all, truncated: false }) });
      }
      case "fire-tick": {
        // hello's fireTick: for the given every, or for each armed one.
        const targets = a.every ? [a.every] : this.tick.armed();
        if (targets.length === 0) return "nobody subscribes to tick; subscribe a thread with: code-foundry thread subscribe --plugin hello/tick --arg every=2s";
        const lines = targets.map((every) => {
          const r = this.fireTick(every, this.tick.next(every), a["time-sensitive"] === "true");
          return `fired tick for every=${every}: woke ${String(r.woke)}${r.outcome === "routed" ? "; a thread got it, so no notification" : `; notification ${r.key} ${r.outcome}`}`;
        });
        lines.push(`Wait for the next one: code-foundry thread subscribe --plugin hello/tick --arg every=${targets[0] ?? ""}`);
        return lines.join("\n");
      }
      case "mark": {
        const level = a.level ?? "";
        if (level === "none") return this.deps.notes.withdrawActive("hello", `mark:${thread}`) ? `withdrew the mark on ${thread}` : `no mark on ${thread}`;
        const r = this.hostNotify(
          { source: "hello", key: `mark:${thread}`, level, title: a.reason ?? "", threadId: thread, actions: [{ label: "Open Hello", kind: "command", arg: "open", args: { thread }, resolves: false }] },
          "mark",
        );
        return `${level} mark on ${thread}: ${a.reason ?? ""} (${r.outcome}, ${r.status})`;
      }
      default:
        return "";
    }
  }

  /** host notify on behalf of a plugin command: a refusal is the command's error, prefixed as the example wraps it. */
  private hostNotify(p: Parameters<PluginDeps["notes"]["pluginPost"]>[0], what: string): { key: string; outcome: string; status: string } {
    try {
      return this.deps.notes.pluginPost(p);
    } catch (err) {
      throw new CommandError("refused", `${what}: ${(err as Error).message}`, true);
    }
  }

  openPluginTab(ctx: UiContext | undefined, a: Record<string, string>): InvokeOut {
    const p = this.plugins.get(a.plugin ?? "");
    if (!p) throw notFound("no such plugin");
    const s = p.manifest.surfaces.find((view) => view.id === a.view);
    if (!s) throw notFound("no such surface");
    // A view's built-in is the app's own view, in that view's tab (Manager.surfaceTab).
    const kind = builtInOf(p.name)[s.id];
    if (kind && kind in viewRoles) {
      const role = viewRoles[kind as keyof typeof viewRoles];
      throw precondition(`${p.name}.${s.id} is the app's own ${role.title.toLowerCase()}, with no tab of its own: ${role.opens} opens it`);
    }
    if (a.item !== undefined || a.repo !== undefined || a.number !== undefined) throw precondition("the mock daemon opens no tab for an item or a pull request");
    const available = this.surfaceAvailable(p, s, ctx);
    if (!available.ok) throw precondition(available.reason);
    if (s.scope === "project" || s.scope === "workspace" || s.scope === "worktree") throw precondition(`use the surface's show command for ${s.scope} tabs`);
    const out = this.placeTab(p, s, this.scopeOf(s, ctx).threadId, ctx, a);
    // What a page's plugin.open gives (pageapi.NavigationResult): the message has the tab's ids.
    const tab = JSON.parse(out.resultJson) as { existing?: boolean; focused?: boolean };
    return { ...out, resultJson: JSON.stringify({ existing: tab.existing === true, focused: tab.focused === true }) };
  }

  private placeTab(p: MockPlugin, s: ManifestSurface, thread: string, ctx: UiContext | undefined, a: Record<string, string>): InvokeOut {
    const focus = a.focus !== undefined && a.focus !== "" ? a.focus === "true" : fromUser(ctx);
    const r = this.deps.openTab({ kind: `plugin.${p.name}.${s.id}`, thread, title: s.title }, focus, a.pane || undefined, askingThread(ctx), takesKeyboard(ctx, focus));
    const verb = r.existing ? "found" : "opened";
    const where = r.pane ? `in pane ${r.pane}` : `beside thread ${thread}`;
    let msg = thread && r.pane ? `${verb} ${s.title} for thread ${thread} as tab ${r.tab ?? ""} ${where}` : `${verb} ${s.title} as tab ${r.tab ?? ""} ${where}`;
    if (!focus) msg += " (the user's focus did not move)";
    // plugin.ShowResult (command.PluginTab): the pane left out while the tab waits beside a thread no window shows.
    const json = { ...(thread ? { threadId: thread } : {}), spaceId: r.space ?? "", ...(r.pane ? { paneId: r.pane } : {}), tabId: r.tab ?? "", ...(r.existing ? { existing: true } : {}), ...(focus ? { focused: true } : {}) };
    // ShowCommandResult: the tab is the window's when it took the focus.
    return navigated({ message: msg, resultJson: JSON.stringify(json) }, focus, r.tab, r.rev);
  }

  /** showCommands: Show <Title>, available where the surface is. */
  private showCommand(p: MockPlugin, s: ManifestSurface): CommandEntry {
    const scope = s.scope || "thread";
    const threadScoped = scope === "thread" || scope === "pr";
    const display = displayName(p.manifest);
    const args: ArgDef[] = [];
    const declArgs: Record<string, DeclaredArg> = { pane: { id: "pane" } };
    if (threadScoped) {
      args.push(
        { name: "thread", type: ArgType.STRING, required: false, description: listed("Thread id; the tab opens beside it without taking the user's focus (or a unique suffix of 4+ characters)", "thread"), id: true, contextBound: true },
        { name: "focus", type: ArgType.BOOL, required: false, description: "Also take the user's focus to the tab; only when the user asked to be taken there" },
      );
      declArgs.thread = { context: "thread", id: "thread" };
    } else if (scope === "project") {
      args.push({ name: "project", type: ArgType.STRING, required: false, description: listed("Project id", "project"), contextBound: true });
      declArgs.project = { context: "project" };
    } else if (scope === "worktree") {
      args.push({ name: "worktree", type: ArgType.PATH, required: false, description: listed("Worktree path", "worktree"), contextBound: true });
      declArgs.worktree = { context: "worktree" };
    }
    args.push({ name: "pane", type: ArgType.STRING, required: false, description: "Open the tab in this pane (the pane's + menu); an open one is focused where it is (or a unique suffix of 4+ characters)", id: true });
    const as = threadScoped ? "as a tab linked to the thread, beside it by the app's placement rules (an open one is found, not doubled)" : "as a tab";
    return {
      cmd: {
        name: `plugin.${p.name}.show.${s.id}`,
        title: `Show ${s.title}`,
        category: display,
        description: `Open ${display}'s ${s.title} surface ${as} (${scope} scope). Available where the surface is: \`code-foundry plugin check ${p.name} ${s.id}\` prints its view.`,
        keybindings: [],
        args,
        whyUnavailable: (ctx) => this.availability(s, ctx).reason,
        whenUnknown: (ctx) => this.availability(s, ctx).unknown ?? false,
      },
      declared: { args: declArgs },
      when: (ctx) => this.availability(s, ctx).ok,
      run: (ctx, a) => {
        if (threadScoped || a.pane) {
          const thread = threadScoped ? (ctx?.activeThreadId ?? "") : "";
          return Promise.resolve(this.placeTab(p, s, thread, ctx, a));
        }
        let name = `panel.plugin.${p.name}.${s.id}`;
        const qs = new URLSearchParams();
        if (scope === "project" && ctx?.activeProjectId) qs.set("project", ctx.activeProjectId);
        else if (scope === "worktree" && ctx?.activeWorktreePath) qs.set("worktree", ctx.activeWorktreePath);
        if ([...qs.keys()].length > 0) name += `?${qs.toString()}`;
        return this.deps.showView(name).cliResult(ctx);
      },
    };
  }
}

const ARG_TYPES: Record<string, ArgType> = { "": ArgType.STRING, string: ArgType.STRING, bool: ArgType.BOOL, int: ArgType.INT, enum: ArgType.ENUM, path: ArgType.PATH };

/** Context.FromUser: the app's or a CLI's call from a view, or not from a thread. */
function fromUser(ctx: UiContext | undefined): boolean {
  const c = ctx as Partial<CallContext> | undefined;
  if (c?.unnamed) return false;
  const origin = ctx?.origin ?? CallOrigin.UNSPECIFIED;
  if (origin !== CallOrigin.UNSPECIFIED && origin !== CallOrigin.CLI) return false;
  return Boolean(ctx?.activeView) || !c?.callerThreadId;
}

function stateWord(s: PluginState): string {
  return PluginState[s].toLowerCase();
}


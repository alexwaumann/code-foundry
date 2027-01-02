/**
 * Plugins: their lifecycle, surfaces, registry, secrets and owned terminals and threads.
 *
 * This area's commands and RPCs, laid over what mock/world.ts and mock/server.ts serve
 * (mock/areas/index.ts). The commands are the daemon's plugin.* verbs
 * (internal/command/commands_plugin*.go) on top of the store (mock/pluginStore.ts), plus
 * what the enabled plugins register (their own commands and Show commands). The RPCs are
 * PluginService as internal/api/plugin*.go serves it; a plugin's view is PageService.Open's, in
 * mock/server.ts, where streams are counted.
 */
import { create } from "@bufbuild/protobuf";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import { CallOrigin, type UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import {
  PluginService,
  SurfacePhase,
  SurfacePhaseSchema,
  SurfaceActRequestSchema,
  SurfaceRefSchema,
} from "../../src/gen/codefoundry/v1/plugin_pb";
import type { PageRef, PageWatch, PluginPageRef } from "../../src/gen/codefoundry/v1/data_pb";
import type { PageService } from "../../src/gen/codefoundry/v1/page_pb";
import type { PluginCatalog, PluginLog, Plugins } from "../../src/pagelib/operations";
import { verb, type CommandEntry } from "../command";
import { CommandError } from "../errors";
import { folderInfo, HOME } from "../filesystem";
import type { InvokeOut } from "../gitops";
import { answerIn, byUser, callerUnnamed, confirmDigest } from "../invoke";
import { pageResource } from "../pageResources";
import { pickerShow } from "../pickerShow";
import { dialogShow } from "../questions";
import { prefetchForTab } from "./data";
import { prefetchForPage } from "../pageInvoke";
import { pageOperations } from "../../src/api/pageOperations";
import { publicValue } from "../publicValue";
import { checkAct } from "../artifactActions";
import { watchPage } from "../pageWatches";
import { forgetPluginViews } from "../viewChoices";
import {
  enabledMessage,
  formatBrowse,
  formatPluginLog,
  formatPlugins,
  formatSurface,
  formatUpdates,
  installedMessage,
  localMinute,
  pluginMore,
  pluginStateWord,
  surfaceStateWords,
  tabulate,
  threadsWords,
  uninstallConfirm,
  type SurfaceInit,
} from "../pluginFormat";
import { devPluginAsk, enablePluginAsk, folderPath, installPluginAsk, installRefused, runsFolder, updatePluginAsk, updatesOn } from "../pluginAsks";
import type { MockPage } from "../plugins";
import type { ConsentParts } from "../pluginManifests";
import { isBuiltInPackage, SHOT, takeoverOf } from "../pluginStore";
import { ConfirmNeeded, type World } from "../world";
import type { AreaCommands, AreaService } from "./area";

/** A command's result with its JSON. */
const out = (message: string, json: unknown): Promise<InvokeOut> => Promise.resolve({ message, resultJson: JSON.stringify(json) });

/** secretsAccess (commands_plugin.go): a plugin's secrets are the user's alone. */
function secretsAccess(ctx: UiContext | undefined): void {
  if (!byUser(ctx)) throw new ConnectError("only the user can see or delete a plugin's secrets", Code.PermissionDenied);
}

const yes = (a: Record<string, string>, k: string) => a[k] === "true";
const int = (a: Record<string, string>, k: string) => Number(a[k] ?? 0) || 0;

/** The caller's context as the daemon hands it to a backend (UiContextToProto). */
function uiContext(ctx: UiContext | undefined): UiContext | undefined {
  if (!ctx) return undefined;
  const { activeTerminalId, activeThreadId, activeProjectId, activeWorktreePath, activeView, activeWorkspaceId, origin } = ctx;
  return { activeTerminalId, activeThreadId, activeProjectId, activeWorktreePath, activeView, activeWorkspaceId, origin } as UiContext;
}

/** connect.Error.Error() as Go prints an in-process backend's error: "code: message". */
function goError(err: unknown): string {
  if (err instanceof ConnectError) {
    const word = Code[err.code].replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase();
    return `${word}: ${err.rawMessage}`;
  }
  return err instanceof Error ? err.message : String(err);
}

// -------------------------------------------------------------------------------------
// time.ParseDuration, for --settle

const UNITS: Record<string, number> = { ns: 1e-6, us: 1e-3, "µs": 1e-3, "μs": 1e-3, ms: 1, s: 1000, m: 60_000, h: 3_600_000 };

/** time.ParseDuration in milliseconds; undefined when it is not one. */
function parseDuration(s: string): number | undefined {
  let rest = s;
  let sign = 1;
  if (rest.startsWith("-") || rest.startsWith("+")) {
    if (rest.startsWith("-")) sign = -1;
    rest = rest.slice(1);
  }
  if (rest === "0") return 0;
  if (rest === "") return undefined;
  let total = 0;
  while (rest !== "") {
    const m = /^(\d+\.?\d*|\.\d+)(ns|us|µs|μs|ms|s|m|h)/.exec(rest);
    if (!m) return undefined;
    total += Number(m[1]) * (UNITS[m[2] ?? ""] ?? 0);
    rest = rest.slice(m[0].length);
  }
  return sign * total;
}

const MAX_SETTLE_MS = 30_000;

/** settleOf: --settle, clamped to 30s. */
function settleOf(a: Record<string, string>): number {
  const s = a.settle ?? "";
  if (s === "") return 0;
  const d = parseDuration(s);
  if (d === undefined || d < 0) throw new CommandError("invalid", `${JSON.stringify(s)} is not a duration (2s, 500ms)`);
  return Math.min(d, MAX_SETTLE_MS);
}

/** shotSizeOK: --width and --height within the shot's bounds. */
function shotSizeOK(a: Record<string, string>): void {
  for (const [name, lo, hi] of [
    ["width", SHOT.minWidth, SHOT.maxWidth],
    ["height", SHOT.minHeight, SHOT.maxHeight],
  ] as const) {
    const v = int(a, name);
    if (v < lo || v > hi) throw new CommandError("invalid", `--${name} ${String(v)} is out of bounds (${String(lo)} to ${String(hi)})`);
  }
}

// -------------------------------------------------------------------------------------
// plugin.new (internal/pluginscaffold)

const SCAFFOLD_FILES = [
  ".github/workflows/ci.yml",
  ".github/workflows/release.yml",
  ".gitignore",
  "Makefile",
  "README.md",
  "main.go",
  "main_test.go",
  "plugin.json",
  "scripts/registry-entry.go",
  "scripts/release.sh",
];
const MANIFEST_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const DIR_PREFIX = "code-foundry-plugin-";

function ownerOK(owner: string): boolean {
  if (owner.length > 39 || owner.startsWith("-") || owner.endsWith("-") || owner.includes("--")) return false;
  return /^[A-Za-z0-9-]+$/.test(owner);
}

/** quoteArg: a shell word as the next steps print it. */
function quoteArg(s: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`;
}

/** The templates plugin.new --from takes; any other name is a bundled plugin to copy. */
const PLUGIN_TEMPLATES = ["minimal", "checklist", "pulse"];

/** The command that runs a new plugin's folder. */
const PLUGIN_NEXT = `code-foundry plugin install "$PWD" --watch --follow=false`;

function pluginNew(world: World, name: string, parent: string, owner: string, from: string): InvokeOut {
  const frontend = from === "checklist" || from === "pulse";
  const bad = (msg: string) => new ConnectError(`invalid argument: ${msg}`, Code.InvalidArgument);
  if (!MANIFEST_NAME.test(name)) throw bad(`plugin name ${JSON.stringify(name)}: name: ${JSON.stringify(name)} must match ${MANIFEST_NAME.source}`);
  if (!parent.startsWith("/")) throw bad(`${JSON.stringify(parent)} is not an absolute path`);
  if (owner && !ownerOK(owner)) throw bad(`owner ${JSON.stringify(owner)} is not a GitHub user or organization name`);
  const dir = `${parent.replace(/\/+$/, "") || ""}/${DIR_PREFIX}${name}`;
  if (dir !== HOME && !dir.startsWith(`${HOME}/`)) throw bad(`${dir} is outside your home directory`);
  if (world.plugins.scaffolded.has(dir) || folderInfo(dir)) throw bad(`${dir} exists and is not empty`);
  if (frontend && owner) throw bad("--owner is for Go modules");
  world.plugins.scaffolded.add(dir);
  if (frontend) {
    const files = ["plugin.json", "tsconfig.json", "ui/activity.svg", "ui/app.js", "ui/index.html", "ui/overview.js", "ui/style.css", "ui/thread.html", "ui/thread.js", "package.json", "sdk.d.ts"];
    return { message: `created ${dir} (${String(files.length)} files)\ncd ${quoteArg(dir)} && ${PLUGIN_NEXT}`, resultJson: JSON.stringify({ dir, files, finish: [] }) };
  }
  const module = owner ? `github.com/${owner}/${DIR_PREFIX}${name}` : `${DIR_PREFIX}${name}`;
  const lines = [`created ${dir} (module ${module}, ${String(SCAFFOLD_FILES.length)} files)`, `next: cd ${quoteArg(dir)} && ${PLUGIN_NEXT}`];
  if (!owner) lines.push(`before publishing: go mod edit -module github.com/<owner>/${DIR_PREFIX}${name}`);
  return { message: lines.join("\n"), resultJson: JSON.stringify({ dir, module, files: SCAFFOLD_FILES, finish: [] }) };
}

// -------------------------------------------------------------------------------------
// plugin.check's and plugin.act's JSON (commands_plugin_surface_json.go PluginSurface)

type StateInit = NonNullable<SurfaceInit["state"]>;

/** SurfaceStateOf: the part of the JSON that the surface's state says. */
function surfaceStateOf(st: StateInit | undefined): Record<string, unknown> {
  return {
    instance: st?.instance ?? "", phase: publicValue(SurfacePhaseSchema, st?.phase ?? SurfacePhase.UNSPECIFIED), ...(st?.message ? { notice: st.message } : {}),
    pageErrors: (st?.pageErrors ?? []).map((e) => ({ message: e.message ?? "", failed: e.failed ?? false, count: e.count ?? 0 })),
    version: 0,
  };
}

/** SurfaceOf: res as plugin.check prints it; page says whether the view's page goes in. */
function surfaceOf(res: SurfaceInit, page: boolean): Record<string, unknown> {
  const out = surfaceStateOf(res.state);
  if (res.view) {
    out.version = Number(res.view.version ?? 0);
    if (page && res.view.pageJson && validJson(res.view.pageJson)) out.page = JSON.parse(res.view.pageJson) as unknown;
  }
  return out;
}

function validJson(s: string): boolean {
  try {
    JSON.parse(s);
    return true;
  } catch {
    return false;
  }
}

// -------------------------------------------------------------------------------------
// plugin.act

/** actAsked: the digest of what the act would do, which a yes is bound to. */
const actAsked = (...parts: unknown[]) => confirmDigest(JSON.stringify(parts));

/** agreedTo: whether the call brings the user's yes to asked; an unnamed caller's counts only with what it was a yes to. */
function agreedTo(ctx: UiContext | undefined, a: Record<string, string>, asked: string): boolean {
  if (!callerUnnamed(ctx)) return true;
  if (!answerIn(ctx) || !a.asked) return false;
  if (a.asked !== asked) throw new CommandError("unavailable", "plugin.act: this is not what the user agreed to; nothing ran", true);
  return true;
}

/** surfaceRef: the surface that the args name, for the caller's context or for the one target given. */
function surfaceRef(ctx: UiContext | undefined, a: Record<string, string>) {
  const ref = { plugin: a.plugin ?? "", surface: a.view ?? "" };
  const given = ["file", "worktree", "item", "repo", "number"].filter((k) => a[k] !== undefined && (k !== "number" || a.repo === undefined));
  for (const k of given) if (!a[k]) throw new CommandError("invalid", "expected a non-empty target");
  const [kind] = given;
  if (!kind) return create(SurfaceRefSchema, { ...ref, context: uiContext(ctx) });
  if (given.length > 1) throw new CommandError("invalid", "choose one of --file, --worktree, --item, or --repo and --number");
  for (const name of ["project", "workspace"]) if (a[name] !== undefined) throw new CommandError("invalid", `cannot combine a ${name} with an item, file, worktree or pull request`);
  if ((kind === "repo" || kind === "number") && (!a.repo || int(a, "number") < 1)) throw new CommandError("invalid", "supply --repo owner/name and a positive --number");
  const target = kind === "repo" ? `pr:${a.repo ?? ""}#${a.number ?? ""}` : `${kind}:${a[kind] ?? ""}`;
  const context = { origin: ctx?.origin ?? CallOrigin.UNSPECIFIED, ...(a.thread !== undefined && { activeThreadId: ctx?.activeThreadId ?? "" }) };
  return create(SurfaceRefSchema, { ...ref, target, context });
}

/** RunPluginPage: what the page is given and may call, the result of one of those calls, or its backend's reply. */
async function pluginPage(world: World, ctx: UiContext | undefined, a: Record<string, string>): Promise<InvokeOut> {
  if (ctx?.origin !== CallOrigin.CLI) throw new CommandError("unavailable", "headless page operations require the CLI", true);
  if ([yes(a, "model") || undefined, a.read, a.invoke, a.request].filter((v) => v !== undefined).length !== 1) {
    throw new CommandError("invalid", "choose one operation (--model or --read on plugin check, --invoke or --request on plugin act)");
  }
  if (a.select !== undefined && a.read === undefined) throw new CommandError("invalid", "requires --read");
  const ref = surfaceRef(ctx, a);
  const { view, state } = await world.plugins.getSurface({ ref, waitMs: 0, settleMs: settleOf(a) });
  if (!view || state?.phase !== SurfacePhase.LIVE) throw new CommandError("unavailable", state?.message || "the plugin has no live page", true);
  const { instance = "", version = 0n, preferencesId: binding = "", frontend, pageAssets, pageJson = "{}" } = view;
  const asked = int(a, "version");
  if (asked && BigInt(asked) !== version) throw new CommandError("unavailable", `page version ${String(asked)} is stale (current version ${String(version)})`, true);
  const said = { ...surfaceStateOf(state), instance, version: Number(version) };
  const done = (json: Record<string, unknown>) => {
    const message = JSON.stringify(json);
    return { message, resultJson: message };
  };
  if (a.request !== undefined) {
    const data = await world.plugins.requestPageBackend({ instance, version, binding, name: a.request, inputJson: a.args ?? "{}", ...(ref.context ? { context: ref.context } : {}) });
    return done({ ...said, request: a.request, data: JSON.parse(data) as unknown });
  }
  if (a.read !== undefined || a.invoke !== undefined) {
    const name = a.read ?? a.invoke ?? "", argsJson = a.args ?? "{}", signal = new AbortController().signal;
    const caller = world.plugins.pageCaller({ instance, version, binding }, name, a.read !== undefined);
    if (a.read !== undefined) {
      const data = await pageResource(world, caller, { resource: name, argsJson, prefetch: false, select: a.select?.split(",") ?? [] }, signal);
      return done({ ...said, read: name, data: JSON.parse(data) as unknown });
    }
    const { asked, message, dataJson } = await checkAct(world, caller, name, argsJson, signal);
    return done({ ...said, invoke: name, ...(asked && { asked }), ...(message && { message }), ...(dataJson && { data: JSON.parse(dataJson) as unknown }) });
  }
  const page = JSON.parse(pageJson) as MockPage;
  // inspectPage: a page's reads and commands with the names of their args.
  const operations = (names: string[] | undefined) => (names ?? []).map((name) => ({ name, args: Object.keys(pageOperations.get(name)?.args ?? {}) }));
  const model = frontend
    ? { kind: "frontend", entry: frontend.entry, model: JSON.parse(frontend.contextJson ?? "{}") as unknown, actions: [], requests: [] }
    : {
      kind: "packaged", ...(page.key ? { key: page.key } : {}), ...(pageAssets?.entry ? { entry: pageAssets.entry } : {}), ...(page.title ? { title: page.title } : {}),
      ...(page.summary ? { summary: page.summary } : {}), model: page.model ?? null,
      actions: page.actions ?? [], requests: page.requests ?? [],
    };
  const may = frontend ?? pageAssets;
  return done({ ...said, model: { ...model, reads: operations(may?.reads), commands: operations(may?.commands) } });
}

/** plugin.act --instance (actOnInstance): the window's click in a page it shows, at once, with the panel's context. */
async function actOnInstance(world: World, ctx: UiContext | undefined, a: Record<string, string>): Promise<InvokeOut> {
  const key = a.action ?? "";
  if (key === "") throw new CommandError("invalid", "name the action");
  const acted = await world.plugins.act(create(SurfaceActRequestSchema, { instance: a.instance ?? "", version: BigInt(Math.max(int(a, "version"), 0)), action: key, ...(ctx && { context: ctx }) }));
  return {
    message: `acted on ${key} (view version ${acted.toString()})`,
    resultJson: JSON.stringify({ instance: a.instance ?? "", phase: "live", pageErrors: [], version: Number(acted), acted: key }),
  };
}

async function pluginAct(world: World, ctx: UiContext | undefined, a: Record<string, string>): Promise<InvokeOut> {
  const name = a.plugin ?? "";
  const surface = a.view ?? "";
  const key = a.action ?? "";
  if (key === "") throw new CommandError("invalid", "name the action");
  const settle = settleOf(a);
  const ref = surfaceRef(ctx, a);
  const got = await world.plugins.getSurface({ ref, waitMs: 0, settleMs: 0 });
  const view = got.view;
  if (!view) throw new Error(`${name} ${surface} sent no view yet (${surfaceStateWords(got.state)})`);
  const viewVersion = view.version ?? 0n;
  const version = BigInt(Math.max(int(a, "version"), 0)) || viewVersion;
  const press = (v: bigint) => actAsked(name, surface, Number(v), key);
  if (!agreedTo(ctx, a, press(version))) {
    throw new ConfirmNeeded("plugin.act", "Act on Plugin Surface", `Press ${JSON.stringify(key)} on the ${JSON.stringify(surface)} surface of plugin ${JSON.stringify(name)}?`, "Allow", {}, "", {
      version: viewVersion.toString(),
      asked: press(viewVersion),
    });
  }
  const acted = await world.plugins.act(create(SurfaceActRequestSchema, { ref, instance: view.instance ?? "", version, action: key, ...(ref.context && { context: ref.context }) }));
  // The view acted on, until the one after it is read.
  const res = { ...surfaceOf(got, false), version: Number(acted), acted: key };
  const msg = `acted on ${key} (view version ${acted.toString()})`;
  if (yes(a, "quiet")) return { message: msg, resultJson: JSON.stringify(res) };
  let after: SurfaceInit;
  try {
    after = await world.plugins.getSurface({ ref: create(SurfaceRefSchema, { instance: view.instance ?? "" }), waitMs: 0, settleMs: settle });
  } catch (err) {
    return { message: `${msg}\n(the view after it: ${goError(err)})`, resultJson: JSON.stringify(res) };
  }
  return { message: `${msg}\n${formatSurface(after)}`, resultJson: JSON.stringify({ ...surfaceOf(after, true), acted: key }) };
}

// -------------------------------------------------------------------------------------
// The commands

export const commands: AreaCommands = (world) => {
  const plugins = world.plugins;
  // A change to plugin name: msg, and the plugin as plugin.list has it now.
  const pluginOf = async (name: string) => ((await world.operationResult("plugin.list", { plugin: name })) as Plugins).items[0];
  const pluginResult = async (msg: string, name: string) => out(msg, await pluginOf(name));
  // The name the user sees for plugin name: its display name, else name.
  const shownName = (name: string) => plugins.uninstallFacts(name)?.displayName || name;
  // plugin.install of a folder that it enables, and builds with --watch.
  const linkFolder = async (a: Record<string, string>): Promise<InvokeOut> => {
    const path = folderPath(a.ref ?? "");
    let res: ReturnType<typeof plugins.dev>;
    try {
      res = plugins.dev(path, {
        consent: true,
        dryRun: false,
        force: yes(a, "force"),
        shown: a["consent-digest"] ?? "",
        ...(a.watch !== undefined ? { watch: yes(a, "watch") } : {}),
        ...(a.build ? { build: a.build } : {}),
      });
    } catch (err) {
      // The yes also enables it, so the question is the consent, which says what is deleted.
      throw takeoverConfirm("plugin.install", err, () => plugins.dev(path, { consent: false, dryRun: true, force: true }).consentText ?? "");
    }
    const p = res.plugin;
    let msg = `linked ${path} as dev plugin ${p.name ?? ""}; ${enabledMessage(p)}`;
    if (p.devWatch) {
      const build = p.devBuild?.command ?? "";
      msg += `\nwatching ${p.devPath ?? ""}${build ? `: build command \`${build}\`` : ": every change reloads the pages"} (plugin logs ${p.name ?? ""})`;
    }
    if (res.removedThreadIds?.length) msg += `\nremoved the replaced plugin's threads: ${res.removedThreadIds.join(", ")}`;
    return out(msg, { plugin: await pluginOf(p.name ?? ""), changed: true, warnings: [], removedThreadIds: res.removedThreadIds ?? [] });
  };
  const entries: CommandEntry[] = [
    dialogShow(world),
    pickerShow(world),
    verb("plugin.list", {
      run: async (ctx, a) => {
        const name = (a.plugin ?? "").trim();
        const list = await world.operationResult("plugin.list", name ? { plugin: name } : {}) as Plugins;
        // The table's availability is that of the caller's context, which the read has not.
        const rows = plugins.list(uiContext(ctx)).filter((p) => !name || p.name === name);
        let msg = formatPlugins(rows, plugins.dirs().pluginsDir);
        const [one] = list.items;
        if (name && one && list.items.length === 1) msg += pluginMore(one);
        return out(msg, list);
      },
    }),
    verb("plugin.enable", {
      asks: (_ctx, a) => enablePluginAsk(world, a),
      // What the user is asked is the consent, which only turning on needs.
      confirmIf: (_ctx, a) => a.enabled !== "false" && (plugins.pluginMsg(a.plugin ?? "")?.needsConsent ?? false),
      confirm: (_ctx, a) => (a.enabled !== "false" ? plugins.pluginMsg(a.plugin ?? "")?.consentText ?? "" : ""),
      consentParts: (_ctx, a, message) => {
        const p = plugins.pluginMsg(a.plugin ?? "");
        return p?.consentText === message ? (p.consent as ConsentParts | undefined) : undefined;
      },
      run: (_ctx, a) => {
        const name = a.plugin ?? "";
        if (a.enabled === "false") {
          plugins.disable(name);
          turnedOff(world, name);
          return pluginResult(`disabled ${name}`, name);
        }
        const res = plugins.enable(name, true, a["consent-digest"] ?? "");
        return pluginResult(enabledMessage(res.plugin), name);
      },
    }),
    verb("plugin.restart", {
      run: (_ctx, a) => {
        const p = plugins.restart(a.plugin ?? "");
        return pluginResult(`restarted ${a.plugin ?? ""} (${pluginStateWord(p.state)})`, a.plugin ?? "");
      },
    }),
    verb("plugin.logs", {
      run: async (_ctx, a) => {
        const limit = a.limit === undefined ? 200 : int(a, "limit");
        if (limit < 1) throw new CommandError("invalid", `limit is 1 to 1000, not ${String(limit)}`);
        if (yes(a, "follow") && (a.before || a.after)) throw new CommandError("invalid", "--follow prints the newest lines and goes on: give it without --before or --after");
        const log = await world.operationResult("plugin.logs", {
          plugin: a.plugin ?? "", limit, ...(a.before ? { before: a.before } : {}), ...(a.after ? { after: a.after } : {}),
        }) as PluginLog;
        // --follow: the CLI streams the tail itself (PluginService.FollowLogs).
        return out(yes(a, "follow") ? "" : formatPluginLog(log), log);
      },
    }),
    verb("plugin.secrets.list", {
      run: (ctx, a) => {
        secretsAccess(ctx);
        const secrets = plugins.listSecrets(a.plugin ?? "");
        const json = { items: secrets.map((s) => ({ key: s.key, updatedAt: timestampDate(s.updatedAt).toISOString() })) };
        if (secrets.length === 0) return out(`plugin ${a.plugin ?? ""} has no secrets`, json);
        const table = tabulate(["KEY\tSET", ...secrets.map((s) => `${s.key}\t${localMinute(timestampDate(s.updatedAt))}`)]);
        return out(table, json);
      },
    }),
    verb("plugin.secrets.delete", {
      confirmIf: byUser,
      confirm: (_ctx, a) => [`Delete the secret “${a.key ?? ""}”?`, `${shownName(a.plugin ?? "")} uses it. To use it again you have to enter it again.`],
      run: (ctx, a) => {
        secretsAccess(ctx);
        const shown = shownName(a.plugin ?? "");
        plugins.deleteSecret(a.plugin ?? "", a.key ?? "");
        return `deleted secret ${a.key ?? ""} of plugin ${shown}`;
      },
    }),
    verb("plugin.new", {
      run: (_ctx, a) => {
        const from = a.from ?? "";
        if (from && !PLUGIN_TEMPLATES.includes(from)) {
          if (a.owner !== undefined) throw new CommandError("invalid", "a copy keeps the module of the plugin it copies: --owner goes with a template");
          // This catalog only contains locally installed and registry plugins.
          throw new CommandError("notfound", `no installed bundled plugin ${JSON.stringify(from)}`);
        }
        return Promise.resolve(pluginNew(world, a.name ?? "", a.dir || HOME, a.owner ?? "", from));
      },
    }),
    verb("plugin.open", { run: (ctx, a) => Promise.resolve(plugins.openPluginTab(ctx, a)) }),
    verb("plugin.check", {
      run: async (ctx, a) => {
        const settle = settleOf(a);
        shotSizeOK(a);
        if (yes(a, "model") || [a.read, a.args, a.version, a.select].some((v) => v !== undefined)) {
          return pluginPage(world, ctx, a);
        }
        const res = await plugins.getSurface({ ref: surfaceRef(ctx, a), waitMs: 0, settleMs: settle });
        return { message: yes(a, "watch") ? "" : formatSurface(res), resultJson: JSON.stringify(surfaceOf(res, true)) };
      },
    }),
    verb("plugin.act", {
      confirmIf: () => false,
      run: (ctx, a) => {
        if (a.instance !== undefined) return actOnInstance(world, ctx, a);
        if (a.request !== undefined || a.invoke !== undefined || a.args !== undefined) return pluginPage(world, ctx, a);
        return pluginAct(world, ctx, a);
      },
    }),
    verb("plugin.search", {
      run: async (_ctx, a) => {
        const found = await world.operationResult("plugin.search", { ...(a.query ? { query: a.query } : {}), ...(yes(a, "fresh") ? { fresh: true } : {}) }) as PluginCatalog;
        const { entries = [], registries, platform } = plugins.registry.browse(false);
        const names = new Set(found.entries.map((e) => e.name));
        return out(formatBrowse({ registries, platform, entries: entries.filter((e) => names.has(e.name ?? "")) }), found);
      },
    }),
    verb("plugin.install", {
      asks: (_ctx, a) => {
        if (installRefused(a)) return null; // the call says what is wrong
        return runsFolder(a) ? devPluginAsk(world, a) : installPluginAsk(world, a);
      },
      confirmIf: (_ctx, a) => {
        if (!runsFolder(a)) return yes(a, "enable");
        try {
          return plugins.dev(folderPath(a.ref ?? ""), { consent: false, dryRun: true, force: yes(a, "force") }).needsConsent ?? false;
        } catch {
          return false;
        }
      },
      confirm: (_ctx, a) => {
        if (!runsFolder(a)) return installConsent(world, a.ref ?? "", yes(a, "force"));
        try {
          return plugins.dev(folderPath(a.ref ?? ""), { consent: false, dryRun: true, force: yes(a, "force") }).consentText ?? "";
        } catch {
          return "";
        }
      },
      consentParts: (_ctx, a, message) => {
        if (!runsFolder(a)) return undefined; // a registry's plugin is asked in the generic dialog
        try {
          const dry = plugins.dev(folderPath(a.ref ?? ""), { consent: false, dryRun: true, force: yes(a, "force") });
          return dry.consentText === message ? dry.consent : undefined;
        } catch {
          return undefined;
        }
      },
      run: async (_ctx, a) => {
        const refused = installRefused(a);
        if (refused) throw new CommandError("invalid", refused);
        if (runsFolder(a)) return linkFolder(a);
        const enable = yes(a, "enable");
        const res = await plugins.install({ ref: a.ref ?? "", force: yes(a, "force"), enable, consent: enable }).catch((err: unknown) => {
          throw takeoverConfirm("plugin.install", err);
        });
        return out(installedMessage(res, enable), {
          plugin: await pluginOf(res.plugin.name ?? ""),
          ...(res.previousVersion ? { previousVersion: res.previousVersion } : {}), changed: res.changed,
          warnings: res.warnings, removedThreadIds: res.removedThreadIds,
        });
      },
    }),
    verb("plugin.update", {
      asks: (_ctx, a) => updatePluginAsk(world, a),
      run: async (_ctx, a) => {
        const check = yes(a, "check");
        // Held to the versions its question named (Manager.UpdateAsked): another refuses the whole call.
        if (!check && a["asked-offers"]) {
          const held = JSON.parse(a["asked-offers"]) as Record<string, string>;
          for (const [name, version] of Object.entries(updatesOn(world, a.plugin ?? ""))) {
            if (held[name] !== version) throw new ConnectError(`failed precondition: plugin ${name} has ${version} on offer now, which the user was not asked about; nothing was updated`, Code.FailedPrecondition);
          }
        }
        const updates = await plugins.update(a.plugin ?? "", check);
        const { items: list } = await world.operationResult("plugin.list") as Plugins;
        const waiting = list
          .filter((p) => p.state === "incompatible" && !p.dev && (!a.plugin || p.name === a.plugin) && !updates.some((u) => u.name === p.name))
          .map((p) => `${p.error ?? ""}${p.needsUpdate === "plugin" ? "; no version for this one is available yet" : ""}`);
        return out(formatUpdates(updates, waiting, check), { items: updates.map((u) => ({
          name: u.name, currentVersion: u.currentVersion, version: u.version, registry: u.registry, updated: u.updated ?? false,
          ...(u.error ? { error: u.error } : {}), ...(u.installedFrom ? { installedFrom: u.installedFrom } : {}),
          ...(u.hostVersion ? { needsHost: { version: u.version, ...(u.needsHost ? { minHostVersion: u.needsHost } : {}), hostVersion: u.hostVersion } } : {}),
        })) });
      },
    }),
    verb("plugin.uninstall", {
      // A built-in is refused at once rather than after its question (the daemon's ConfirmIf).
      confirmIf: (_ctx, a) => !isBuiltInPackage(a.plugin ?? ""),
      confirm: (_ctx, a) => uninstallConfirm(plugins.uninstallFacts(a.plugin ?? ""), a.plugin ?? "", yes(a, "purge"), plugins.threadCount(a.plugin ?? "")),
      run: (_ctx, a) => {
        const name = a.plugin ?? "";
        const res = plugins.uninstall(name, yes(a, "purge"));
        turnedOff(world, name);
        let msg = `uninstalled ${name}`;
        if (res.removed) msg += ` (removed ${res.removed})`;
        if (res.removedThreadIds.length > 0) msg += `\nremoved ${threadsWords(res.removedThreadIds.length)}: ${res.removedThreadIds.join(", ")}`;
        if (res.purged.length > 0) msg += `\ndeleted ${res.purged.join(", ")}`;
        return out(msg, { name, ...(res.removed ? { removed: res.removed } : {}), removedThreadIds: res.removedThreadIds, purged: res.purged });
      },
    }),
  ];
  // What the enabled plugins register: their own commands and a Show command per surface.
  return [...entries, ...plugins.commands()];
};

/** turnedOff: Manager.turnedOff, after the user turned name off or removed it: its views go back to the built-in, and its log says which. */
function turnedOff(world: World, name: string): void {
  const views = forgetPluginViews(world.settings, name);
  if (views.length > 0 && world.plugins.has(name)) world.plugins.log(name, `back on the built-in: ${views.join(", ")}`);
}

/** takeoverConfirm: the second stage of a command refused for another source's name, or err when it is no such refusal. */
function takeoverConfirm(command: string, err: unknown, consent?: () => string): unknown {
  const t = takeoverOf(err);
  if (!t) return err;
  if (consent) {
    const message = consent();
    return new ConfirmNeeded(command, "Replace Plugin", message, "Replace plugin", { force: "true" }, "", { "consent-digest": confirmDigest(message) });
  }
  const detail = `The one you have came from ${t.from}. The new one is from ${t.to}.\n\nThis deletes what the one you have keeps: ${t.inherits}. This cannot be undone.`;
  return new ConfirmNeeded(command, "Replace Plugin", `Replace ${t.name}?`, "Replace plugin", { force: "true" }, "", {}, undefined, detail);
}

/** installConsent: what plugin install --enable asks, what is added, and under it where it comes from and that it may read files and run programs. */
function installConsent(world: World, ref: string, force: boolean): [string, string] {
  let what = ref;
  let from = "";
  let runs = "It can read your files and run programs as you.";
  if (ref.startsWith("/") || ref.startsWith("~")) what = `the plugin in ${ref}`;
  else if (ref.includes("/")) from = "From its GitHub releases.";
  else {
    const [name = "", version = ""] = ref.split("@");
    try {
      const e = (world.plugins.registry.browse(false).entries ?? []).find((x) => x.name === name);
      if (e) {
        what = e.displayName ?? "";
        from = `Version ${(version || (e.version ?? "")).replace(/^v/, "")} from ${e.registry ?? ""}.`;
        if (e.bundled) runs = "It adds pages that can read your files and use Code Foundry for you.";
      }
    } catch {
      // as the daemon: no entry, the reference as given
    }
  }
  const takes = force ? " If it takes the name of a plugin from another source, that plugin's secrets, data and threads are deleted." : "";
  return [`Install ${what}?`, `${from ? `${from}\n\n` : ""}${runs}${takes}`];
}

/** DataService.Watch of a plugin's mounted page. The window's watches have the file that the user showed in the tab that they name. */
export function watchPluginPage(world: World, page: PluginPageRef, session: string, start: PageWatch[], signal: AbortSignal) {
  world.plugins.pageCaller(page);
  return watchPage(world, session, start, resource => world.plugins.pageCaller(page, resource, true, false, true), page.instance + "\0" + page.binding, signal);
}

/** The plugin's page that ref names: Report and Backend have no other. */
function mountedPage(ref: PageRef | undefined): PluginPageRef {
  const page = ref?.page;
  if (page?.case !== "plugin") throw new ConnectError("only a plugin's page has this", Code.InvalidArgument);
  return page.value;
}

// PageService's calls that only a plugin's page makes (internal/api/page_bridge.go); Store is mock/areas/files.ts's.
export const pageService: AreaService<typeof PageService> = (world) => ({
  report: (req) => {
    const { instance, binding, version } = mountedPage(req.page);
    world.plugins.reportPageErrors({ instance, preferencesId: binding, version, errors: req.errors });
    return {};
  },
  backend: async (req) => {
    const { instance, binding, version } = mountedPage(req.page);
    return { dataJson: await world.plugins.requestPageBackend({ instance, version, binding, name: req.name, inputJson: req.inputJson, ...(req.context ? { context: req.context } : {}) }) };
  },
});

// -------------------------------------------------------------------------------------
// PluginService (internal/api/plugin*.go); a plugin's view is mock/server.ts's (PageService.Open)

export const pluginService: AreaService<typeof PluginService> = (world) => {
  const plugins = world.plugins;
  return {
    followLogs: (req, ctx) => plugins.followLogs(req.name, req.lines, ctx.signal),
    shotSurface: (req, ctx) => plugins.shot(world.shots, { ...(req.ref ? { ref: req.ref } : {}), instance: req.instance, minVersion: req.minVersion, width: req.width, height: req.height }, ctx.signal),
    prefetchResource: async (req, ctx) => {
      await (req.page ? prefetchForPage(world, req, ctx.signal) : prefetchForTab(world, req, ctx.signal));
      return {};
    },
  };
};

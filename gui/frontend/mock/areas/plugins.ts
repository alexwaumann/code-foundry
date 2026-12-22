/**
 * Plugins: their lifecycle, surfaces, registry, secrets and owned terminals and threads.
 *
 * This area's commands and RPCs, laid over what mock/world.ts and mock/server.ts serve
 * (mock/areas/index.ts). The commands are the daemon's plugin.* verbs
 * (internal/command/commands_plugin*.go) on top of the store (mock/pluginStore.ts), plus
 * what the enabled plugins register (their own commands and Show commands). The RPCs are
 * PluginService as internal/api/plugin*.go serves it; WatchSurface stays in mock/server.ts,
 * where streams are counted.
 */
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import { CallOrigin, type UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import {
  GetSurfaceResponseSchema,
  PluginService,
  SurfacePhase,
  SurfacePhaseSchema,
  SurfaceActRequestSchema,
  SurfaceRefSchema,
} from "../../src/gen/codefoundry/v1/plugin_pb";
import type { PluginLog, Plugins, TerminalListResult } from "../../src/pagelib/operations";
import { verb, type CommandEntry } from "../command";
import { CommandError } from "../errors";
import { folderInfo, HOME } from "../filesystem";
import type { InvokeOut } from "../gitops";
import { answerIn, callerUnnamed, confirmDigest, normalizePullRequestRef } from "../invoke";
import { pageResource } from "../pageResources";
import { pageOperations } from "../../src/api/pageOperations";
import { publicValue } from "../publicValue";
import { pluginPageActions } from "../artifactActions";
import { changePageWatches, settlePageWatches, watchPage } from "../pageWatches";
import {
  enabledMessage,
  formatBrowse,
  formatOwnedThreads,
  formatPluginEnvs,
  formatPluginLog,
  formatPluginMenu,
  formatPlugins,
  formatPluginTerminals,
  formatSurface,
  formatUpdates,
  formatWakeSources,
  installedMessage,
  localMinute,
  pluginStateWord,
  surfaceStateWords,
  tabulate,
  threadsWords,
  uninstallConfirm,
  wakeSourceJson,
} from "../pluginFormat";
import type { PluginMenuGroupJSON } from "../pluginManifests";
import type { MockPage } from "../plugins";
import { SHOT, takeoverOf } from "../pluginStore";
import { ConfirmNeeded, type World } from "../world";
import type { AreaCommands, AreaService } from "./area";

type SurfaceInit = MessageInitShape<typeof GetSurfaceResponseSchema>;

/** A command's result with its JSON. */
const out = (message: string, json: unknown): Promise<InvokeOut> => Promise.resolve({ message, resultJson: JSON.stringify(json) });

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

function pluginNew(world: World, name: string, parent: string, owner: string, frontend: boolean): InvokeOut {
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
    return { message: `created ${dir} (${String(files.length)} files)\ncd ${quoteArg(dir)} && code-foundry plugin dev "$PWD" --watch --follow=false`, resultJson: JSON.stringify({ dir, files, finish: [] }) };
  }
  const module = owner ? `github.com/${owner}/${DIR_PREFIX}${name}` : `${DIR_PREFIX}${name}`;
  const lines = [`created ${dir} (module ${module}, ${String(SCAFFOLD_FILES.length)} files)`, `next: cd ${quoteArg(dir)} && code-foundry plugin dev "$PWD" --watch --follow=false`];
  if (!owner) lines.push(`before publishing: go mod edit -module github.com/<owner>/${DIR_PREFIX}${name}`);
  return { message: lines.join("\n"), resultJson: JSON.stringify({ dir, module, files: SCAFFOLD_FILES, finish: [] }) };
}

// -------------------------------------------------------------------------------------
// plugin.threads: threadPlace with no workspace names, as formatThreadList gets them

function threadPlace(world: World, t: { projectId?: string; workspaceId?: string; worktreePath?: string }): string {
  if (!t.projectId && !t.workspaceId) return "no project";
  const r = t.projectId ? world.projects.get(t.projectId) : undefined;
  if (r) {
    const w = r.worktrees.find((x) => x.path.replace(/\/+$/, "") === (t.worktreePath ?? "").replace(/\/+$/, "") && x.branch);
    return w ? `${r.name}@${w.branch}` : r.name;
  }
  return t.projectId || (t.worktreePath ?? "").split("/").filter(Boolean).pop() || ".";
}

// -------------------------------------------------------------------------------------
// plugin.surface's and plugin.act's JSON (commands_plugin_surface_json.go PluginSurface)

type StateInit = NonNullable<SurfaceInit["state"]>;

/** SurfaceStateOf: the part of the JSON that the surface's state says. */
function surfaceStateOf(st: StateInit | undefined): Record<string, unknown> {
  return {
    instance: st?.instance ?? "", phase: publicValue(SurfacePhaseSchema, st?.phase ?? SurfacePhase.UNSPECIFIED), ...(st?.message ? { notice: st.message } : {}),
    pageErrors: (st?.pageErrors ?? []).map((e) => ({ message: e.message ?? "", failed: e.failed ?? false, count: e.count ?? 0 })),
    version: 0,
  };
}

/** SurfaceOf: res as plugin.surface prints it; page says whether the view's page goes in. */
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
  const ref = { plugin: a.name ?? "", surface: a.surface ?? "" };
  const given = ["file", "worktree", "item", "repo", "number"].filter((k) => a[k] !== undefined && (k !== "number" || a.repo === undefined));
  for (const k of given) if (!a[k]) throw new CommandError("invalid", "expected a non-empty target");
  const [kind] = given;
  if (!kind) return create(SurfaceRefSchema, { ...ref, context: uiContext(ctx) });
  if (given.length > 1) throw new CommandError("invalid", "choose one of --file, --worktree, --item, or --repo and --number");
  if (a.project !== undefined) throw new CommandError("invalid", "cannot combine a project with an item, file, worktree or pull request");
  if ((kind === "repo" || kind === "number") && (!a.repo || int(a, "number") < 1)) throw new CommandError("invalid", "supply --repo owner/name and a positive --number");
  const target = kind === "repo" ? `pr:${a.repo ?? ""}#${a.number ?? ""}` : `${kind}:${a[kind] ?? ""}`;
  const context = { origin: ctx?.origin ?? CallOrigin.UNSPECIFIED, ...(a.thread !== undefined && { activeThreadId: ctx?.activeThreadId ?? "" }) };
  return create(SurfaceRefSchema, { ...ref, target, context });
}

/** RunPluginPage: what the page is given and may call, the result of one of those calls, or its backend's reply. */
async function pluginPage(world: World, ctx: UiContext | undefined, a: Record<string, string>): Promise<InvokeOut> {
  if (ctx?.origin !== CallOrigin.CLI) throw new CommandError("unavailable", "headless page operations require the CLI", true);
  if ([yes(a, "model") || undefined, a.read, a.invoke, a.request].filter((v) => v !== undefined).length !== 1) {
    throw new CommandError("invalid", "choose one operation (--model or --read on plugin surface, --invoke or --request on plugin act)");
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
    const { asked, message, dataJson } = await pluginPageActions(world)(caller, { command: name, argsJson, yes: false, confirmationId: "", approved: false }, signal);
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
      actions: (page.actions ?? []).map((x) => ({ key: x.key, label: x.label })), requests: page.requests ?? [],
    };
  const may = frontend ?? pageAssets;
  return done({ ...said, model: { ...model, reads: operations(may?.reads), commands: operations(may?.commands) } });
}

async function pluginAct(world: World, ctx: UiContext | undefined, a: Record<string, string>): Promise<InvokeOut> {
  const name = a.name ?? "";
  const surface = a.surface ?? "";
  const key = a.key || a.action || "";
  if (key === "") throw new CommandError("invalid", "name the action");
  if (a.key && a.action && a.action !== key) throw new CommandError("invalid", `${JSON.stringify(key)} and ${JSON.stringify(a.action)} are two actions: name one`);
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
  // A change to plugin name: msg, and the plugin as plugin.get has it now.
  const pluginResult = async (msg: string, name: string) => out(msg, await world.operationResult("plugin.get", { name }));
  const entries: CommandEntry[] = [
    verb("plugin.list", {
      run: async (ctx) => out(formatPlugins(plugins.list(uiContext(ctx)), plugins.dirs().pluginsDir), await world.operationResult("plugin.list")),
    }),
    verb("plugin.enable", {
      confirmIf: (_ctx, a) => plugins.pluginMsg(a.name ?? "")?.needsConsent ?? false,
      confirm: (_ctx, a) => plugins.pluginMsg(a.name ?? "")?.consentText ?? "",
      run: (_ctx, a) => {
        const res = plugins.enable(a.name ?? "", true, a["consent-digest"] ?? "");
        return pluginResult(enabledMessage(res.plugin), a.name ?? "");
      },
    }),
    verb("plugin.disable", {
      run: (_ctx, a) => {
        plugins.disable(a.name ?? "");
        return pluginResult(`disabled ${a.name ?? ""}`, a.name ?? "");
      },
    }),
    verb("plugin.skills.enable", {
      run: (_ctx, a) => {
        plugins.setSkill(a.name ?? "", a.skill ?? "", true);
        return pluginResult(`turned on skill ${a.skill ?? ""} of plugin ${a.name ?? ""}`, a.name ?? "");
      },
    }),
    verb("plugin.skills.disable", {
      run: (_ctx, a) => {
        plugins.setSkill(a.name ?? "", a.skill ?? "", false);
        return pluginResult(`turned off skill ${a.skill ?? ""} of plugin ${a.name ?? ""}`, a.name ?? "");
      },
    }),
    verb("plugin.restart", {
      run: (_ctx, a) => {
        const p = plugins.restart(a.name ?? "");
        return pluginResult(`restarted ${a.name ?? ""} (${pluginStateWord(p.state)})`, a.name ?? "");
      },
    }),
    verb("plugin.reload", {
      run: () => {
        plugins.reload();
        return "rescanned the plugins directory";
      },
    }),
    verb("plugin.logs", {
      run: async (_ctx, a) => {
        const limit = a.limit === undefined ? 200 : int(a, "limit");
        if (limit < 1) throw new CommandError("invalid", `limit is 1 to 1000, not ${String(limit)}`);
        if (yes(a, "follow") && (a.before || a.after)) throw new CommandError("invalid", "--follow prints the newest lines and goes on: give it without --before or --after");
        const log = await world.operationResult("plugin.logs", {
          name: a.name ?? "", limit, ...(a.before ? { before: a.before } : {}), ...(a.after ? { after: a.after } : {}),
        }) as PluginLog;
        // --follow: the CLI streams the tail itself (PluginService.FollowLogs).
        return out(yes(a, "follow") ? "" : formatPluginLog(log), log);
      },
    }),
    verb("plugin.dev", {
      confirmIf: (_ctx, a) => {
        try {
          return plugins.dev(a.path ?? "", { consent: false, dryRun: true, force: yes(a, "force") }).needsConsent ?? false;
        } catch {
          return false;
        }
      },
      confirm: (_ctx, a) => {
        try {
          return plugins.dev(a.path ?? "", { consent: false, dryRun: true, force: yes(a, "force") }).consentText ?? "";
        } catch {
          return "";
        }
      },
      run: async (_ctx, a) => {
        const path = a.path ?? "";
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
          throw takeoverConfirm("plugin.dev", err, () => plugins.dev(path, { consent: false, dryRun: true, force: true }).consentText ?? "");
        }
        const p = res.plugin;
        let msg = `linked ${path} as dev plugin ${p.name ?? ""}; ${enabledMessage(p)}`;
        if (p.devWatch) msg += `\nwatching ${p.devPath ?? ""}: build command \`${p.devBuild?.command ?? ""}\` (plugin logs ${p.name ?? ""})`;
        if (res.removedThreadIds?.length) msg += `\nremoved the replaced plugin's threads: ${res.removedThreadIds.join(", ")}`;
        return out(msg, { plugin: await world.operationResult("plugin.get", { name: p.name ?? "" }), removedThreadIds: res.removedThreadIds ?? [] });
      },
    }),
    verb("plugin.secrets.list", {
      run: (_ctx, a) => {
        const secrets = plugins.listSecrets(a.name ?? "");
        const json = { items: secrets.map((s) => ({ key: s.key, updatedAt: timestampDate(s.updatedAt).toISOString() })) };
        if (secrets.length === 0) return out(`plugin ${a.name ?? ""} has no secrets`, json);
        const table = tabulate(["KEY\tSET", ...secrets.map((s) => `${s.key}\t${localMinute(timestampDate(s.updatedAt))}`)]);
        return out(table, json);
      },
    }),
    verb("plugin.secrets.delete", {
      run: (_ctx, a) => {
        plugins.deleteSecret(a.name ?? "", a.key ?? "");
        return `deleted secret ${a.key ?? ""} of plugin ${a.name ?? ""}`;
      },
    }),
    verb("plugin.env", {
      run: async (_ctx, a) => {
        const envs = plugins.environment(a.name ?? "");
        return out(formatPluginEnvs(a.name ?? "", envs), await world.operationResult("plugin.environment", a.name ? { name: a.name } : {}));
      },
    }),
    verb("plugin.wakes", {
      run: async (_ctx, a) => {
        const name = (a.name ?? "").trim();
        const { plugins: list } = await world.operationResult("plugin.list") as Plugins;
        const mine = name ? list.filter((p) => p.name === name) : list;
        if (name && mine.length === 0) throw new CommandError("invalid", `no plugin ${JSON.stringify(name)} (code-foundry plugin list)`);
        const sources = mine.flatMap((p) => wakeSourceJson(p));
        if (sources.length === 0) return out(name ? `plugin ${name} declares no wake sources` : "no plugin declares wake sources", { items: sources });
        return out(formatWakeSources(sources), { items: sources });
      },
    }),
    verb("plugin.menu", {
      // commands_plugin_menu.go: a thread's menu (--thread) or a pull request's (--repo, --number), as the read plugin.menu.
      run: async (_ctx, a) => {
        const thread = (a.thread ?? "").trim();
        const repo = (a.repo ?? "").trim();
        const hasNumber = a.number !== undefined && a.number !== "";
        let args: Record<string, unknown> = { thread };
        if (thread && (repo || hasNumber)) throw new CommandError("invalid", "give --thread, or --repo with --number, not both");
        if (!thread) {
          if (!repo && !hasNumber) throw new CommandError("invalid", "give --thread, or --repo with --number");
          if (!repo || Number(a.number) < 1) throw new CommandError("invalid", "a pull request is --repo owner/name with --number, a positive number");
          let item: string;
          try {
            item = normalizePullRequestRef(`${repo}#${a.number ?? ""}`);
          } catch (err) {
            throw new CommandError("invalid", (err as Error).message);
          }
          args = { repo: item.slice(0, item.lastIndexOf("#")), number: Number(a.number) };
        }
        const list = await world.operationResult("plugin.menu", args) as { groups: PluginMenuGroupJSON[] };
        return out(formatPluginMenu(list.groups), list);
      },
    }),
    verb("plugin.copy", {
      run: (_ctx, a) => {
        // This catalog only contains locally installed and registry plugins.
        throw new CommandError("notfound", `no installed bundled plugin ${JSON.stringify(a.name ?? "")}`);
      },
    }),
    verb("plugin.new", {
      run: (_ctx, a) => Promise.resolve(pluginNew(world, a.name ?? "", a.dir ?? "", a.owner ?? "", yes(a, "frontend"))),
    }),
    verb("plugin.threads", {
      run: async (_ctx, a) => {
        const name = a.name ?? "", limit = Number(a.limit ?? 50);
        if (!(limit >= 1)) throw new CommandError("invalid", "must be a positive integer");
        const list = await world.operationResult("thread.list", { plugin: name, archived: true, limit });
        const owned = [...world.threads.values()].filter((t) => t.owner === `plugin:${name}`).sort((x, y) => y.lastActivityAt.getTime() - x.lastActivityAt.getTime());
        const threads = owned.slice(0, limit).map((t) => world.threadMsg(t));
        if (threads.length === 0) return out(`plugin ${name} has no threads`, list);
        return out(formatOwnedThreads(threads, (t) => threadPlace(world, t)), list);
      },
    }),
    verb("plugin.terminals", {
      run: async (ctx, a) => {
        const name = a.name ?? "";
        const hide = callerUnnamed(ctx);
        const { terminals: all } = await world.operationResult("terminal.list") as TerminalListResult;
        const terminals = [...world.terms.values()]
          .filter((t) => t.labels.kind === "plugin" && t.labels.plugin === name)
          .map((t) => world.terminalMsg(t))
          .map((t) => (hide ? { ...t, foreground: "", lastCommand: "" } : t));
        return out(formatPluginTerminals(name, terminals), { terminals: all.filter((t) => t.plugin === name) });
      },
    }),
    verb("plugin.open", { run: (ctx, a) => Promise.resolve(plugins.openPluginTab(ctx, a)) }),
    verb("plugin.surface", {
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
        if (a.request !== undefined || a.invoke !== undefined || a.args !== undefined) return pluginPage(world, ctx, a);
        return pluginAct(world, ctx, a);
      },
    }),
    verb("plugin.browse", {
      run: async (_ctx, a) => {
        const res = plugins.registry.browse(yes(a, "refresh"));
        return out(formatBrowse(res), await world.operationResult("plugin.browse"));
      },
    }),
    verb("plugin.install", {
      confirmIf: (_ctx, a) => yes(a, "enable"),
      confirm: (_ctx, a) => installConsent(world, a.ref ?? "", yes(a, "force")),
      run: async (_ctx, a) => {
        const enable = yes(a, "enable");
        const res = await plugins.install({ ref: a.ref ?? "", force: yes(a, "force"), enable, consent: enable }).catch((err: unknown) => {
          throw takeoverConfirm("plugin.install", err);
        });
        return out(installedMessage(res, enable), {
          plugin: await world.operationResult("plugin.get", { name: res.plugin?.name ?? "" }),
          ...(res.previousVersion ? { previousVersion: res.previousVersion } : {}), changed: res.changed ?? false,
          warnings: res.warnings ?? [], removedThreadIds: res.removedThreadIds ?? [],
        });
      },
    }),
    verb("plugin.update", {
      run: async (_ctx, a) => {
        const check = yes(a, "check");
        const updates = await plugins.update(a.name ?? "", check);
        const { plugins: list } = await world.operationResult("plugin.list") as Plugins;
        const waiting = list
          .filter((p) => p.state === "incompatible" && !p.dev && (!a.name || p.name === a.name) && !updates.some((u) => u.name === p.name))
          .map((p) => `${p.error ?? ""}${p.needsUpdate === "plugin" ? "; no version for this one is available yet" : ""}`);
        return out(formatUpdates(updates, waiting, check), { items: updates.map((u) => ({
          name: u.name ?? "", currentVersion: u.currentVersion ?? "", version: u.version ?? "", registry: u.registry ?? "", updated: u.updated ?? false,
          ...(u.error ? { error: u.error } : {}), ...(u.installedFrom ? { installedFrom: u.installedFrom } : {}),
          ...(u.hostVersion ? { needsHost: { version: u.version ?? "", ...(u.needsHost ? { minHostVersion: u.needsHost } : {}), hostVersion: u.hostVersion } } : {}),
        })) });
      },
    }),
    verb("plugin.uninstall", {
      confirm: (_ctx, a) => uninstallConfirm(a.name ?? "", yes(a, "purge"), plugins.threadCount(a.name ?? "")),
      run: (_ctx, a) => {
        const name = a.name ?? "";
        const res = plugins.uninstall(name, yes(a, "purge"));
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

/** takeoverConfirm: the second stage of a command refused for another source's name, or err when it is no such refusal. */
function takeoverConfirm(command: string, err: unknown, consent?: () => string): unknown {
  const t = takeoverOf(err);
  if (!t) return err;
  const message = consent?.() ?? `Plugin ${t.name} came from ${t.from}. The one from ${t.to} would take its name and start fresh.\n\nThat deletes ${t.inherits} for good. Replace it?`;
  return new ConfirmNeeded(command, "Replace Plugin", message, "Replace", { force: "true" }, "", consent ? { "consent-digest": confirmDigest(message) } : {});
}

/** installConsent: what plugin install --enable asks: what is added, where it comes from, and that it may read files and run programs. */
function installConsent(world: World, ref: string, force: boolean): string {
  let what = ref;
  let runs = "It can read your files and run programs as you.";
  if (ref.startsWith("/") || ref.startsWith("~")) what = `the plugin in ${ref}`;
  else if (ref.includes("/")) what += " from its GitHub releases";
  else {
    const [name = "", version = ""] = ref.split("@");
    try {
      const e = (world.plugins.registry.browse(false).entries ?? []).find((x) => x.name === name);
      if (e) {
        what = `${e.displayName ?? ""} ${(version || (e.version ?? "")).replace(/^v/, "")} from ${e.registry ?? ""}`;
        if (e.bundled) runs = "It adds pages that can read your files and use Code Foundry for you.";
      }
    } catch {
      // as the daemon: no entry, the reference as given
    }
  }
  const takes = force ? " If it takes the name of a plugin from another source, that plugin's secrets, data and threads are deleted." : "";
  return `Install and enable ${what}? ${runs}${takes}`;
}

// -------------------------------------------------------------------------------------
// PluginService (internal/api/plugin*.go); WatchSurface is mock/server.ts's

export const pluginService: AreaService<typeof PluginService> = (world) => {
  const plugins = world.plugins, act = pluginPageActions(world);
  return {
    list: (req) => ({ plugins: plugins.list(req.context ?? "none"), ...plugins.dirs() }),
    enable: (req) => plugins.enable(req.name, req.consent, req.consent ? req.consentDigest : ""),
    disable: (req) => ({ plugin: plugins.disable(req.name) }),
    restart: (req) => ({ plugin: plugins.restart(req.name) }),
    dev: (req) =>
      plugins.dev(req.path, {
        consent: req.consent,
        dryRun: req.dryRun,
        force: req.force,
        shown: req.consent && !req.dryRun ? req.consentDigest : "",
        ...(req.watch !== undefined ? { watch: req.watch } : {}),
        ...(req.build ? { build: req.build } : {}),
      }),
    reload: () => (plugins.reload(), {}),
    logs: (req) => plugins.logs(req.name, req.lines),
    followLogs: (req, ctx) => plugins.followLogs(req.name, req.lines, ctx.signal),
    listSecrets: (req) => ({ secrets: plugins.listSecrets(req.name) }),
    deleteSecret: (req) => (plugins.deleteSecret(req.name, req.key), {}),
    getSurface: (req, ctx) => plugins.getSurface(req, ctx.signal),
    act: async (req) => ({ version: await plugins.act(req) }),
    requestPageBackend: async (req) => ({ dataJson: await plugins.requestPageBackend(req) }),
    shotSurface: (req, ctx) => plugins.shot(world.shots, { ...(req.ref ? { ref: req.ref } : {}), instance: req.instance, minVersion: req.minVersion, width: req.width, height: req.height }, ctx.signal),
    callFrontend: async (req, ctx) => {
      const { command: resource, argsJson, prefetch, select } = req;
      const page = plugins.pageCaller(req, resource, req.readOnly);
      return req.readOnly ? { dataJson: await pageResource(world, page, { resource, argsJson, prefetch, select }, ctx.signal) } : act(page, req, ctx.signal);
    },
    watchFrontendResources: (req, ctx) => {
      plugins.pageCaller(req);
      return watchPage(world, req.session, resource => plugins.pageCaller(req, resource), ctx.signal);
    },
    changePageWatches: (req) => changePageWatches(world, req),
    settlePageWatches: (req) => settlePageWatches(world, req),
    pagePreferences: (req) => plugins.pagePreferences(req),
    reportPageErrors: (req) => (plugins.reportPageErrors(req), {}),
    environment: (req) => ({ environments: plugins.environment(req.name) }),
    browse: (req) => plugins.registry.browse(req.refresh),
    install: (req) => plugins.install({ ref: req.ref, force: req.force, enable: req.enable, consent: req.consent }),
    update: async (req) => ({ updates: await plugins.update(req.name, req.check) }),
    uninstall: (req) => plugins.uninstall(req.name, req.purge),
    // A page fetches through its mounted document, and no mock plugin has one.
    proxyFetch: () => {
      throw new ConnectError("the page changed before this action reached it; try again", Code.FailedPrecondition);
    },
  };
};

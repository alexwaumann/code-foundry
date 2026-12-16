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
import { create, toJsonString, type DescMessage, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import { CallOrigin, type UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import {
  BrowsePluginsResponseSchema,
  DevPluginResponseSchema,
  DisablePluginResponseSchema,
  EnablePluginResponseSchema,
  GetSurfaceResponseSchema,
  InstallPluginResponseSchema,
  ListPluginSecretsResponseSchema,
  ListPluginsResponseSchema,
  PluginEnvironmentResponseSchema,
  PluginLogsResponseSchema,
  PluginService,
  RestartPluginResponseSchema,
  SurfaceActRequestSchema,
  SurfaceRefSchema,
  UninstallPluginResponseSchema,
  UpdatePluginsResponseSchema,
} from "../../src/gen/codefoundry/v1/plugin_pb";
import { ListTerminalsResponseSchema } from "../../src/gen/codefoundry/v1/terminal_pb";
import { ListThreadsResponseSchema } from "../../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { verb, type CommandEntry } from "../command";
import { CommandError } from "../errors";
import { folderInfo, HOME } from "../filesystem";
import type { InvokeOut } from "../gitops";
import { answerIn, callerUnnamed, confirmDigest, type Answer } from "../invoke";
import { pageResource, watchPageResource } from "../pageResources";
import { changePageWatches, watchPage } from "../pageWatches";
import {
  enabledMessage,
  formatBrowse,
  formatOwnedThreads,
  formatPluginEnvs,
  formatPluginLog,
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
import { SHOT } from "../pluginStore";
import { ConfirmNeeded, type World } from "../world";
import type { AreaCommands, AreaService } from "./area";

type SurfaceInit = MessageInitShape<typeof GetSurfaceResponseSchema>;

/** A command's result with JSON: protojson for a message (Result.EncodeJSON). */
function out<S extends DescMessage>(message: string, schema: S, init: MessageInitShape<S>): Promise<InvokeOut> {
  return Promise.resolve({ message, resultJson: toJsonString(schema, create(schema, init)) });
}

const yes = (a: Record<string, string>, k: string) => a[k] === "true";
const int = (a: Record<string, string>, k: string) => Number(a[k] ?? 0) || 0;

/** The caller's context as the daemon hands it to a backend (UiContextToProto). */
function uiContext(ctx: UiContext | undefined): UiContext | undefined {
  if (!ctx) return undefined;
  const { activeTerminalId, activeThreadId, activeProjectId, activeWorktreePath, activeView, activeWorkspaceId, origin } = ctx;
  return { activeTerminalId, activeThreadId, activeProjectId, activeWorktreePath, activeView, activeWorkspaceId, origin } as UiContext;
}

/** pinsYes: a page's and an unnamed caller's yes counts only for what its question showed. */
const pinsYes = (ctx: UiContext | undefined) => ctx?.origin === CallOrigin.PAGE || callerUnnamed(ctx);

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
    return { message: `created ${dir} (${String(files.length)} files)\ncd ${quoteArg(dir)} && code-foundry plugin dev "$PWD" --watch --follow=false`, resultJson: JSON.stringify({ dir, module: "", files }) };
  }
  const module = owner ? `github.com/${owner}/${DIR_PREFIX}${name}` : `${DIR_PREFIX}${name}`;
  const lines = [`created ${dir} (module ${module}, ${String(SCAFFOLD_FILES.length)} files)`, `next: cd ${quoteArg(dir)} && code-foundry plugin dev "$PWD" --watch --follow=false`];
  if (!owner) lines.push(`before publishing: go mod edit -module github.com/<owner>/${DIR_PREFIX}${name}`);
  return { message: lines.join("\n"), resultJson: JSON.stringify({ dir, module, files: SCAFFOLD_FILES }) };
}

// -------------------------------------------------------------------------------------
// plugin.removals (pluginsdk.Removals)

const REMOVALS = [
  {
    symbols: ["Host.SetFlag", "Host.Flags", "Flag", "FlagResult", "FlagAttention", "FlagError", "FlagNone", "MethodThreadSetFlag", "InitializeParams.Flags", "plugintest.Options.Flags", "plugintest.Host.Flags"],
    method: "thread/setFlag",
    replacement: "Host.Notify",
    hint: "post a notification naming the thread (ThreadID) under a key of your own, level warning or error; WithdrawNotification(key) when the condition ends; never post again what the user dismissed",
    stage: "deprecated",
    deprecated: "2026-11-16",
  },
];

function formatRemovals(): string {
  if (REMOVALS.length === 0) return "nothing in the plugin SDK is marked for removal";
  return REMOVALS.map((r) => {
    const lines = [`${r.symbols[0] ?? ""}${r.method ? ` (${r.method})` : ""}: ${r.stage} since ${r.deprecated}`, `  use: ${r.replacement}`, `  move: ${r.hint}`];
    if (r.symbols.length > 1) lines.push(`  also: ${r.symbols.slice(1).join(", ")}`);
    return lines.join("\n");
  }).join("\n\n");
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
// plugin.act

/** actAsked: the digest of what the act would do, which a pinned yes is bound to. */
function actAsked(...parts: unknown[]): string {
  const sorted = (v: unknown): unknown =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, sorted((v as Record<string, unknown>)[k])]),
        )
      : v;
  return confirmDigest(JSON.stringify(parts.map(sorted)));
}

/** agreedTo: the answer the call brings for asked; one that names another question is refused, and the user's counts only with its name. */
function agreedTo(ctx: UiContext | undefined, a: Record<string, string>, asked: string): Answer {
  const said = answerIn(ctx);
  if (said === false || !pinsYes(ctx) || a.asked === asked) return said;
  if (a.asked) throw new CommandError("unavailable", "plugin.act: this is not what the user agreed to; nothing ran", true);
  return said === "yes" && said;
}

/** pinToView: a pinned question binds the yes to the view version and what it asked. */
function pinToView(err: unknown, ctx: UiContext | undefined, version: bigint, asked: string): unknown {
  if (pinsYes(ctx) && err instanceof ConfirmNeeded && Object.keys(err.args).length === 0) {
    return new ConfirmNeeded("plugin.act", err.title, err.message, err.confirmLabel, err.args, err.tone, { version: version.toString(), asked }, err.declined);
  }
  return err;
}

type Element = NonNullable<SurfaceInit["elements"]>[number];

/** commandElement: the command element the act names, by key or by a unique action. */
function commandElement(els: Element[], key: string, action: string): Element | undefined {
  let found: Element | undefined;
  for (const el of els) {
    if (key !== "" && el.key === key) return el.kind === "command" && (action === "" || action === el.action) ? el : undefined;
    if (key === "" && el.kind === "command" && el.action === action) {
      if (found) return undefined;
      found = el;
    }
  }
  return found;
}

/** argString: a form value as a command arg. */
function argString(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "boolean") return v ? "true" : "false";
  if (Array.isArray(v)) return v.map(argString).join(",");
  if (v === null || v === undefined) return "";
  return JSON.stringify(v);
}

/** json.Unmarshal into a map: the object, or why it is not one. */
function parseValues(s: string): Record<string, unknown> | null {
  let v: unknown;
  try {
    v = JSON.parse(s);
  } catch (err) {
    // encoding/json's words: the input ran out, or the first character that cannot start what comes.
    const at = Number(/position (\d+)/.exec(String(err))?.[1] ?? 0);
    const c = s.charAt(at);
    const why = at >= s.trimEnd().length || c === "" ? "unexpected end of JSON input" : `invalid character '${c}' looking for beginning of value`;
    throw new CommandError("invalid", `not a JSON object: ${why}`);
  }
  if (v === null) return null;
  if (typeof v !== "object" || Array.isArray(v)) {
    const kind = Array.isArray(v) ? "array" : typeof v === "string" ? "string" : typeof v === "boolean" ? "bool" : "number";
    throw new CommandError("invalid", `not a JSON object: json: cannot unmarshal ${kind} into Go value of type map[string]interface {}`);
  }
  return v as Record<string, unknown>;
}

async function pluginAct(world: World, ctx: UiContext | undefined, a: Record<string, string>): Promise<InvokeOut> {
  const name = a.name ?? "";
  const surface = a.surface ?? "";
  const key = a.key ?? "";
  const action = a.action ?? "";
  if (action === "" && key === "") throw new CommandError("invalid", "name the element: its action or --key");
  const settle = settleOf(a);
  const values = a.values ? parseValues(a.values) : null;
  const ref = create(SurfaceRefSchema, { plugin: name, surface, context: uiContext(ctx) });
  const got = await world.plugins.getSurface({ ref, waitMs: 0, settleMs: 0 });
  const view = got.view;
  if (!view) throw new Error(`${name} ${surface} sent no view yet (${surfaceStateWords(got.state)})`);
  const viewVersion = view.version ?? 0n;
  let version = BigInt(Math.max(int(a, "version"), 0));
  if (version === 0n) version = viewVersion;
  const res: { version?: number; command?: string; message?: string; result?: unknown; surface?: unknown } = {};
  let msg: string;
  const el = commandElement(got.elements ?? [], key, action);
  if (el && version === viewVersion) {
    const args: Record<string, string> = { ...(el.args ?? {}) };
    if (el.form) for (const [k, v] of Object.entries(values ?? {})) args[k] = argString(v);
    const asked = actAsked("command", name, surface, Number(viewVersion), el.key ?? "", el.action ?? "", args);
    const agreed = agreedTo(ctx, a, asked);
    const pins = pinsYes(ctx);
    const pressed = pins ? (ctx as UiContext) : ({ ...ctx, origin: CallOrigin.PLUGIN } as UiContext);
    let ran: string | InvokeOut;
    try {
      ran = await world.invoke(el.action ?? "", pressed, args, agreed || (el.yes === true && "yes"), pins);
    } catch (err) {
      throw pinToView(err, pressed, viewVersion, asked);
    }
    const r = typeof ran === "string" ? { message: ran, resultJson: "" } : ran;
    res.command = el.action;
    if (r.message) res.message = r.message;
    if (r.resultJson) res.result = JSON.parse(r.resultJson) as unknown;
    msg = `ran ${el.action ?? ""} (the command of ${el.key ?? ""})${r.message ? `: ${r.message}` : ""}`;
  } else {
    const what = key || action;
    const value = a.value;
    const event = (v: bigint) => actAsked("event", name, surface, Number(v), key, action, value ?? null, a.values ?? "");
    const agreed = agreedTo(ctx, a, event(version));
    if (callerUnnamed(ctx) && !agreed) {
      throw new ConfirmNeeded("plugin.act", "Act on Plugin Surface", `Press ${JSON.stringify(what)} on the ${JSON.stringify(surface)} surface of plugin ${JSON.stringify(name)}?`, "Allow", {}, "", {
        version: viewVersion.toString(),
        asked: event(viewVersion),
      });
    }
    const req = create(SurfaceActRequestSchema, {
      ref,
      instance: view.instance ?? "",
      version,
      key,
      action,
      context: uiContext(ctx),
      ...(value !== undefined ? { value } : {}),
      ...(values ? { values: values as never } : {}),
    });
    const acted = await world.plugins.act(req);
    res.version = Number(acted);
    msg = `acted on ${what} (view version ${acted.toString()})`;
  }
  if (yes(a, "quiet")) return { message: msg, resultJson: JSON.stringify(res) };
  let after: SurfaceInit;
  try {
    after = await world.plugins.getSurface({ ref: create(SurfaceRefSchema, { instance: view.instance ?? "" }), waitMs: 0, settleMs: settle });
  } catch (err) {
    return { message: `${msg}\n(the view after it: ${goError(err)})`, resultJson: JSON.stringify(res) };
  }
  res.surface = JSON.parse(toJsonString(GetSurfaceResponseSchema, create(GetSurfaceResponseSchema, after))) as unknown;
  return { message: `${msg}\n${formatSurface(after)}`, resultJson: JSON.stringify(res) };
}

// -------------------------------------------------------------------------------------
// The commands

export const commands: AreaCommands = (world) => {
  const plugins = world.plugins;
  const entries: CommandEntry[] = [
    verb("plugin.list", {
      run: (ctx) => {
        const list = plugins.list(uiContext(ctx));
        return out(formatPlugins(list, plugins.dirs().pluginsDir), ListPluginsResponseSchema, { plugins: list, ...plugins.dirs() });
      },
    }),
    verb("plugin.enable", {
      confirmIf: (_ctx, a) => plugins.pluginMsg(a.name ?? "")?.needsConsent ?? false,
      confirm: (_ctx, a) => plugins.pluginMsg(a.name ?? "")?.consentText ?? "",
      run: (_ctx, a) => {
        const res = plugins.enable(a.name ?? "", true, a["consent-digest"] ?? "");
        return out(enabledMessage(res.plugin), EnablePluginResponseSchema, res);
      },
    }),
    verb("plugin.disable", {
      run: (_ctx, a) => {
        const p = plugins.disable(a.name ?? "");
        return out(`disabled ${a.name ?? ""}`, DisablePluginResponseSchema, { plugin: p });
      },
    }),
    verb("plugin.restart", {
      run: (_ctx, a) => {
        const p = plugins.restart(a.name ?? "");
        return out(`restarted ${a.name ?? ""} (${pluginStateWord(p.state)})`, RestartPluginResponseSchema, { plugin: p });
      },
    }),
    verb("plugin.reload", {
      run: () => {
        plugins.reload();
        return "rescanned the plugins directory";
      },
    }),
    verb("plugin.logs", {
      run: (_ctx, a) => {
        const res = plugins.logs(a.name ?? "", int(a, "lines"));
        const json = toJsonString(PluginLogsResponseSchema, create(PluginLogsResponseSchema, res));
        // --follow: the CLI streams the tail itself (PluginService.FollowLogs).
        return Promise.resolve({ message: yes(a, "follow") ? "" : formatPluginLog(res), resultJson: json });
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
      run: (_ctx, a) => {
        const path = a.path ?? "";
        const res = plugins.dev(path, {
          consent: true,
          dryRun: false,
          force: yes(a, "force"),
          shown: a["consent-digest"] ?? "",
          ...(a.watch !== undefined ? { watch: yes(a, "watch") } : {}),
          ...(a.build ? { build: a.build } : {}),
        });
        const p = res.plugin;
        let msg = `linked ${path} as dev plugin ${p.name ?? ""}; ${enabledMessage(p)}`;
        if (p.devWatch) msg += `\nwatching ${p.devPath ?? ""}: build command \`${p.devBuild?.command ?? ""}\` (plugin logs ${p.name ?? ""})`;
        if (res.removedThreadIds?.length) msg += `\nremoved the replaced plugin's threads: ${res.removedThreadIds.join(", ")}`;
        return out(msg, DevPluginResponseSchema, res);
      },
    }),
    verb("plugin.secrets.list", {
      run: (_ctx, a) => {
        const secrets = plugins.listSecrets(a.name ?? "");
        const json = { secrets };
        if (secrets.length === 0) return out(`plugin ${a.name ?? ""} has no secrets`, ListPluginSecretsResponseSchema, json);
        const table = tabulate(["KEY\tSET", ...secrets.map((s) => `${s.key}\t${localMinute(timestampDate(s.updatedAt))}`)]);
        return out(table, ListPluginSecretsResponseSchema, json);
      },
    }),
    verb("plugin.secrets.delete", {
      run: (_ctx, a) => {
        plugins.deleteSecret(a.name ?? "", a.key ?? "");
        return `deleted secret ${a.key ?? ""} of plugin ${a.name ?? ""}`;
      },
    }),
    verb("plugin.env", {
      run: (_ctx, a) => {
        const envs = plugins.environment(a.name ?? "");
        return out(formatPluginEnvs(a.name ?? "", envs), PluginEnvironmentResponseSchema, { environments: envs });
      },
    }),
    verb("plugin.wakes", {
      run: (_ctx, a) => {
        const name = (a.name ?? "").trim();
        const list = plugins.list();
        const mine = name ? list.filter((p) => p.name === name) : list;
        if (name && mine.length === 0) throw new CommandError("invalid", `no plugin ${JSON.stringify(name)} (code-foundry plugin list)`);
        const sources = mine.flatMap((p) => wakeSourceJson(p));
        const json = JSON.stringify({ sources });
        if (sources.length === 0) return Promise.resolve({ message: name ? `plugin ${name} declares no wake sources` : "no plugin declares wake sources", resultJson: json });
        return Promise.resolve({ message: formatWakeSources(sources), resultJson: json });
      },
    }),
    verb("plugin.removals", {
      run: () => Promise.resolve({ message: formatRemovals(), resultJson: JSON.stringify({ removals: REMOVALS }) }),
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
      run: (_ctx, a) => {
        const name = a.name ?? "";
        const owned = [...world.threads.values()].filter((t) => t.owner === `plugin:${name}`).sort((x, y) => y.lastActivityAt.getTime() - x.lastActivityAt.getTime());
        const threads = owned.map((t) => world.threadMsg(t));
        if (threads.length === 0) return out(`plugin ${name} has no threads`, ListThreadsResponseSchema, {});
        return out(
          formatOwnedThreads(threads, (t) => threadPlace(world, t)),
          ListThreadsResponseSchema,
          { threads },
        );
      },
    }),
    verb("plugin.terminals", {
      run: (ctx, a) => {
        const name = a.name ?? "";
        const hide = callerUnnamed(ctx);
        const terminals = [...world.terms.values()]
          .filter((t) => t.labels.kind === "plugin" && t.labels.plugin === name)
          .map((t) => world.terminalMsg(t))
          .map((t) => (hide ? { ...t, foreground: "", lastCommand: "" } : t));
        return out(formatPluginTerminals(name, terminals), ListTerminalsResponseSchema, { terminals });
      },
    }),
    verb("plugin.open", { run: (ctx, a) => Promise.resolve(plugins.openPluginTab(ctx, a)) }),
    verb("plugin.surface", {
      run: async (ctx, a) => {
        const settle = settleOf(a);
        shotSizeOK(a);
        if (a.item !== undefined || a.repo !== undefined || a.number !== undefined) throw new CommandError("unavailable", "parameterized tabs require UI 2", true);
        if (yes(a, "model") || [a.read, a.snapshot, a.args, a.version, a.select].some((v) => v !== undefined)) {
          // The mock's fixtures have native views only.
          if (ctx?.origin !== CallOrigin.CLI) throw new CommandError("unavailable", "headless page operations require the CLI", true);
          if ([yes(a, "model") || undefined, a.read, a.snapshot].filter((v) => v !== undefined).length !== 1) {
            throw new CommandError("invalid", "choose one operation (--model, --read or --snapshot on plugin surface, --invoke or --request on plugin act)");
          }
          if (a.select !== undefined && a.read === undefined) throw new CommandError("invalid", "requires --read");
          if (yes(a, "model")) throw new CommandError("unavailable", "this view has no custom page. Use plugin surface without --model to inspect its elements", true);
          throw new CommandError("unavailable", "direct host operations require a frontend-only page. Use plugin act --key for an executable plugin", true);
        }
        const res = await plugins.getSurface({ ref: create(SurfaceRefSchema, { plugin: a.name ?? "", surface: a.surface ?? "", context: uiContext(ctx) }), waitMs: 0, settleMs: settle });
        const json = toJsonString(GetSurfaceResponseSchema, create(GetSurfaceResponseSchema, res));
        return { message: yes(a, "watch") ? "" : formatSurface(res), resultJson: json };
      },
    }),
    verb("plugin.act", {
      confirmIf: () => false,
      run: (ctx, a) => {
        if (a.item !== undefined || a.repo !== undefined || a.number !== undefined) throw new CommandError("unavailable", "parameterized tabs require UI 2", true);
        if (a.request !== undefined || a.invoke !== undefined || a.args !== undefined) {
          if (ctx?.origin !== CallOrigin.CLI) throw new CommandError("unavailable", "headless page operations require the CLI", true);
          throw new CommandError("unavailable", "direct host operations require a frontend-only page. Use plugin act --key for an executable plugin", true);
        }
        return pluginAct(world, ctx, a);
      },
    }),
    verb("plugin.browse", {
      run: (_ctx, a) => {
        const res = plugins.registry.browse(yes(a, "refresh"));
        return out(formatBrowse(res), BrowsePluginsResponseSchema, res);
      },
    }),
    verb("plugin.install", {
      confirmIf: (_ctx, a) => yes(a, "enable"),
      confirm: (_ctx, a) => installConsent(world, a.ref ?? "", yes(a, "force")),
      run: async (_ctx, a) => {
        const enable = yes(a, "enable");
        const res = await plugins.install({ ref: a.ref ?? "", force: yes(a, "force"), enable, consent: enable });
        return out(installedMessage(res, enable), InstallPluginResponseSchema, res);
      },
    }),
    verb("plugin.update", {
      run: async (_ctx, a) => {
        const check = yes(a, "check");
        const updates = await plugins.update(a.name ?? "", check);
        return out(formatUpdates(updates, check), UpdatePluginsResponseSchema, { updates });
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
        return out(msg, UninstallPluginResponseSchema, res);
      },
    }),
  ];
  // What the enabled plugins register: their own commands and a Show command per surface.
  return [...entries, ...plugins.commands()];
};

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
  const plugins = world.plugins;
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
    shotSurface: (req, ctx) => plugins.shot(world.shots, { ...(req.ref ? { ref: req.ref } : {}), instance: req.instance, minVersion: req.minVersion, width: req.width, height: req.height }, ctx.signal),
    callFrontend: async ({ command: resource, argsJson, prefetch, select, ...req }, ctx) => ({ dataJson: await pageResource(world, plugins.pageCaller(req, resource), { resource, argsJson, prefetch, select }, ctx.signal) }),
    watchFrontendResources: (req, ctx) => {
      plugins.pageCaller(req);
      return watchPage(world, req.session, resource => plugins.pageCaller(req, resource), ctx.signal);
    },
    changePageWatches: (req) => changePageWatches(world, req),
    watchFrontendResource: (req, ctx) => watchPageResource(world, plugins.pageCaller(req, req.resource), req, ctx.signal),
    pagePreferences: (req) => plugins.pagePreferences(req),
    reportPageErrors: (req) => (plugins.reportPageErrors(req), {}),
    environment: (req) => ({ environments: plugins.environment(req.name) }),
    browse: (req) => plugins.registry.browse(req.refresh),
    install: (req) => plugins.install({ ref: req.ref, force: req.force, enable: req.enable, consent: req.consent }),
    update: async (req) => ({ updates: await plugins.update(req.name, req.check) }),
    uninstall: (req) => plugins.uninstall(req.name, req.purge),
    // A page fetches through its mounted document, and no mock plugin has one.
    proxyFetch: () => {
      throw new ConnectError("the view changed before this action reached it; try again", Code.FailedPrecondition);
    },
  };
};

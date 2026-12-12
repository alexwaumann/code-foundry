/**
 * What the plugin.* commands print, as internal/command words it (commands_plugin*.go):
 * the tables (Go's tabwriter with minwidth 0, padding 2), the log lines, the session
 * environments, the wake sources, a surface's view and elements, and the registry verbs'
 * messages. Pure functions of the messages the commands' RPCs answer.
 */
import type { MessageInitShape } from "@bufbuild/protobuf";
import { HOME } from "./filesystem";
import { timestampDate, type Timestamp, type TimestampSchema } from "@bufbuild/protobuf/wkt";
import { ThreadKind, ThreadState, ThreadStatus, type ThreadSchema } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { TerminalState, type TerminalSchema } from "../src/gen/codefoundry/v1/terminal_pb";
import {
  PluginDevBuildState,
  PluginIndexRelation,
  PluginState,
  SurfacePhase,
  type BrowsePluginsResponseSchema,
  type GetSurfaceResponseSchema,
  type InstallPluginResponseSchema,
  type PluginEnvironmentSchema,
  type PluginLogsResponseSchema,
  type PluginPermissionsSchema,
  type PluginSchema,
  type PluginUpdateSchema,
  type SurfaceStateSchema,
} from "../src/gen/codefoundry/v1/plugin_pb";

type PluginInit = MessageInitShape<typeof PluginSchema>;
type PermsInit = MessageInitShape<typeof PluginPermissionsSchema>;
type LogsInit = MessageInitShape<typeof PluginLogsResponseSchema>;
type EnvInit = MessageInitShape<typeof PluginEnvironmentSchema>;
type SurfaceInit = MessageInitShape<typeof GetSurfaceResponseSchema>;
type StateInit = MessageInitShape<typeof SurfaceStateSchema>;
type InstallInit = MessageInitShape<typeof InstallPluginResponseSchema>;
type UpdateInit = MessageInitShape<typeof PluginUpdateSchema>;
type BrowseInit = MessageInitShape<typeof BrowsePluginsResponseSchema>;
type ThreadInit = MessageInitShape<typeof ThreadSchema>;
type TerminalInit = MessageInitShape<typeof TerminalSchema>;

/** Go's text/tabwriter as the commands use it (minwidth 0, padding 2, spaces): each tab-ended cell padded to its column's width. */
export function tabulate(lines: string[]): string {
  const rows = lines.map((l) => l.split("\t"));
  const widths: number[] = [];
  // A column's width holds over the run of lines that have a cell in it (tabwriter's column blocks).
  const out: string[] = rows.map(() => "");
  const col = (c: number, from: number, to: number) => {
    let w = 0;
    for (let i = from; i < to; i++) w = Math.max(w, Array.from(rows[i]?.[c] ?? "").length);
    widths[c] = w;
  };
  // Every line here has the same cells, so one block per column.
  const cells = Math.max(...rows.map((r) => r.length));
  for (let c = 0; c < cells - 1; c++) col(c, 0, rows.length);
  rows.forEach((r, i) => {
    out[i] = r.map((cell, c) => (c === r.length - 1 ? cell : cell + " ".repeat((widths[c] ?? 0) + 2 - Array.from(cell).length))).join("");
  });
  return out.join("\n");
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Go's Local().Format("2006-01-02 15:04"). */
export function localMinute(d: Date): string {
  return `${String(d.getFullYear())}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Go's Local().Format("2006-01-02 15:04:05"). */
export function localSecond(d: Date): string {
  return `${localMinute(d)}:${pad2(d.getSeconds())}`;
}

function tsDate(t: MessageInitShape<typeof TimestampSchema> | undefined): Date | undefined {
  if (!t) return undefined;
  return timestampDate(t as Timestamp);
}

/** pluginState: a state in a word, "unknown" when unspecified. */
export function pluginStateWord(s: PluginState | undefined): string {
  switch (s) {
    case PluginState.DISABLED:
      return "disabled";
    case PluginState.STARTING:
      return "starting";
    case PluginState.RUNNING:
      return "running";
    case PluginState.CRASHED:
      return "crashed";
    case PluginState.STOPPING:
      return "stopping";
    case PluginState.STOPPED:
      return "stopped";
    case PluginState.FAILED:
      return "failed";
  }
  return "unknown";
}

/** enabledMessage. */
export function enabledMessage(p: PluginInit): string {
  let msg = `enabled ${p.name ?? ""} ${p.version ?? ""} (${pluginStateWord(p.state)})`;
  const cmds = p.commands ?? [];
  if (cmds.length > 0) msg += `\ncommands: code-foundry ${cmds.map((c) => (c.name ?? "").replaceAll(".", " ")).join(", code-foundry ")}`;
  return msg;
}

/** permissionSummary. */
export function permissionSummary(p: PermsInit | undefined): string {
  const out: string[] = [];
  if ((p?.commands ?? []).length > 0) out.push(`commands(${(p?.commands ?? []).join(",")})`);
  if ((p?.events ?? []).length > 0) out.push(`events(${(p?.events ?? []).join(",")})`);
  const flags: [boolean | undefined, string][] = [
    [p?.threadStatus, "threadStatus"],
    [p?.sessionEnv, "sessionEnv"],
    [p?.secrets, "secrets"],
    [p?.threads, "threads"],
    [p?.terminals, "terminals"],
    [p?.api, "api"],
    [p?.notifications, "notifications"],
  ];
  for (const [on, name] of flags) if (on) out.push(name);
  return out.length === 0 ? "-" : out.join(" ");
}

/** tildePath: p with the home directory as "~". */
function tildePath(p: string): string {
  if (p === HOME) return "~";
  return p.startsWith(`${HOME}/`) ? `~${p.slice(HOME.length)}` : p;
}

/** formatPlugins: plugin.list's table; with none, where to put one: dir, the plugins folder ("~" for the home). */
export function formatPlugins(ps: PluginInit[], dir: string): string {
  if (ps.length === 0) {
    const clean = dir.replace(/\/+$/, "");
    const where = clean === "" ? "the plugins folder" : `${tildePath(clean)}/<name>`;
    return `no plugins (put one in ${where}, or: code-foundry plugin dev <folder>)`;
  }
  const lines = ["NAME\tVERSION\tSTATE\tPERMISSIONS\tCOMMANDS\tSURFACES\tWAKES\tNOTE"];
  for (const p of ps) {
    let state = pluginStateWord(p.state);
    if (p.devWatch) state += " (dev, watching)";
    else if (p.dev) state += " (dev)";
    let note = "";
    if (p.state === PluginState.CRASHED || p.state === PluginState.FAILED) note = p.lastError ?? "";
    const b = p.devBuild;
    if (p.devWatch && b?.state === PluginDevBuildState.FAILED && note === "") note = `build failed (exit ${String(b.exitCode ?? 0)}): code-foundry plugin logs ${p.name ?? ""}`;
    if (p.disabledReason) note = p.disabledReason;
    else if (!p.enabled && p.needsConsent && note === "") note = `new: code-foundry plugin enable ${p.name ?? ""}`;
    else if (p.state === PluginState.CRASHED && p.nextRestartAt) note = `${note} (restart ${String(p.restarts ?? 0)})`;
    else if (p.updateAvailable && note === "") note = `${p.updateVersion ?? ""} available: code-foundry plugin update ${p.name ?? ""}`;
    else if (p.heldUpdate && note === "") note = `${p.heldUpdate.version ?? ""} needs Code Foundry ${p.heldUpdate.minHostVersion ?? ""} (this is ${p.heldUpdate.hostVersion ?? ""})`;
    else if (note === "") note = p.issues?.[0] ?? "";
    const surfaces = (p.surfaces ?? []).length === 0 ? "-" : (p.surfaces ?? []).map((s) => `${s.id ?? ""}(${s.available ? "on" : s.unknown ? "unknown" : "off"})`).join(" ");
    const wakes = (p.wakes ?? []).length === 0 ? "-" : (p.wakes ?? []).map((w) => w.name ?? "").join(" ");
    lines.push([p.name ?? "", p.version ?? "", state, permissionSummary(p.permissions), String((p.commands ?? []).length), surfaces, wakes, note].join("\t"));
  }
  return tabulate(lines).replace(/\n+$/, "");
}

/** FormatPluginLogLine: "15:04:05.000 <source[ level]> text", the tag padded to 10. */
export function formatPluginLogLine(l: { time?: Timestamp | undefined; source?: string; level?: string; text?: string }): string {
  const d = tsDate(l.time) ?? new Date(0);
  let tag = l.source ?? "";
  if (l.level) tag += ` ${l.level}`;
  const t = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, "0")}`;
  return `${t} ${tag.padEnd(10)} ${l.text ?? ""}`;
}

/** formatPluginLog: plugin.logs' text. */
export function formatPluginLog(res: LogsInit): string {
  let out = "";
  for (const l of res.lines ?? []) out += `${formatPluginLogLine(l as Parameters<typeof formatPluginLogLine>[0])}\n`;
  if ((res.lines ?? []).length === 0) out += "(nothing logged yet)\n";
  return `${out}log file: ${res.path ?? ""}`;
}

/** pluginEnvApplies. */
const PLUGIN_ENV_APPLIES =
  'New threads in scope get this, and new terminal shells in scope get the env and PATH entries too. Running threads and shells keep what they started with; a thread shows "Plugin environment changed" until restarted (thread restart <id>).';

/** formatPluginEnvs: plugin.env's text. */
export function formatPluginEnvs(name: string, envs: EnvInit[]): string {
  if (envs.length === 0) return name ? `plugin ${name} adds nothing to new threads` : "no plugin adds anything to new threads";
  const blocks = envs.map((e) => {
    const lines = [`plugin ${e.plugin ?? ""}`];
    let scope = (e.projects ?? []).length > 0 ? `projects ${(e.projects ?? []).join(", ")}` : "every project";
    if (e.noProject) scope += ", and threads without a project";
    lines.push(`  scope: ${scope}`);
    for (const kv of e.env ?? []) lines.push(`  env ${kv.key ?? ""}`);
    for (const p of e.pathPrepend ?? []) lines.push(`  PATH += ${p}`);
    for (const d of e.addDirs ?? []) lines.push(`  --add-dir ${d}`);
    for (const is of e.issues ?? []) lines.push(`  issue: ${is}`);
    const at = tsDate(e.updatedAt);
    if (at) lines.push(`  pushed: ${localSecond(at)}`);
    return lines.join("\n");
  });
  return [...blocks, PLUGIN_ENV_APPLIES].join("\n\n");
}

/** WakeSourceJSON: one wake source in plugin.wakes --json. */
export interface WakeSourceJson {
  plugin: string;
  displayName: string;
  enabled: boolean;
  state: string;
  target: string;
  name: string;
  title: string;
  description?: string;
  scope: string;
  args: { name: string; type: string; description?: string; required?: boolean; enum?: string[]; default?: string; context?: string }[];
  subscribe: string;
}

/** wakeSourceJSON. */
export function wakeSourceJson(p: PluginInit): WakeSourceJson[] {
  return (p.wakes ?? []).map((w) => {
    const s: WakeSourceJson = {
      plugin: p.name ?? "",
      displayName: p.displayName ?? "",
      enabled: p.enabled ?? false,
      state: pluginStateWord(p.state),
      target: `${p.name ?? ""}/${w.name ?? ""}`,
      name: w.name ?? "",
      title: w.title ?? "",
      ...(w.description ? { description: w.description } : {}),
      scope: w.scope ?? "",
      args: [],
      subscribe: w.subscribeLine ?? "",
    };
    for (const a of w.args ?? []) {
      s.args.push({
        name: a.name ?? "",
        type: a.type ?? "",
        ...(a.description ? { description: a.description } : {}),
        ...(a.required ? { required: true } : {}),
        ...((a.enumValues ?? []).length > 0 ? { enum: [...(a.enumValues ?? [])] } : {}),
        ...(a.defaultValue ? { default: a.defaultValue } : {}),
        ...(a.context ? { context: a.context } : {}),
      });
    }
    return s;
  });
}

const WAKE_CONTEXT_WORDS: Record<string, string> = { thread: "this thread's id", pr: "this thread's pull request", project: "this thread's project" };

/** formatWakeSources: plugin.wakes' text. */
export function formatWakeSources(sources: WakeSourceJson[]): string {
  let out = "";
  sources.forEach((s, i) => {
    if (i > 0) out += "\n";
    out += `${s.target} — ${s.title} (scope ${s.scope})`;
    if (!s.enabled) out += ` [plugin ${s.state}: enable it to subscribe]`;
    out += "\n";
    if (s.description) out += `  ${s.description}\n`;
    for (const a of s.args) {
      const notes: string[] = [];
      let typ = a.type;
      if ((a.enum ?? []).length > 0) typ += ` ${(a.enum ?? []).join("|")}`;
      notes.push(typ);
      if (a.required) notes.push("required");
      const ctx = a.context ? WAKE_CONTEXT_WORDS[a.context] : undefined;
      if (ctx) notes.push(`default ${ctx}`);
      else if (a.default) notes.push(`default ${a.default}`);
      let line = `  --arg ${a.name}=… (${notes.join(", ")})`;
      if (a.description) line += `: ${a.description}`;
      out += `${line}\n`;
    }
    out += `  ${s.subscribe}\n`;
  });
  return out.replace(/\n+$/, "");
}

/** surfaceStateWords. */
export function surfaceStateWords(s: StateInit | undefined): string {
  const phase: Record<number, string> = {
    [SurfacePhase.UNSPECIFIED]: "unspecified",
    [SurfacePhase.OPENING]: "opening",
    [SurfacePhase.LIVE]: "live",
    [SurfacePhase.NOT_RESPONDING]: "not responding",
    [SurfacePhase.PLUGIN_DOWN]: "plugin down",
    [SurfacePhase.FAILED]: "failed",
  };
  let w = phase[s?.phase ?? SurfacePhase.UNSPECIFIED] ?? "unspecified";
  if (s?.message) w += `: ${s.message}`;
  return w;
}

/** json.Indent(…, "", "  ") of a compact JSON text, as Go writes it. */
function indentJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/** FormatSurface: plugin.surface's text. */
export function formatSurface(res: SurfaceInit): string {
  const st = res.state;
  let out = `instance ${st?.instance ?? ""}: ${surfaceStateWords(st)}\n`;
  const v = res.view;
  if (!v) return `${out}(no view yet)`;
  out += `view version ${String(v.version ?? 0)}`;
  if (v.hostRendered) out += " (made by Code Foundry: the plugin's view was invalid)";
  out += ":\n";
  out += indentJson(v.viewJson ?? "");
  const els = res.elements ?? [];
  if (els.length > 0) {
    out += "\nelements:\n";
    const lines = ["  KEY\tKIND\tACTION\tLABEL\tFORM\tNODE"];
    for (const el of els) {
      let action = el.action ?? "";
      const args = el.args ?? {};
      for (const k of Object.keys(args).sort()) action += ` ${k}=${args[k] ?? ""}`;
      lines.push(`  ${el.key ?? ""}\t${el.kind ?? ""}\t${action}\t${el.label ?? ""}\t${el.form ?? ""}\t${el.node ?? ""}`);
    }
    out += tabulate(lines);
  }
  return out.replace(/\n+$/, "");
}

/** ThreadsWords: "its N thread(s)". */
export function threadsWords(n: number): string {
  return n === 1 ? "its 1 thread" : `its ${String(n)} threads`;
}

/** uninstallConfirm. */
export function uninstallConfirm(name: string, purge: boolean, n: number): string {
  if (purge && n > 0) return `Uninstall plugin ${name}? It removes ${threadsWords(n)} and deletes its data, its secrets in the Keychain, its logs and the consent given.`;
  if (purge) return `Uninstall plugin ${name} and delete its data, its secrets in the Keychain, its logs and the consent given?`;
  if (n > 0) return `Uninstall plugin ${name}? It removes ${threadsWords(n)}; its data, secrets and consent stay (--purge deletes them).`;
  return `Uninstall plugin ${name}? Its data, secrets and consent stay (--purge deletes them).`;
}

/** installedMessage. */
export function installedMessage(r: InstallInit, enable: boolean): string {
  const p = r.plugin ?? {};
  const lines: string[] = [];
  if (!r.changed) lines.push(`${p.name ?? ""} ${r.version ?? ""} is installed already (--force reinstalls it)`);
  else if (r.kind === "path") lines.push(`linked ${r.source ?? ""} as dev plugin ${p.name ?? ""} ${r.version ?? ""}`);
  else if (r.previousVersion) lines.push(`updated ${p.name ?? ""} ${r.previousVersion} → ${r.version ?? ""} from ${r.source ?? ""}`);
  else lines.push(`installed ${p.name ?? ""} ${r.version ?? ""} from ${r.source ?? ""}`);
  for (const w of r.warnings ?? []) lines.push(`warning: ${w}`);
  if (enable && r.needsConsent) lines.push(`not enabled: it needs your consent\n${r.consentText ?? ""}`);
  else if (enable || p.enabled) lines.push(enabledMessage(p));
  else if (p.disabledReason) lines.push(`disabled: ${p.disabledReason}`);
  else lines.push(`disabled until you enable it: code-foundry plugin enable ${p.name ?? ""} (lists its permissions)`);
  return lines.join("\n");
}

/** formatUpdates: plugin.update's text. */
export function formatUpdates(ups: UpdateInit[], check: boolean): string {
  const offers = ups.filter((u) => !u.needsHost && !u.installedFrom);
  const held = ups.filter((u) => u.needsHost);
  const others = ups.filter((u) => !u.needsHost && u.installedFrom);
  const lines: string[] = [];
  if (offers.length === 0) lines.push("every plugin is up to date");
  else if (check) {
    const t = ["NAME\tINSTALLED\tAVAILABLE\tREGISTRY", ...offers.map((u) => `${u.name ?? ""}\t${u.currentVersion ?? ""}\t${u.version ?? ""}\t${u.registry ?? ""}`)];
    lines.push(`${tabulate(t)}\ninstall with: code-foundry plugin update [<name>]`);
  } else {
    for (const u of offers) {
      if (u.error) lines.push(`${u.name ?? ""}: update to ${u.version ?? ""} failed: ${u.error}`);
      else if (!u.updated) lines.push(`${u.name ?? ""} ${u.version ?? ""} is installed already`);
      else {
        let l = `updated ${u.name ?? ""} ${u.currentVersion ?? ""} → ${u.version ?? ""}`;
        if (u.disabledReason) l += `; disabled: ${u.disabledReason} (code-foundry plugin enable ${u.name ?? ""})`;
        lines.push(l);
      }
    }
  }
  for (const u of held) lines.push(`not offered: ${u.name ?? ""} ${u.version ?? ""} needs Code Foundry ${u.needsHost ?? ""} or newer; this is ${u.hostVersion ?? ""} (update Code Foundry first: code-foundry update)`);
  for (const u of others)
    lines.push(
      `not offered: ${u.name ?? ""} ${u.version ?? ""} from ${u.registry ?? ""} (installed from ${u.installedFrom ?? ""}; \`code-foundry plugin install ${u.name ?? ""} --force\` switches to it, deleting its secrets, data and consent)`,
    );
  return lines.join("\n");
}

/** truncateRunes: at most n characters, "…" when cut. */
function truncateRunes(s: string, n: number): string {
  const r = Array.from(s);
  return r.length <= n ? s : `${r.slice(0, n - 1).join("")}…`;
}

/** formatBrowse: plugin.browse's text. */
export function formatBrowse(r: BrowseInit): string {
  const entries = r.entries ?? [];
  const regs = r.registries ?? [];
  if (regs.length === 0 && entries.length === 0) return "no plugin registry is configured; add one in Settings → Plugins → Registries";
  let out = "";
  if (entries.length === 0) out += "no plugins in the registries\n";
  else {
    const lines = ["NAME\tVERSION\tINSTALLED\tPERMISSIONS\tDESCRIPTION"];
    for (const e of entries) {
      let inst = "-";
      if (e.installed) {
        const rel = e.relation === PluginIndexRelation.DEV ? " (dev)" : e.relation === PluginIndexRelation.UPDATE ? " (update)" : e.relation === PluginIndexRelation.OTHER_SOURCE ? ` (installed from ${e.installedFrom ?? ""})` : "";
        inst = (e.installed.version ?? "") + rel;
      }
      let version = e.version ?? "";
      if (!e.available) version += ` (no ${r.platform ?? ""} build)`;
      if (e.needsHost) version += ` (needs Code Foundry ${e.needsHost.minHostVersion ?? ""})`;
      lines.push(`${e.name ?? ""}\t${version}\t${inst}\t${permissionSummary(e.permissions)}\t${truncateRunes(e.description ?? "", 60)}`);
    }
    out += `${tabulate(lines)
      .split("\n")
      .map((l) => l.replace(/ +$/, ""))
      .join("\n")}\n`;
  }
  for (const reg of regs) {
    let line = `registry ${reg.url ?? ""}: ${String(reg.plugins ?? 0)} plugin(s)`;
    const at = tsDate(reg.fetchedAt);
    if (at) {
      line += `, fetched ${localMinute(at)}`;
      if (reg.cached) line += " (cached)";
    }
    if (reg.error) line += `\n  error: ${reg.error}`;
    for (const is of reg.issues ?? []) line += `\n  issue: ${is}`;
    out += `${line}\n`;
  }
  return out.replace(/\n+$/, "");
}

/** formatPluginTerminals: plugin.terminals' text. */
export function formatPluginTerminals(name: string, terms: TerminalInit[]): string {
  if (terms.length === 0) return `plugin ${name} has no terminals`;
  const lines = ["ID\tSTATE\tTITLE\tPROGRAM\tCWD"];
  for (const t of terms) {
    const state = t.state === TerminalState.EXITED ? `exited (${String(t.exitCode ?? 0)})` : "running";
    const argv0 = t.argv?.[0];
    const prog = argv0 ? (argv0.split("/").pop() ?? argv0) : "-";
    lines.push(`${t.id ?? ""}\t${state}\t${t.labels?.title || t.title || "-"}\t${prog}\t${t.cwd ?? ""}`);
  }
  return tabulate(lines);
}

/** age: how long ago, in one unit ("now", "42s", "5m", "3h", "2d"). */
function age(t: Date | undefined, now: Date): string {
  if (!t || t.getTime() <= 0) return "-";
  const s = (now.getTime() - t.getTime()) / 1000;
  if (s < 1) return "now";
  if (s < 60) return `${String(Math.floor(s))}s`;
  if (s < 3600) return `${String(Math.floor(s / 60))}m`;
  if (s < 48 * 3600) return `${String(Math.floor(s / 3600))}h`;
  return `${String(Math.floor(s / 86400))}d`;
}

/** threadStatusWord (without the waiting words, which no plugin thread here has). */
function threadStatusWord(s: ThreadInit): string {
  let w: string;
  switch (s.status) {
    case ThreadStatus.BUSY:
      return "busy";
    case ThreadStatus.IDLE:
      return "idle";
    case ThreadStatus.NEEDS_ATTENTION:
      w = "attention";
      break;
    case ThreadStatus.ERROR:
      w = "error";
      break;
    default:
      return s.state === ThreadState.DISCONNECTED ? "not started" : "starting";
  }
  return s.statusReason ? `${w} (${s.statusReason})` : w;
}

/** formatThreadList for an owner's threads (plugin.threads): id, status, name, place, age, marks, owner. */
export function formatOwnedThreads(threads: ThreadInit[], place: (t: ThreadInit) => string, now = new Date()): string {
  if (threads.length === 0) return "no threads";
  const lines = threads.map((s) => {
    let line = `${s.id ?? ""}\t${threadStatusWord(s)}\t${s.name || "(unnamed)"}\t${place(s)}\t${age(tsDate(s.lastActivityAt ?? s.createdAt), now)}`;
    const marks: string[] = [];
    if (s.transcriptMissing) marks.push("transcript deleted");
    if (s.archivedAt) marks.push("archived");
    if (s.snoozedUntil) marks.push("snoozed");
    if (s.savedAt) marks.push(s.autoSavedAfter ? "saved automatically" : "saved");
    if (s.kind === ThreadKind.RESIDENT) marks.push(`resident ${s.residentName ?? ""}`);
    if (marks.length > 0) line += `  [${marks.join(", ")}]`;
    if (s.owner) line += `  (${s.owner})`;
    return line;
  });
  return tabulate(lines);
}

/**
 * A plugin's wake sources as the daemon serves them (internal/store/plugin wakes.go):
 * ResolveWake checks a new subscription's target and args and fills the defaults,
 * DescribeWake names a target for listings, and hello's tick source
 * (plugins/examples/hello/wakes.go) runs a loop per `every` while hello runs, each tick a
 * fire that wakes the subscriptions with that every.
 */
import { CommandError } from "./errors";
import { goQuote } from "./invoke";
import type { Manifest, ManifestArg } from "./pluginManifests";
import { parseGoDuration } from "./areas/conversation/messages";

const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const WAKE_NAME = /^[a-z0-9-]{1,64}$/;
const PR_REF = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#([1-9][0-9]*)$/;
const PR_URL = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/([1-9][0-9]*)\/?$/;
const PR_NUM = /^#?([1-9][0-9]*)$/;
/** MaxWakeArgLen. */
const MAX_ARG = 512;

/** A plugin as the wake checks read it. */
export interface WakePlugin {
  name: string;
  enabled: boolean;
  display: string;
  state: string;
  manifest: Manifest;
}

/** What a subscriber's context args take: its id, project and first pull request ("owner/name#123"), and the repository a bare number names. */
export interface WakeContext {
  thread: string;
  project: string;
  pr: string;
  repo: string;
}

/** WakeArgSpec.Check. */
function checkArg(a: ManifestArg, v: string): string {
  if (v === "") return "empty value";
  if (new TextEncoder().encode(v).length > MAX_ARG) return `longer than ${String(MAX_ARG)} bytes`;
  if (/[\n\r]/.test(v)) return "more than one line";
  switch (a.type ?? "string") {
    case "duration": {
      const ms = parseGoDuration(v);
      return ms === undefined || ms <= 0 ? `want a duration over zero (10s, 1m30s), got ${goQuote(v)}` : "";
    }
    case "bool":
      return ["1", "t", "T", "TRUE", "true", "True", "0", "f", "F", "FALSE", "false", "False"].includes(v) ? "" : `want true or false, got ${goQuote(v)}`;
    case "int":
      return /^[+-]?\d+$/.test(v) ? "" : `want an integer, got ${goQuote(v)}`;
    case "enum":
      return (a.enum ?? []).includes(v) ? "" : `want one of ${(a.enum ?? []).join(", ")}, got ${goQuote(v)}`;
    case "path":
      return v === "~" || v.startsWith("~/") || v.startsWith("/") ? "" : `want an absolute path or one under ~/, got ${goQuote(v)}`;
  }
  return "";
}

/** normalizePR. */
function normalizePR(v: string, repo: string): [string, string] {
  let m = PR_REF.exec(v) ?? PR_URL.exec(v);
  if (m) return [`${(m[1] ?? "").toLowerCase()}#${m[2] ?? ""}`, ""];
  m = PR_NUM.exec(v);
  if (m) {
    if (repo === "") return ["", `${goQuote(v)} has no repository and the thread's project is not on GitHub: give owner/name#${m[1] ?? ""}`];
    return [`${repo}#${m[1] ?? ""}`, ""];
  }
  return ["", `${goQuote(v)} is not a pull request (owner/name#123, #123 or its URL)`];
}

function missingWhy(context: string | undefined): string {
  if (context === "pr") return " (the thread has no pull request: give --arg <name>=owner/name#123)";
  if (context === "project") return " (the thread has no project)";
  return " (give --arg <name>=<value>)";
}

/**
 * ResolveWake: the args to keep for a subscription to target "<plugin>/<source>": each
 * given one checked, then each not given filled from the subscriber's context or its
 * default; a required one left without a value is refused. The plugin must be enabled.
 */
export function resolveWake(p: WakePlugin | undefined, plugin: string, source: string, args: Record<string, string>, ctx: WakeContext): Record<string, string> {
  const target = `${plugin}/${source}`;
  if (!NAME.test(plugin) || !WAKE_NAME.test(source)) {
    const bad = !NAME.test(plugin) ? `${goQuote(plugin)} is not a plugin name` : `${goQuote(source)} is not a wake source name`;
    throw new CommandError("invalid", `invalid argument: ${bad} (code-foundry plugin wakes lists the wake sources)`);
  }
  if (!p) throw new CommandError("notfound", `not found: no plugin ${goQuote(plugin)} (code-foundry plugin list)`);
  if (!p.enabled) throw new CommandError("unavailable", `failed precondition: plugin ${plugin} is disabled; enable it to subscribe to its wake sources`);
  const spec = p.manifest.wakes.find((w) => w.name === source);
  if (!spec) {
    const names = p.manifest.wakes.map((w) => w.name);
    const has = names.length > 0 ? `it has ${names.join(", ")}` : "it declares none";
    throw new CommandError("notfound", `not found: plugin ${plugin} has no wake source ${goQuote(source)} (${has}; code-foundry plugin wakes ${plugin})`);
  }
  const out: Record<string, string> = {};
  const problems: string[] = [];
  const missing: string[] = [];
  for (const [name, raw] of Object.entries(args)) {
    const a = (spec.args ?? []).find((x) => x.name === name);
    if (!a) {
      problems.push(`${target} has no arg ${goQuote(name)}`);
      continue;
    }
    let v = raw.trim();
    if (a.context === "pr") {
      const [nv, err] = normalizePR(v, ctx.repo);
      if (err) {
        problems.push(`${name}: ${err}`);
        continue;
      }
      v = nv;
    }
    const err = checkArg(a, v);
    if (err) {
      problems.push(`${name}: ${err}`);
      continue;
    }
    out[name] = v;
  }
  for (const a of spec.args ?? []) {
    if (a.name in args) continue;
    const v = (a.context === "thread" ? ctx.thread : a.context === "project" ? ctx.project : a.context === "pr" ? ctx.pr : "") || (a.default ?? "");
    if (v !== "") out[a.name] = v;
    else if (a.required) missing.push(a.name + missingWhy(a.context));
  }
  problems.sort();
  if (missing.length > 0) problems.push(`${target} needs ${missing.join(", ")}`);
  if (problems.length > 0) throw new CommandError("invalid", `invalid argument: ${problems.join("; ")}`);
  return out;
}

/** DescribeWake: a target's name ("Hello: Tick") and its plugin's state for listings. */
export function describeWake(p: WakePlugin | undefined, target: string): [string, string] {
  const i = target.indexOf("/");
  if (i < 0) return [target, "gone"];
  if (!p) return [target, "plugin gone"];
  const source = target.slice(i + 1);
  const w = p.manifest.wakes.find((x) => x.name === source);
  if (!w) return [`${p.display}: ${source}`, "source gone"];
  return [`${p.display}: ${w.title}`, p.state];
}

/** hello's tick every default. */
const TICK_DEFAULT = "10s";

/**
 * hello's ticker: the subscriptions to tick the host sent it (by id, their every), a loop
 * per every while hello runs, and the ticks fired per every.
 */
export class HelloTicker {
  private readonly subs = new Map<string, string>();
  private readonly loops = new Map<string, ReturnType<typeof setInterval>>();
  private readonly n = new Map<string, number>();

  constructor(
    private readonly fire: (every: string, n: number) => void,
    private readonly running: () => boolean,
  ) {}

  /** wake/subscribed (a running hello) or WakeChanged: a subscription to tick came or went. */
  changed(id: string, args: Record<string, string>, added: boolean): void {
    if (!added) {
      const every = this.subs.get(id);
      this.subs.delete(id);
      if (every !== undefined && ![...this.subs.values()].includes(every)) this.stopLoop(every);
      return;
    }
    const every = args.every || TICK_DEFAULT;
    const ms = parseGoDuration(every);
    if (ms === undefined || ms <= 0) return; // "tick: bad every"
    this.subs.set(id, every);
    if (this.running()) this.startLoop(every, ms);
  }

  /** hello started (the host replays every subscription) or stopped (its loops end). */
  setRunning(running: boolean): void {
    if (!running) {
      for (const every of [...this.loops.keys()]) this.stopLoop(every);
      return;
    }
    for (const every of new Set(this.subs.values())) this.startLoop(every, parseGoDuration(every) ?? 0);
  }

  /** How many subscriptions the host replays to a starting hello. */
  get size(): number {
    return this.subs.size;
  }

  /** The every values with a subscription, sorted. */
  armed(): string[] {
    return [...new Set(this.subs.values())].sort();
  }

  /** The next tick's count for every. */
  next(every: string): number {
    const n = (this.n.get(every) ?? 0) + 1;
    this.n.set(every, n);
    return n;
  }

  private startLoop(every: string, ms: number): void {
    if (this.loops.has(every) || ms <= 0) return;
    this.loops.set(
      every,
      setInterval(() => {
        this.fire(every, this.next(every));
      }, ms),
    );
  }

  private stopLoop(every: string): void {
    const t = this.loops.get(every);
    if (t !== undefined) clearInterval(t);
    this.loops.delete(every);
  }
}

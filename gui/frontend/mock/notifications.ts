/**
 * The bell's notifications in the mock daemon (docs/notes/notifications-1-store.md,
 * notifications-3-bell.md): NotificationService.List, the EventService notification source (the
 * whole snapshot per change with arrived and updated ids) and the notification.* commands the GUI
 * runs (dismiss, snooze, act, seen, clear), plus post, list and withdraw for the CLI's shape. Simplified
 * from internal/store/notification: one per source and key, a changed post of a shown one is an
 * update in place, a dismissed or resolved one comes back only with changed content, snooze ends
 * on a one-second tick. Seen as the daemon keeps it (docs/notes/notification-seen.md): an arrival
 * is unseen, an update in place keeps it, act and notification.seen see it; a quiet post or seed
 * (no arrival: what was there before the GUI connected) is seen unless seen=0 says otherwise.
 * Empty after a reset, so the bell is quiet unless a test posts.
 *
 * Controls (mock/server.ts):
 *   POST /__mock/notifications/post?title=…[&body=…&level=info|warning|error&ts=1&thread=s-4&seen=1
 *        &source=hello|command|…&key=…&action=Label|kind[|arg][|resolves]…]   (a post: an arrival,
 *        or an update of the same source and key; kind is command, send (arg: the text, to thread),
 *        start (arg: the prompt) or open (arg: the URL); resolves 0|1 overrides the kind's default)
 *   POST /__mock/notifications/withdraw?key=…[&source=…]   (the source takes it back)
 *   POST /__mock/notifications/seed[?quiet=1&seen=0|1]   (the sketch's five, one time-sensitive and
 *        two naming s-4, and one snoozed; quiet: as a snapshot, no arrivals, so nothing toasts;
 *        seen: whether they are seen, by default as quiet says)
 *   POST /__mock/notifications/plugin-health?name=hello&display=Hello&state=failed|off|running[&reason=…]
 *        (the daemon's source "plugins", internal/daemon/plugin_health.go: failed posts the error
 *        card with Restart and Open plugins, off the warning one the daemon posts when it turned
 *        the plugin off, running withdraws it)
 *   POST /__mock/notifications/github[?quiet=1&seen=0|1]   (the daemon's four GitHub cards: review again,
 *        review requested, changes requested naming s-4, a merge conflict; Open PR runs
 *        view.open.pr --repo-slug --number --focus, the pull request's tab of no thread)
 *   POST /__mock/notifications/act-fail?message=…   (the next notification.act fails with it; empty: none)
 *   GET  /__mock/notifications                  ({ notifications, calls }: every one with its state)
 */
import { createHash } from "node:crypto";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { ArgType, type UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { NotificationLevel, NotificationStatus, type NotificationActionSchema, type NotificationEventSchema, type NotificationSnapshotSchema } from "../src/gen/codefoundry/v1/notification_pb";
import { CommandError } from "./errors";
import type { InvokeOut } from "./gitops";
import { verb, type CommandEntry } from "./command";
import { goJSON } from "./goJson";
import { confirmedIn, goQuote } from "./invoke";
import { formatSnoozeTime, parseSnoozeUntil, rfc3339 } from "./snoozeTime";
import type { SkillCommand } from "./skills";

/** The daemon's own source for plugins that stopped (internal/daemon/plugin_health.go). */
const PLUGINS_SOURCE = "plugins";

/** The daemon's own source for the GitHub poll's cards (internal/daemon/github_notifications_rules.go). */
const GITHUB_SOURCE = "github";

/** The daemon's own notices about the app itself (internal/daemon/default_change.go). */
export const APP_SOURCE = "app";

/** notification.SourceCommand: what notification.post posts as. */
export const COMMAND_SOURCE = "command";

/**
 * The host sources whose command actions name a registry verb themselves (internal/command
 * verbSources): plugin health, GitHub, the app's notices and auto-tidy's.
 */
const VERB_SOURCES = [PLUGINS_SOURCE, GITHUB_SOURCE, APP_SOURCE, "threads"];

export type NotificationEventInit = MessageInitShape<typeof NotificationEventSchema>;
type SnapshotInit = MessageInitShape<typeof NotificationSnapshotSchema>;
type ActionInit = MessageInitShape<typeof NotificationActionSchema>;

type Level = "info" | "warning" | "error";
type State = "active" | "dismissed" | "withdrawn" | "resolved";
type Status = "shown" | "snoozed" | "scheduled" | "dismissed" | "withdrawn" | "resolved";
type Outcome = "posted" | "scheduled" | "updated" | "unchanged";

interface Action {
  label: string;
  kind: "command" | "send" | "start" | "open";
  /** The command's name, the send's text, the start's prompt, the URL. */
  arg: string;
  /** A command action's args. */
  args?: Record<string, string>;
  /** A send's thread (the notification's when unset), a start's project. */
  threadId?: string;
  projectId?: string;
  resolves: boolean;
}

interface Note {
  id: string;
  source: string;
  key: string;
  level: Level;
  timeSensitive: boolean;
  title: string;
  body: string;
  threadId: string;
  actions: Action[];
  state: State;
  /** When a scheduled one is shown; null for none. */
  showAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  /** null while scheduled. */
  arrivedAt: Date | null;
  snoozedUntil: Date | null;
  seen: boolean;
}

const LEVELS: Record<Level, NotificationLevel> = { info: NotificationLevel.INFO, warning: NotificationLevel.WARNING, error: NotificationLevel.ERROR };
const STATUSES: Record<Status, NotificationStatus> = {
  shown: NotificationStatus.SHOWN,
  snoozed: NotificationStatus.SNOOZED,
  scheduled: NotificationStatus.SCHEDULED,
  dismissed: NotificationStatus.DISMISSED,
  withdrawn: NotificationStatus.WITHDRAWN,
  resolved: NotificationStatus.RESOLVED,
};
const MINUTE = 60_000;

/** The store's caps (validate.go), in characters. */
const MAX = { source: 64, key: 200, title: 120, body: 1000, actions: 3, label: 32, text: 10000, url: 2048, command: 100, args: 16, argName: 64, argValue: 1000, projectRef: 200 };

/** MaxActivePerSource. */
const MAX_ACTIVE_PER_SOURCE = 100;

/** A store error, worded as the daemon's err.Error() (notification.ErrNotFound and the rest). */
export class NoteError extends Error {
  constructor(
    readonly kind: "invalid" | "notfound" | "precondition" | "full",
    message: string,
  ) {
    super(message);
  }
}

const invalid = (msg: string) => new NoteError("invalid", `invalid argument: ${msg}`);

/** notificationErr: the store's errors as the commands report them, a bad argument on arg. */
export function notificationErr(err: unknown, arg: string): unknown {
  if (!(err instanceof NoteError)) return err;
  switch (err.kind) {
    case "invalid":
      return new CommandError("invalid", arg ? err.message.replace(/^invalid argument: /, "") : err.message);
    case "notfound":
      return new CommandError("notfound", err.message);
    default:
      return new CommandError("unavailable", err.message, true);
  }
}

const isControl = (c: number) => c < 0x20 || c === 0x7f || (c >= 0x80 && c < 0xa0);

/** oneLine: trimmed, at most max characters, no control character. */
function oneLine(name: string, s: string, max: number): string {
  const t = s.trim();
  const n = Array.from(t).length;
  if (n > max) throw invalid(`${name} is ${String(n)} characters; at most ${String(max)}`);
  if (Array.from(t).some((ch) => isControl(ch.codePointAt(0) ?? 0))) throw invalid(`${name} must be one line`);
  return t;
}

/** text: trimmed (CRLF as LF), at most max characters, no control character but a line break or a tab. */
function text(name: string, s: string, max: number): string {
  const t = s.replaceAll("\r\n", "\n").trim();
  const n = Array.from(t).length;
  if (n > max) throw invalid(`${name} is ${String(n)} characters; at most ${String(max)}`);
  if (Array.from(t).some((ch) => ch !== "\n" && ch !== "\t" && isControl(ch.codePointAt(0) ?? 0))) throw invalid(`${name} holds a control character`);
  return t;
}

/** DerivedKey: the key of a post without one, from its title, body and thread. */
function derivedKey(title: string, body: string, threadId: string): string {
  return `auto:${createHash("sha256").update(`${title}\u0000${body}\u0000${threadId}`).digest("hex").slice(0, 16)}`;
}

function content(n: Pick<Note, "level" | "timeSensitive" | "title" | "body" | "threadId" | "actions" | "showAt">): string {
  return JSON.stringify([n.level, n.timeSensitive, n.title, n.body, n.threadId, n.actions, n.showAt?.getTime() ?? 0]);
}

function status(n: Note): Status {
  if (n.state !== "active") return n.state;
  if (n.snoozedUntil) return "snoozed";
  if (!n.arrivedAt) return "scheduled";
  return "shown";
}

/** When a snoozed or scheduled one is shown. */
function comesBack(n: Note): number {
  return (n.snoozedUntil ?? n.showAt)?.getTime() ?? 0;
}

/** notificationTime: RFC 3339 in UTC to the millisecond, "" for none. */
function noteTime(t: Date | null): string {
  return t ? t.toISOString() : "";
}

export type MockNotificationAction = Action;

export interface PostInput {
  source?: string;
  key?: string;
  level?: Level;
  timeSensitive?: boolean;
  title: string;
  body?: string;
  threadId?: string;
  actions?: Action[];
  showAt?: Date;
}

/** seed and github's seen=0|1; undefined: as quiet says. */
function seenParam(q: URLSearchParams): boolean | undefined {
  const v = q.get("seen");
  return v === null ? undefined : v === "1";
}

/** text/tabwriter with padding 2, as notification.list prints its table: every column but the last padded. */
function table(rows: string[][]): string {
  const widths: number[] = [];
  for (const r of rows) r.slice(0, -1).forEach((c, i) => (widths[i] = Math.max(widths[i] ?? 0, Array.from(c).length)));
  return rows.map((r) => r.map((c, i) => (i < r.length - 1 ? c + " ".repeat((widths[i] ?? 0) - Array.from(c).length + 2) : c)).join("")).join("\n");
}

export class MockNotifications {
  private notes: Note[] = [];
  private version = 1;
  private nextId = 1;
  private actFail = "";
  readonly calls: string[] = [];

  constructor(
    private readonly deps: {
      publish: (ev: NotificationEventInit) => void;
      hasThread: (id: string) => boolean;
      /** Runs a registry verb as notification.act does: with the caller's view and origin and nothing else of its context. */
      invoke?: (name: string, args: Record<string, string>, ctx: UiContext, confirmed: boolean) => string | Promise<InvokeOut>;
      /** Whether a thread's own tab is open in the space the window shows (thread.look skips it); false when unknown. */
      onScreen?: (threadId: string) => boolean;
    },
  ) {
    setInterval(() => {
      this.tick();
    }, 1000).unref();
  }

  reset(): void {
    this.notes = [];
    this.calls.length = 0;
    this.actFail = "";
    this.changed([], []);
  }

  private msg(n: Note) {
    return {
      id: n.id,
      source: n.source,
      key: n.key,
      level: LEVELS[n.level],
      timeSensitive: n.timeSensitive,
      title: n.title,
      body: n.body,
      threadId: n.threadId,
      actions: n.actions.map((a): ActionInit => {
        const base = { label: a.label, resolves: a.resolves };
        switch (a.kind) {
          case "command":
            return { ...base, kind: { case: "command", value: { command: a.arg, args: { ...a.args } } } };
          case "send":
            return { ...base, kind: { case: "send", value: { threadId: a.threadId ?? n.threadId, text: a.arg } } };
          case "start":
            return { ...base, kind: { case: "start", value: { prompt: a.arg, projectId: a.projectId ?? "" } } };
          case "open":
            return { ...base, kind: { case: "open", value: { url: a.arg } } };
        }
      }),
      status: STATUSES[status(n)],
      ...(n.showAt ? { showAt: timestampFromDate(n.showAt) } : {}),
      createdAt: timestampFromDate(n.createdAt),
      updatedAt: timestampFromDate(n.updatedAt),
      ...(n.arrivedAt ? { arrivedAt: timestampFromDate(n.arrivedAt) } : {}),
      ...(n.snoozedUntil ? { snoozedUntil: timestampFromDate(n.snoozedUntil) } : {}),
      seen: n.seen,
    };
  }

  /** NotificationView: a notification in the notification.* commands' JSON. */
  private view(n: Note): Record<string, unknown> {
    return {
      id: n.id,
      source: n.source,
      key: n.key,
      level: n.level,
      time_sensitive: n.timeSensitive,
      title: n.title,
      body: n.body,
      thread_id: n.threadId,
      actions: n.actions.map((a) => this.actionView(n, a)),
      status: status(n),
      show_at: noteTime(n.showAt),
      created_at: noteTime(n.createdAt),
      updated_at: noteTime(n.updatedAt),
      arrived_at: noteTime(n.arrivedAt),
      snoozed_until: noteTime(n.snoozedUntil),
      seen: n.seen,
    };
  }

  private actionView(n: Note, a: Action): Record<string, unknown> {
    const v: Record<string, unknown> = { label: a.label, kind: a.kind, resolves: a.resolves };
    if (a.kind === "command") {
      v.command = a.arg;
      if (a.args && Object.keys(a.args).length) v.args = Object.fromEntries(Object.entries(a.args).sort(([x], [y]) => (x < y ? -1 : 1)));
    }
    if (a.kind === "send") {
      v.thread_id = a.threadId ?? n.threadId;
      v.text = a.arg;
    }
    if (a.kind === "start") {
      v.prompt = a.arg;
      if (a.projectId) v.project_id = a.projectId;
    }
    if (a.kind === "open") v.url = a.arg;
    return v;
  }

  /** The daemon's order: shown first (time-sensitive, then the newest arrival), then snoozed and scheduled by when they come back. */
  private active(): Note[] {
    const live = this.notes.filter((n) => n.state === "active");
    const byId = (a: Note, b: Note) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const shown = live.filter((n) => status(n) === "shown").sort((a, b) => Number(b.timeSensitive) - Number(a.timeSensitive) || (b.arrivedAt?.getTime() ?? 0) - (a.arrivedAt?.getTime() ?? 0) || byId(a, b));
    const later = live.filter((n) => status(n) !== "shown").sort((a, b) => comesBack(a) - comesBack(b) || byId(a, b));
    return [...shown, ...later];
  }

  /** Store.List: the active ones, and with closed the closed ones after them, the last changed first. */
  list(closed: boolean): Note[] {
    const out = this.active();
    if (!closed) return out;
    const shut = this.notes.filter((n) => n.state !== "active").sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || (a.id < b.id ? -1 : 1));
    return [...out, ...shut];
  }

  /** Every id, closed ones too (the notification id lister). */
  ids(): string[] {
    return this.list(true).map((n) => n.id);
  }

  snapshot(): SnapshotInit {
    const active = this.active();
    const shown = active.filter((n) => status(n) === "shown");
    return {
      notifications: active.map((n) => this.msg(n)),
      timeSensitive: shown.filter((n) => n.timeSensitive).length,
      unseen: shown.filter((n) => !n.seen).length,
      version: BigInt(this.version),
    };
  }

  /** NotificationService.List: the snapshot, and the closed ones on request. */
  listResponse(includeClosed: boolean) {
    return { snapshot: this.snapshot(), closed: includeClosed ? this.list(true).filter((n) => n.state !== "active").map((n) => this.msg(n)) : [] };
  }

  /** A connect's event: the snapshot, no arrivals. */
  event(): NotificationEventInit {
    return { snapshot: this.snapshot() };
  }

  json(): { notifications: (Note & { status: string })[]; calls: string[] } {
    return { notifications: this.notes.map((n) => ({ ...n, status: status(n) })), calls: this.calls };
  }

  private changed(arrived: string[], updated: string[]): void {
    this.version++;
    this.deps.publish({ snapshot: this.snapshot(), arrivedIds: arrived, updatedIds: updated });
  }

  /** Tick: snoozed ones whose time came, and scheduled ones whose show_at did, arrive. */
  private tick(): void {
    const now = Date.now();
    const woke = this.notes.filter((n) => {
      if (n.state !== "active") return false;
      if (n.snoozedUntil) return n.snoozedUntil.getTime() <= now;
      return !n.arrivedAt && (n.showAt?.getTime() ?? 0) <= now;
    });
    if (woke.length === 0) return;
    for (const n of woke) {
      n.snoozedUntil = null;
      n.arrivedAt = new Date(now);
      n.seen = false;
    }
    this.changed(woke.map((n) => n.id), []);
  }

  /** normalize: the post checked, its key derived when it has none. */
  private normalize(p: PostInput): Pick<Note, "source" | "key" | "level" | "timeSensitive" | "title" | "body" | "threadId" | "actions" | "showAt"> {
    const source = oneLine("source", p.source ?? COMMAND_SOURCE, MAX.source);
    if (source === "" || !/^[a-z0-9][a-z0-9_-]*$/.test(source)) throw invalid(`source ${goQuote(p.source ?? "")} must be a plugin's name or ${goQuote(COMMAND_SOURCE)}`);
    const level = p.level ?? "info";
    if (!["info", "warning", "error"].includes(level)) throw invalid(`level ${goQuote(level)} is not one of info, warning, error`);
    const title = oneLine("title", p.title, MAX.title);
    if (title === "") throw invalid("a notification needs a title");
    const body = text("body", p.body ?? "", MAX.body);
    const threadId = (p.threadId ?? "").trim();
    if (threadId && !this.deps.hasThread(threadId)) throw new NoteError("notfound", `not found: there is no thread ${threadId}`);
    const specs = p.actions ?? [];
    if (specs.length > MAX.actions) throw invalid(`${String(specs.length)} actions; at most ${String(MAX.actions)}`);
    const actions = specs.map((spec, i) => {
      try {
        return this.normalizeAction(source, spec);
      } catch (err) {
        if (err instanceof NoteError) throw new NoteError(err.kind, `action ${String(i + 1)}: ${err.message}`);
        throw err;
      }
    });
    let key = oneLine("key", p.key ?? "", MAX.key);
    if (key === "") key = derivedKey(title, body, threadId);
    else if (key.startsWith("auto:")) throw invalid(`key ${goQuote(key)}: keys starting with "auto:" are the host's`);
    return { source, key, level, timeSensitive: p.timeSensitive ?? false, title, body, threadId, actions, showAt: p.showAt ? new Date(Math.floor(p.showAt.getTime())) : null };
  }

  private normalizeAction(source: string, spec: Action): Action {
    const label = oneLine("label", spec.label, MAX.label);
    if (label === "") throw invalid("an action needs a label");
    const a: Action = { label, kind: spec.kind, arg: "", resolves: spec.kind !== "open" };
    switch (spec.kind) {
      case "command": {
        if (source === COMMAND_SOURCE) throw invalid("a command action runs one of a plugin's commands; only a plugin can post one");
        a.arg = spec.arg.trim();
        if (a.arg === "" || a.arg.length > MAX.command || !/^[a-z0-9][a-z0-9_-]*(\.[a-z0-9][a-z0-9_-]*)*$/.test(a.arg)) throw invalid(`command ${goQuote(spec.arg)} is not one of a plugin's command names`);
        const args = Object.entries(spec.args ?? {}).sort(([x], [y]) => (x < y ? -1 : 1));
        if (args.length > MAX.args) throw invalid(`${String(args.length)} args; at most ${String(MAX.args)}`);
        for (const [k, v] of args) {
          if (k.length > MAX.argName || !/^[a-z0-9][a-z0-9_-]*$/.test(k)) throw invalid(`arg name ${goQuote(k)}`);
          a.args = { ...a.args, [k]: text(`arg ${k}`, v, MAX.argValue) };
        }
        break;
      }
      case "send": {
        a.threadId = (spec.threadId ?? "").trim();
        if (a.threadId === "") throw invalid("a send action needs a thread");
        if (!this.deps.hasThread(a.threadId)) throw new NoteError("notfound", `not found: a send action names no thread that exists (${a.threadId})`);
        a.arg = text("text", spec.arg, MAX.text);
        if (a.arg === "") throw invalid("a send action needs text");
        break;
      }
      case "start":
        a.arg = text("prompt", spec.arg, MAX.text);
        if (a.arg === "") throw invalid("a start action needs a prompt");
        a.projectId = oneLine("project", spec.projectId ?? "", MAX.projectRef);
        break;
      case "open": {
        a.arg = spec.arg.trim();
        let ok = false;
        try {
          const u = new URL(a.arg);
          ok = (u.protocol === "http:" || u.protocol === "https:") && u.host !== "" && Buffer.byteLength(a.arg) <= MAX.url;
        } catch {
          ok = false;
        }
        if (!ok) throw invalid(`url ${goQuote(spec.arg)} must be an http or https URL of at most ${String(MAX.url)} bytes`);
        break;
      }
      default:
        throw invalid(`action kind ${goQuote(String(spec.kind))} is not one of command, send, start, open`);
    }
    if (spec.resolves !== undefined) a.resolves = spec.resolves;
    return a;
  }

  /** A post as Store.Post makes it, with what it did. opts are the controls' (a seed's arrival time, seen, no arrival event). */
  postResult(p: PostInput, opts: { quiet?: boolean; arrivedAt?: Date; seen?: boolean } = {}): { note: Note; outcome: Outcome } {
    const input = this.normalize(p);
    const now = opts.arrivedAt ?? new Date();
    const due = !input.showAt || input.showAt.getTime() <= now.getTime();
    const seen = opts.seen ?? opts.quiet ?? false;
    const old = this.notes.find((n) => n.source === input.source && n.key === input.key);
    const reopens = !old || (old.state !== "active" && (old.state === "withdrawn" || content(old) !== content(input)));
    if (reopens) {
      const k = this.notes.filter((n) => n.source === input.source && n.state === "active").length;
      if (k >= MAX_ACTIVE_PER_SOURCE) throw new NoteError("full", `too many notifications: ${input.source} has ${String(k)} active notifications; at most ${String(MAX_ACTIVE_PER_SOURCE)}`);
    }
    const arrive = (n: Note): { note: Note; outcome: Outcome } => {
      n.arrivedAt = null;
      if (due) {
        n.arrivedAt = now;
        n.seen = seen;
      }
      this.changed(due && !opts.quiet ? [n.id] : [], []);
      return { note: n, outcome: due ? "posted" : "scheduled" };
    };
    if (!old) {
      const n: Note = { id: `n-${String(this.nextId++).padStart(12, "0")}`, ...input, state: "active", createdAt: now, updatedAt: now, arrivedAt: null, snoozedUntil: null, seen };
      this.notes.push(n);
      return arrive(n);
    }
    if (content(old) === content(input) && old.state !== "withdrawn") return { note: old, outcome: "unchanged" };
    const wasScheduled = old.state === "active" && !old.snoozedUntil && !old.arrivedAt;
    Object.assign(old, { level: input.level, timeSensitive: input.timeSensitive, title: input.title, body: input.body, threadId: input.threadId, actions: input.actions, showAt: input.showAt, updatedAt: now });
    if (old.state !== "active") {
      old.state = "active";
      old.snoozedUntil = null;
      return arrive(old);
    }
    if (old.snoozedUntil) {
      // Snoozed: it stays snoozed with the new content.
      this.changed([], []);
      return { note: old, outcome: "updated" };
    }
    if (wasScheduled) return arrive(old);
    if (!due) {
      old.arrivedAt = null;
      this.changed([], []);
      return { note: old, outcome: "scheduled" };
    }
    this.changed([], [old.id]);
    return { note: old, outcome: "updated" };
  }

  /** A post (postResult's notification). */
  post(p: PostInput, opts: { quiet?: boolean; arrivedAt?: Date; seen?: boolean } = {}): Note {
    try {
      return this.postResult(p, opts).note;
    } catch (err) {
      throw notificationErr(err, "title");
    }
  }

  /**
   * A host source's card under a fixed key, replacing the last (the daemon's auto-tidy,
   * internal/daemon/auto_tidy.go post): an update in place while the last is active; otherwise
   * the last is retired first, so the same words arrive anew after a dismissal.
   */
  replace(p: PostInput & { source: string; key: string }): Note {
    const old = this.notes.find((n) => n.source === p.source && n.key === p.key);
    if (old && old.state !== "active") old.state = "withdrawn";
    return this.post(p);
  }

  /** The thread ids an active notification names (its thread, or an action's): auto-tidy leaves those threads where they are. */
  namedThreads(): Set<string> {
    return new Set(this.notes.filter((n) => n.state === "active" && n.threadId !== "").map((n) => n.threadId));
  }

  /** closeAs: an active one closed in state s; a closed one is returned as it is. */
  private closeAs(n: Note, s: State): Note {
    if (n.state !== "active") return n;
    n.state = s;
    n.updatedAt = new Date();
    this.changed([], []);
    return n;
  }

  /** Store.Withdraw: the source's notification of key, closed. */
  withdraw(key: string, source = COMMAND_SOURCE): Note {
    const n = this.notes.find((x) => x.source === source && x.key === key);
    if (!n) throw new NoteError("notfound", `not found: ${source} has no notification with key ${goQuote(key)}`);
    return this.closeAs(n, "withdrawn");
  }

  /** Store.Get: any notification by id, closed ones too. */
  private find(id: string): Note {
    const n = this.notes.find((x) => x.id === id);
    if (!n) throw new NoteError("notfound", `not found: notification ${id}`);
    return n;
  }

  /** The sketch's bell: five shown (one time-sensitive, two naming s-4) and one snoozed. */
  seed(quiet: boolean, seen = quiet): void {
    const t = Date.now();
    const at = (min: number) => ({ quiet, seen, arrivedAt: new Date(t - min * MINUTE) });
    this.post({ source: "acme-data", key: "cf-212", title: "CF-212 Sidebar count is wrong after archive", actions: [{ label: "Start a thread", kind: "start", arg: "Look into CF-212", resolves: true }, { label: "Open ticket", kind: "open", arg: "https://example.com/CF-212", resolves: false }] }, at(60));
    this.post({ source: "command", key: "rotate-key", title: "Rotate the staging API key", actions: [{ label: "Open task", kind: "open", arg: "https://example.com/task/7", resolves: false }] }, at(45));
    this.post({ source: "acme-data", key: "retry", title: "Follow up on the retry", threadId: "s-4", actions: [{ label: "Open task", kind: "open", arg: "https://example.com/task/8", resolves: false }] }, at(9));
    this.post({ source: "test-watcher", key: "deploy-482", level: "error", title: "Stage integration failed", body: "cf-deploy #482 · 3 of 212 tests failed", threadId: "s-4", actions: [{ label: "Send to thread", kind: "send", arg: "The integration stage failed: 3 of 212 tests.", threadId: "s-4", resolves: true }, { label: "Open log", kind: "open", arg: "https://example.com/log/482", resolves: false }] }, at(2));
    this.post({ source: "hello", key: "nightly-91", level: "warning", timeSensitive: true, title: "cf-nightly #91 is waiting to deploy", body: "Stage Promote · started by a timer", actions: [{ label: "Continue", kind: "command", arg: "continue", resolves: true }, { label: "Abort", kind: "command", arg: "abort", resolves: true }, { label: "Open build", kind: "open", arg: "https://example.com/build/91", resolves: false }] }, at(4));
    const later = this.post({ source: "acme-data", key: "standup", title: "Standup notes are due" }, at(30));
    later.snoozedUntil = new Date(t + 3 * 60 * MINUTE);
    this.changed([], []);
  }

  /**
   * The daemon's four GitHub notifications (docs/notes/notifications-github.md), as it words them,
   * for pull requests the mock's dashboard holds (mock/github.ts), so Open PR's tab shows one; the
   * changes-requested one names s-4, a thread linked to its pull request.
   */
  seedGitHub(quiet: boolean, seen = quiet): void {
    const t = Date.now();
    const at = (min: number) => ({ quiet, seen, arrivedAt: new Date(t - min * MINUTE) });
    // Open PR: the pull request's tab in the app (view.open.pr --repo-slug, a tab of no thread), brought forward; the card stays.
    const open = (url: string): Action => {
      const [, slug = "", number = ""] = /\/([^/]+\/[^/]+)\/pull\/(\d+)$/.exec(url) ?? [];
      return { label: "Open PR", kind: "command", arg: "view.open.pr", args: { "repo-slug": slug, number, focus: "true" }, resolves: false };
    };
    const start = (label: string, prompt: string): Action => ({ label, kind: "start", arg: prompt, resolves: true });
    const cf = "alexwaumann/code-foundry";
    const gp = "alexwaumann/ghostty-playground";
    const url = (slug: string, n: number) => `https://github.com/${slug}/pull/${String(n)}`;
    this.post({ source: "github", key: `pr/${gp}#14/review-again`, timeSensitive: true, title: "Review again", body: `${gp} #14 renderer: subpixel glyph positioning · by teammate-kim, changed since your review`, actions: [open(url(gp, 14)), start("Review in a thread", `Review pull request ${gp}#14 again.`)] }, at(1));
    this.post({ source: "github", key: `pr/${cf}#139/review-requested`, timeSensitive: true, title: "Review requested", body: `${cf} #139 feat(thread): JSONL transcript discovery · by teammate-kim, requested from you`, actions: [open(url(cf, 139)), start("Review in a thread", `Review pull request ${cf}#139.`)] }, at(3));
    this.post({ source: "github", key: `pr/${cf}#145/changes-requested`, level: "warning", title: "Changes requested on your PR", body: `${cf} #145 fix(terminal): resize race between attach and first output · teammate-lee requested changes`, threadId: "s-4", actions: [open(url(cf, 145)), { label: "Send to thread", kind: "send", arg: `Changes were requested on ${cf}#145: address them and push.`, threadId: "s-4", resolves: true }] }, at(6));
    this.post({ source: "github", key: `pr/${gp}#12/conflict`, level: "warning", title: "Merge conflict on your PR", body: `${gp} #12 renderer: port glyph cache to the new atlas · conflicts with main`, actions: [open(url(gp, 12)), start("Fix in a thread", `My pull request ${gp}#12 has a merge conflict with main: resolve it and push.`)] }, at(12));
    this.changed([], []);
  }

  /** POST /__mock/notifications/<action>. */
  control(action: string, q: URLSearchParams): unknown {
    switch (action) {
      case "post": {
        const level = q.get("level") ?? "info";
        if (level !== "info" && level !== "warning" && level !== "error") throw new CommandError("invalid", "level is info, warning or error");
        const actions = q.getAll("action").map((spec): Action => {
          const [label = "", kind = "open", arg = "", resolves] = spec.split("|");
          if (kind !== "command" && kind !== "send" && kind !== "start" && kind !== "open") throw new CommandError("invalid", `unknown action kind ${kind}`);
          return { label, kind, arg, threadId: kind === "send" ? (q.get("thread") ?? "") : undefined, resolves: resolves === undefined ? kind !== "open" : resolves === "1" };
        });
        const n = this.post(
          { source: q.get("source") ?? "command", key: q.get("key") ?? "", level, timeSensitive: q.get("ts") === "1", title: q.get("title") ?? "", body: q.get("body") ?? "", threadId: q.get("thread") ?? "", actions },
          { seen: q.get("seen") === "1" },
        );
        return { id: n.id };
      }
      case "withdraw":
        try {
          this.withdraw(q.get("key") ?? "", q.get("source") ?? "command");
        } catch (err) {
          throw notificationErr(err, "key");
        }
        return {};
      case "seed":
        this.seed(q.get("quiet") === "1", seenParam(q));
        return { notifications: this.active().length };
      case "plugin-health": {
        const name = q.get("name") ?? "hello";
        const display = q.get("display") ?? name;
        const state = q.get("state") ?? "failed";
        const open: Action = { label: "Open plugins", kind: "command", arg: "view.settings", args: { page: "plugins" }, resolves: false };
        if (state === "running") {
          // The daemon withdraws its card, if it posted one.
          if (this.notes.some((n) => n.source === PLUGINS_SOURCE && n.key === name)) this.withdraw(name, PLUGINS_SOURCE);
          return {};
        }
        if (state === "off") {
          const body = q.get("reason") ?? "Its permissions changed: enable it again to review them";
          return { id: this.post({ source: PLUGINS_SOURCE, key: name, level: "warning", title: `${display} was turned off`, body, actions: [open] }).id };
        }
        const body = q.get("reason") ?? "Crashed 5 times in 10m, last: exit status 2";
        const restart: Action = { label: "Restart", kind: "command", arg: "plugin.restart", args: { name }, resolves: false };
        return { id: this.post({ source: PLUGINS_SOURCE, key: name, level: "error", title: `${display} stopped`, body, actions: [restart, open] }).id };
      }
      case "github":
        this.seedGitHub(q.get("quiet") === "1", seenParam(q));
        return { notifications: this.active().length };
      case "act-fail":
        this.actFail = q.get("message") ?? "";
        return {};
      default:
        throw new CommandError("notfound", `unknown notifications control ${action}`);
    }
  }

  commands(): CommandEntry[] {
    const always = () => true;
    const cmd = (name: string, title: string, description: string, args: SkillCommand["cmd"]["args"], noPalette = true): SkillCommand["cmd"] => ({ name, title, category: "Notifications", description, keybindings: [], args, noPalette });
    const record = (name: string, a: Record<string, string>) => {
      this.calls.push(`${name} ${JSON.stringify(a)}`);
    };
    const out = (message: string, json: unknown): Promise<InvokeOut> => Promise.resolve({ message, resultJson: goJSON(json) });
    const store = <T>(arg: string, fn: () => T): T => {
      try {
        return fn();
      } catch (err) {
        throw notificationErr(err, arg);
      }
    };
    return [
      verb("notification.post", {
        run: (_c, a) => {
          record("notification.post", a);
          const now = new Date();
          let showAt: Date | undefined;
          if (a["show-at"] !== undefined) {
            try {
              showAt = parseSnoozeUntil(a["show-at"], now);
            } catch (err) {
              throw new CommandError("invalid", (err as Error).message);
            }
          }
          const res = store("title", () => this.postResult({ source: COMMAND_SOURCE, title: a.title ?? "", body: a.body, level: (a.level ?? "info") as Level, key: a.key, threadId: a.thread, timeSensitive: a["time-sensitive"] === "true", showAt }));
          const n = res.note;
          const st = status(n);
          const message =
            res.outcome === "posted"
              ? `posted notification ${n.id}: ${n.title}`
              : res.outcome === "scheduled"
                ? `scheduled notification ${n.id} for ${n.showAt ? formatSnoozeTime(n.showAt, now) : ""}: ${n.title}`
                : res.outcome === "updated"
                  ? `updated notification ${n.id} in place (${st}): ${n.title}`
                  : `unchanged: notification ${n.id} says this already (${st})`;
          return out(message, { outcome: res.outcome, notification: this.view(n) });
        },
      }),
      {
        // thread.look (internal/command/commands_thread_look.go): one warning, time-sensitive request per thread,
        // key look:<thread>, skipped while the thread is on screen in the window's space.
        cmd: {
          ...cmd("thread.look", "Ask the User to Look", "Ask the user to look at this thread while it waits, without changing its status.", [
            { name: "title", type: ArgType.STRING, required: false, description: "What to look at" },
            { name: "body", type: ArgType.STRING, required: false, description: "More detail" },
            { name: "id", type: ArgType.STRING, required: true, description: "The thread asking (default: the thread this runs in)" },
            { name: "withdraw", type: ArgType.BOOL, required: false, description: "Take the request back" },
          ]),
          category: "Thread",
        },
        when: always,
        run: (c: UiContext | undefined, a) => {
          record("thread.look", a);
          const thread = a.id || c?.activeThreadId || "";
          if (!thread) throw new CommandError("invalid", "id: give the thread asking");
          const key = `look:${thread}`;
          if (a.withdraw === "true") {
            if (!this.notes.some((n) => n.source === "command" && n.key === key && n.state === "active")) return `thread ${thread} was not asking the user to look`;
            this.withdraw(key);
            return `withdrew thread ${thread}'s request to look`;
          }
          if (!a.title) throw new CommandError("invalid", "title: say what the user should look at");
          if (this.deps.onScreen?.(thread)) return `not needed: thread ${thread} is on screen in the space the user's window shows; nothing was posted`;
          const n = this.post({ key, level: "warning", timeSensitive: true, title: a.title, body: a.body ?? "", threadId: thread });
          return `asked the user to look: the bell and this thread's row show it until they open the thread (${n.id})`;
        },
      },
      verb("notification.list", {
        run: (_c, a) => {
          record("notification.list", a);
          const ns = this.list(a.all === "true");
          const snap = this.snapshot();
          const now = new Date();
          const message =
            ns.length === 0
              ? "no notifications"
              : table([
                  ["ID", "STATUS", "LEVEL", "SOURCE", "TITLE", "ACTIONS"],
                  ...ns.map((n) => {
                    let st: string = status(n);
                    if (st === "snoozed" && n.snoozedUntil) st += ` until ${formatSnoozeTime(n.snoozedUntil, now)}`;
                    if (st === "scheduled" && n.showAt) st += ` for ${formatSnoozeTime(n.showAt, now)}`;
                    return [n.id, st, n.timeSensitive ? `${n.level} (time-sensitive)` : n.level, n.source, n.title, n.actions.map((x, i) => `${String(i + 1)} ${x.label}`).join(", ")];
                  }),
                ]);
          return out(message, { notifications: ns.map((n) => this.view(n)), time_sensitive: snap.timeSensitive ?? 0, unseen: snap.unseen ?? 0 });
        },
      }),
      verb("notification.dismiss", {
        run: (_c, a) => {
          record("notification.dismiss", a);
          const before = store("id", () => this.find(a.id ?? ""));
          const wasActive = before.state === "active";
          const n = this.closeAs(before, "dismissed");
          return out(wasActive ? `dismissed notification ${n.id}: ${n.title}` : `notification ${n.id} was ${n.state} already`, this.view(n));
        },
      }),
      verb("notification.snooze", {
        run: (_c, a) => {
          record("notification.snooze", a);
          const now = new Date();
          let until: Date;
          try {
            until = parseSnoozeUntil(a.until ?? "", now);
          } catch (err) {
            throw new CommandError("invalid", (err as Error).message);
          }
          const n = store("until", () => {
            const t = new Date(Math.floor(until.getTime()));
            if (t.getTime() <= Date.now()) throw invalid(`snooze until ${rfc3339(t)} is not in the future`);
            const x = this.find(a.id ?? "");
            const st = status(x);
            if (st === "scheduled") throw new NoteError("precondition", `failed precondition: notification ${a.id ?? ""} is not shown before ${x.showAt ? rfc3339(x.showAt) : ""}`);
            if (st !== "shown" && st !== "snoozed") throw new NoteError("precondition", `failed precondition: notification ${a.id ?? ""} was ${x.state}`);
            x.snoozedUntil = t;
            x.updatedAt = new Date();
            this.changed([], []);
            return x;
          });
          return out(`snoozed notification ${n.id} until ${formatSnoozeTime(until, now)}`, this.view(n));
        },
      }),
      verb("notification.act", {
        run: async (c, a) => {
          record("notification.act", a);
          const index = Number(a.action ?? "1") - 1;
          if (index < 0) throw new CommandError("invalid", `action ${String(index + 1)}: actions are numbered from 1`);
          // actOn: the active notification, marked seen before the run (the user acted on it, so they saw it).
          const n = store("action", () => {
            const x = this.find(a.id ?? "");
            if (x.state !== "active") throw new NoteError("precondition", `failed precondition: notification ${a.id ?? ""} was ${x.state}`);
            if (index >= x.actions.length) {
              if (x.actions.length === 0) throw invalid(`notification ${a.id ?? ""} has no actions`);
              throw invalid(`notification ${a.id ?? ""} has ${String(x.actions.length)} actions; no action ${String(index + 1)}`);
            }
            if (!x.seen) {
              x.seen = true;
              this.changed([], []);
            }
            return x;
          });
          const act = n.actions[index] as Action;
          const ran = content(n);
          if (this.actFail) {
            const message = this.actFail;
            this.actFail = "";
            throw new CommandError("unavailable", message);
          }
          const [name, args] = this.call(n, act);
          const res = (await this.deps.invoke?.(name, args, { activeView: c?.activeView ?? "", origin: c?.origin } as UiContext, confirmedIn(c))) ?? "";
          const result = typeof res === "string" ? { message: res, resultJson: "" } : res;
          // Resolve what the action ran on, not new content the source posted meanwhile.
          if (act.resolves && content(n) === ran) this.closeAs(n, "resolved");
          let message = `ran ${goQuote(act.label)} on notification ${n.id}`;
          if (n.state === "resolved") message += ", which is resolved";
          if (result.message) message += `: ${result.message}`;
          const json: Record<string, unknown> = { notification: this.view(n), action: this.actionView(n, act) };
          if (result.resultJson) json.result = JSON.parse(result.resultJson) as unknown;
          return { message, resultJson: goJSON(json) };
        },
      }),
      verb("notification.seen", {
        run: (_c, a) => {
          record("notification.seen", a);
          const id = a.id ? store("id", () => this.find(a.id ?? "")).id : "";
          const which = id ? this.notes.filter((n) => n.id === id && n.state === "active") : this.notes.filter((n) => status(n) === "shown");
          const unseen = which.filter((n) => !n.seen);
          for (const n of unseen) n.seen = true;
          if (unseen.length > 0) this.changed([], []);
          const k = unseen.length;
          let message = "no unseen notifications";
          if (id && k === 0) message = `notification ${id} was seen already`;
          else if (id) message = `marked notification ${id} seen`;
          else if (k > 0) message = `marked ${String(k)} notification${k === 1 ? "" : "s"} seen`;
          return out(message, { seen: k });
        },
      }),
      verb("notification.clear", {
        run: (_c, a) => {
          record("notification.clear", a);
          const shown = this.notes.filter((n) => status(n) === "shown");
          const now = new Date();
          for (const n of shown) {
            n.state = "dismissed";
            n.updatedAt = now;
          }
          if (shown.length === 0) return out("no notifications to clear", { dismissed: 0 });
          this.changed([], []);
          return out(`dismissed ${String(shown.length)} notification${shown.length === 1 ? "" : "s"}`, { dismissed: shown.length });
        },
      }),
      verb("notification.withdraw", {
        run: (_c, a) => {
          record("notification.withdraw", a);
          const n = store("key", () => this.withdraw((a.key ?? "").trim()));
          return out(`withdrew notification ${n.id}: ${n.title}`, this.view(n));
        },
      }),
    ];
  }

  /** notificationActionCalls: the command an action runs and its raw args. */
  private call(n: Note, a: Action): [string, Record<string, string>] {
    switch (a.kind) {
      case "send":
        return ["thread.send", { id: a.threadId ?? n.threadId, text: a.arg }];
      case "start":
        return a.projectId ? ["thread.new", { prompt: a.arg, project: a.projectId }] : ["thread.new", { prompt: a.arg, "no-project": "true" }];
      case "open":
        return ["view.open.url", { url: a.arg }];
      case "command":
        return VERB_SOURCES.includes(n.source) ? [a.arg, { ...a.args }] : [`plugin.${n.source}.${a.arg}`, { ...a.args }];
    }
  }
}

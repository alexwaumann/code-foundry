/**
 * Snoozing a thread until an event: what a thread waits on (Thread.snooze_event) and what it
 * can wait on now (thread.snooze.events' JSON), as view models. Generated types stay here.
 */
import type { ThreadSnoozeEvent } from "@/gen/codefoundry/v1/thread_lifecycle_pb";
import { ms } from "./timestamp";

/** What a snoozed thread waits on. */
export interface ThreadSnoozeEventView {
  kind: "pr" | "plugin";
  /** "owner/name#812", or "<plugin>/<source>". */
  target: string;
  /** A pull request's condition (checks-done, merged, …); "fired" for a plugin. */
  condition: string;
  args: Readonly<Record<string, string>>;
  /** The pull request's title, or the wake source's. */
  title: string;
  /** The plugin's display name; "" for a pull request. */
  pluginName: string;
  /** The sidebar row's few words: "#812 checks", "#790 merged", "deploy". */
  label: string;
  /** The end of "Snoozed until …": "checks finish on #812". */
  waitingFor: string;
  sinceMs: number | null;
}

export function toSnoozeEventView(e: ThreadSnoozeEvent | undefined): ThreadSnoozeEventView | null {
  if (!e) return null;
  return {
    kind: e.kind === "plugin" ? "plugin" : "pr",
    target: e.target,
    condition: e.condition,
    args: { ...e.args },
    title: e.title,
    pluginName: e.pluginName,
    label: e.label,
    waitingFor: e.waitingFor,
    sinceMs: ms(e.since),
  };
}

/** One of the thread's open pull requests and the events it can still wait for. */
export interface SnoozePullRequestView {
  target: string;
  number: number;
  title: string;
  /** Pending conditions in menu order: checks-done, review, merged, comment, head-pushed, closed, review-requested. */
  conditions: string[];
}

/** A running plugin's wake source, with the args a snooze on it takes for this thread. */
export interface SnoozePluginView {
  target: string;
  title: string;
  pluginName: string;
  args: Readonly<Record<string, string>>;
}

/** What a thread can be snoozed until now. */
export interface SnoozeEventsView {
  /** Newest first. */
  pullRequests: SnoozePullRequestView[];
  plugins: SnoozePluginView[];
  /** The "<plugin>/<source>" the user last snoozed on, newest first. */
  recentPlugins: string[];
}

export const NO_SNOOZE_EVENTS: SnoozeEventsView = { pullRequests: [], plugins: [], recentPlugins: [] };

/** thread.snooze.events' JSON (the read thread.snooze.events); null when it is not one. */
export function parseSnoozeEvents(json: string): SnoozeEventsView | null {
  let v: unknown;
  try {
    v = JSON.parse(json || "{}");
  } catch {
    return null;
  }
  if (!isRecord(v)) return null;
  const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
  const str = (x: unknown): string => (typeof x === "string" ? x : "");
  const record = (x: unknown): Record<string, unknown> => (isRecord(x) ? x : {});
  // The targets as the menus key them: owner/name#123 (snoozeEventArgs splits it into thread.snooze's repo and number).
  const pullRequest = (x: unknown) => {
    const { repo, number } = record(x);
    return { target: `${str(repo)}#${String(Number(number ?? 0))}`, number: Number(number ?? 0) };
  };
  const pluginEvent = (x: unknown) => `${str(record(x).plugin)}/${str(record(x).event)}`;
  return {
    pullRequests: list(v.pullRequests).filter(isRecord).map((p) => ({
      ...pullRequest(p.target), title: str(p.title), conditions: list(p.conditions).map(str).filter(Boolean),
    })),
    plugins: list(v.plugins).filter(isRecord).map((p) => ({
      target: pluginEvent(p.target), title: str(p.title), pluginName: str(p.pluginName),
      args: Object.fromEntries(list(p.args).filter(isRecord).map((a) => [str(a.name), str(a.value)])),
    })),
    recentPlugins: list(v.recentPlugins).filter(isRecord).map(pluginEvent),
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

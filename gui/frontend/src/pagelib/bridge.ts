import type { ThreadSummary } from "./operations";
import type { PageErrorCode, Snapshot, ViewClient } from "./view";

/** The injected client (components/plugin/pageClient.js) with what only this SDK uses of it. */
export interface Bridge extends ViewClient {
  /** Also hears of the page's own writes, which `subscribe` does not bring. */
  observe: (listener: () => void) => () => void;
  /** A text for one watch: the same for the same resource, arguments and fields. */
  watchKey: (name: string, args: object, select?: readonly string[]) => string;
  /** The state of that watch, as a store that every component of it shares. */
  watched: (key: string) => { get: () => { loading: boolean; data?: unknown; error?: string; code?: PageErrorCode }; subscribe: (notify: () => void) => () => void };
  getThreads: () => readonly ThreadSummary[] | null;
  getThread: (id: string | undefined) => ThreadSummary | null | undefined;
  /** What a target that this document has shown keeps now: the current one's without an instance. */
  valuesOf: (instance?: string) => Pick<Snapshot, "state" | "draft"> | undefined;
}

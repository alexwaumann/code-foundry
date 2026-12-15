import type { ThreadSummary } from "./operations";
import type { Snapshot, ViewClient } from "./view";

/** The injected client (components/plugin/pageClient.js) with what only this SDK uses of it. */
export interface Bridge extends ViewClient {
  /** Also hears of the page's own writes, which `subscribe` does not bring. */
  observe: (listener: () => void) => () => void;
  getThreads: () => readonly ThreadSummary[] | null;
  getThread: (id: string | undefined) => ThreadSummary | null | undefined;
  /** What a target that this document has shown keeps now: the current one's without an instance. */
  valuesOf: (instance?: string) => Pick<Snapshot, "state" | "draft"> | undefined;
}

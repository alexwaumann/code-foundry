import type { PageFailure } from "./result";
import type { PageErrorCode, Snapshot, ViewClient } from "./view";

/** What only this SDK uses of the injected client (components/plugin/pageClient.js). A page does
 * not see it among the client's members, and may not count on it. */
export interface Internals {
  /** Also hears of the page's own writes, which `subscribe` does not bring. */
  observe: (listener: () => void) => () => void;
  /** What a page has as `cf.copyText` (internal/bridge/calls.js). */
  copyText: (text: string) => Promise<boolean>;
  /** What is wrong with the options of a call, if anything is. */
  wrongOptions: (options: unknown) => PageFailure | null;
  /** A text for one watch: the same for the same resource, arguments and fields. */
  watchKey: (name: string, args: object, select?: readonly string[]) => string;
  /**
   * The state of that watch, as a store that every component of it shares. `later` is since when
   * (Date.now()) its value for a change, of which other watches have shown their part, is still to
   * come: its read is slow. Undefined once it is there, or if nothing was said.
   */
  watched: (key: string) => { get: () => { loading: boolean; data?: unknown; error?: string; code?: PageErrorCode }; subscribe: (notify: () => void) => () => void; later: () => number | undefined };
  /** What a target that this document has shown keeps now: the current one's without an instance. */
  valuesOf: (instance?: string) => Pick<Snapshot, "state" | "draft"> | undefined;
  /** Puts one value among those that a target keeps. Unlike in `remember`, null is a value here. */
  put: (field: "state" | "draft", name: string, value: unknown, instance?: string) => void;
}

/** The injected client, for a module that may not import the one of `@cf/view`: that would make
 * it and the page's own imports one chunk. */
export function injected(): { view: ViewClient; sdk: Internals } {
  const { cfView: view } = window as Window & { cfView?: ViewClient };
  if (!view) throw new Error("@cf/view requires a Code Foundry plugin page");
  return { view, sdk: (view as unknown as Record<symbol, unknown>)[Symbol.for("cf.sdk")] as Internals };
}

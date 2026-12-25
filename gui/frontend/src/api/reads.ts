/**
 * The window reads by name (Command.Invoke) and follows a read (Command.Watch), as the command
 * line, pages and plugins do: one way in to the daemon, whose answers are the public records of
 * pagelib/operations.ts (ReadTypes, which `make gen` writes). Each area maps a record to its own
 * view model here, so that a record's change stops at its mapper.
 */
import { CommandService } from "@/gen/codefoundry/v1/command_pb";
import type { ReadTypes, WatchName } from "@/pagelib/operations";
import type { PageFailure } from "@/pagelib/result";
import { invokeCommand, toUiContext, type UiContextView } from "./command";
import { daemon, type DaemonConnection } from "./endpoint";
import { streamedFailure } from "./pageFailure";
import { HEARTBEAT, type Heartbeat } from "./stream";

export type ReadName = keyof ReadTypes;
export type ReadArgs<N extends ReadName> = ReadTypes[N][0];
export type ReadResult<N extends ReadName> = ReadTypes[N][1];

/**
 * The window's own controls: the user, who sees every thread and Ember's own things, and the
 * window's own names (Internal: ForWindow), which need a view.
 */
export const WINDOW: UiContextView = {
  activeView: "window", activeThreadId: "", activeWorkspaceId: "", activeTerminalId: "", activeProjectId: "", activeWorktreePath: "",
};

/** perThread as the command's flag, per-thread. */
const kebab = (name: string): string => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/**
 * A read's arguments as a command takes them: each a text by its flag's name, a list's items on
 * lines of their own and an object as JSON (internal/command, readArgs reads them back).
 */
export function commandArgs(args: object): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(args)) {
    if (v === undefined || v === null) continue;
    out[kebab(k)] = Array.isArray(v) && v.every((x) => typeof x === "string") ? v.join("\n") : typeof v === "object" ? JSON.stringify(v) : String(v);
  }
  return out;
}

/** The read called name, once. A refusal or a failure throws, as the call's error. */
export async function read<N extends ReadName>(
  name: N,
  args: ReadArgs<N>,
  opts: { signal?: AbortSignal; conn?: DaemonConnection; select?: readonly string[] } = {},
): Promise<ReadResult<N>> {
  const all = commandArgs(args);
  // Only these fields, as dotted paths: the rest of the result is left out.
  if (opts.select) all.select = opts.select.join("\n");
  const res = await invokeCommand(name, WINDOW, all, opts.conn ?? daemon, { signal: opts.signal });
  return JSON.parse(res.resultJson) as ReadResult<N>;
}

/** What a followed read yields besides its values. */
export interface FollowOptions<V> {
  conn?: DaemonConnection;
  /** What stands for a value that is gone (cleared); without it, nothing is yielded then. */
  cleared?: (failure: PageFailure<never>) => V;
  /** A value that cannot be read now; the last one stands. */
  onFailure?: (failure: PageFailure<never>) => void;
}

/**
 * The read called name followed (CommandService.Watch): its value mapped by view, now and on
 * every change, with HEARTBEAT between, for runStream to open and to open again after a break.
 */
export async function* follow<N extends WatchName & ReadName, V>(
  name: N,
  args: ReadArgs<N>,
  view: (r: ReadResult<N>) => V,
  signal: AbortSignal,
  opts: FollowOptions<V> = {},
): AsyncGenerator<V | Heartbeat> {
  const c = await (opts.conn ?? daemon).client(CommandService);
  for await (const m of c.watch({ name, context: toUiContext(WINDOW), args: commandArgs(args) }, { signal })) {
    if (m.heartbeat) yield HEARTBEAT;
    else if (m.dataJson) yield view(JSON.parse(m.dataJson) as ReadResult<N>);
    else if (m.error) {
      const failure = streamedFailure(m);
      if (m.cleared && opts.cleared) yield opts.cleared(failure);
      else opts.onFailure?.(failure);
    }
  }
}

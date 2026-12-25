/**
 * Where a pull request's tasks go, as the daemon says for the thread that asks (pr.get's work,
 * internal/command/prwork.go): the same answer pr.task follows when no thread is named. The window
 * reads it for the selected thread, a plugin's dialog for its page's thread.
 */
import { CommandService } from "@/gen/codefoundry/v1/command_pb";
import type { PullRequestDetail, Work, WorkPlace, WorkRoute } from "@/pagelib/operations";
import type { PrRef } from "@/surfaces/pullrequestTarget";
import { toUiContext, type UiContextView } from "./command";
import { daemon, type DaemonConnection } from "./endpoint";
import { HEARTBEAT, type Heartbeat } from "./stream";

/** A place a task can go: a thread, or a new one (threadId ""). */
export interface WorkPlaceView {
  threadId: string;
  /** It is the thread that asks. */
  asks: boolean;
  /** A review of this head is there: the thread is opened, nothing is sent. */
  opens: boolean;
}

export interface WorkRouteView {
  goes: WorkPlaceView;
  /** Every place, goes among them, in the menu's order. */
  places: WorkPlaceView[];
}

export interface PrWorkView {
  /** The tasks that push. */
  fix: WorkRouteView;
  review: WorkRouteView;
  /** The thread that reviews it, null for none. */
  reviewed: { threadId: string; head: string; current: boolean } | null;
  /** owner/name that a new thread clones first; "" when a project is a clone. */
  clones: string;
}

const placeOf = (p: WorkPlace | undefined): WorkPlaceView => ({ threadId: p?.threadId ?? "", asks: p?.asks === true, opens: p?.opens === true });

const routeOf = (r: WorkRoute | undefined): WorkRouteView => {
  const goes = placeOf(r?.goes);
  const places = (r?.places ?? []).map(placeOf);
  // The daemon always lists where it goes; a route without places still has that one.
  return { goes, places: places.length > 0 ? places : [goes] };
};

/** pr.get's work as the view model. */
export function prWorkOf(w: Work): PrWorkView {
  const r = w.reviewed;
  return {
    fix: routeOf(w.fix),
    review: routeOf(w.review),
    reviewed: r ? { threadId: r.threadId, head: r.head ?? "", current: r.current } : null,
    clones: w.clones ?? "",
  };
}

/** The window's own call; the thread that asks is named in the arguments. */
const WINDOW: UiContextView = { activeView: "thread", activeThreadId: "", activeWorkspaceId: "", activeTerminalId: "", activeProjectId: "", activeWorktreePath: "" };

/**
 * pr.get's work for the thread that asks ("" for none), now and on every change
 * (CommandService.Watch). A value that cannot be read leaves the last one standing.
 */
export async function* watchPrWork(ref: PrRef, thread: string, signal: AbortSignal, conn: DaemonConnection = daemon): AsyncGenerator<PrWorkView | Heartbeat> {
  const c = await conn.client(CommandService);
  const args: Record<string, string> = { repo: ref.slug, number: String(ref.number), select: "work" };
  if (thread) args.thread = thread;
  for await (const m of c.watch({ name: "pr.get", context: toUiContext(WINDOW), args }, { signal })) {
    if (m.heartbeat) yield HEARTBEAT;
    else if (m.dataJson) {
      const d = JSON.parse(m.dataJson) as Partial<Pick<PullRequestDetail, "work">>;
      if (d.work) yield prWorkOf(d.work);
    }
  }
}

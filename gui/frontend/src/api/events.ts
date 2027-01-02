import { ClientKind, EventService, type Event } from "@/gen/codefoundry/v1/events_pb";
import { toActionEventView, type ActionEventView } from "./actions";
import { daemon, type DaemonConnection } from "./endpoint";
import { HEARTBEAT, isPageFocused, isPageVisible, type Heartbeat } from "./stream";
import { toGhEventView, type GhEventView } from "./gh";
import { toGitOpsEventView, type GitOpsEventView } from "./gitops";
import { toLayoutEventView, type LayoutEventView } from "./layout";
import { toMemoryEventView, type MemoryEventView } from "./memory";
import { toNotificationEventView, type NotificationEventView } from "./notifications";
import { toPageEventView, type PageEventView } from "./page";
import { toUndoEventView, type UndoView } from "./undo";
import { toSearchActivityView, type SearchActivityView } from "./search";
import { toPluginEventView, type PluginEventView } from "./plugin";
import { toProjectEventView, type ProjectEventView } from "./project";
import { toSkillEventView, type SkillEventView } from "./skill";
import { toThreadListEventView, type ThreadListEventView } from "./threads";
import { toSettingsSnapshotView, type SettingsSnapshotView } from "./settings";
import { toTerminalEventView, type TerminalEventView } from "./terminal";
import { toThemeEventView, type ThemesSnapshotView } from "./theme";
import { toThreadEventView, type ThreadEventView } from "./thread";
import { toUiIntentView, type UiIntentView } from "./ui";
import { toUpdateEventView, type UpdateEventView } from "./update";
import { toWorkspaceEventView, type WorkspaceEventView } from "./workspace";

export type { GhEventView } from "./gh";

/**
 * One item of the multiplexed EventService stream, tagged by source. The GUI holds
 * exactly one of these streams.
 */
export type EventView =
  | { source: "project"; event: ProjectEventView }
  | { source: "workspace"; event: WorkspaceEventView }
  | { source: "terminal"; event: TerminalEventView }
  | { source: "threadList"; event: ThreadListEventView }
  | { source: "thread"; event: ThreadEventView }
  | { source: "gh"; event: GhEventView }
  | { source: "gitops"; event: GitOpsEventView }
  | { source: "ui"; event: UiIntentView }
  | { source: "settings"; event: SettingsSnapshotView }
  | { source: "update"; event: UpdateEventView }
  | { source: "action"; event: ActionEventView }
  | { source: "plugin"; event: PluginEventView }
  | { source: "skill"; event: SkillEventView }
  | { source: "memory"; event: MemoryEventView }
  | { source: "search"; event: SearchActivityView }
  | { source: "theme"; event: ThemesSnapshotView }
  | { source: "layout"; event: LayoutEventView }
  | { source: "notification"; event: NotificationEventView }
  | { source: "page"; event: PageEventView }
  | { source: "undo"; event: UndoView[] };

export function toEventView(ev: Event): EventView | null {
  const e = ev.event;
  switch (e.case) {
    case "project": {
      const v = toProjectEventView(e.value);
      return v && { source: "project", event: v };
    }
    case "workspace": {
      const v = toWorkspaceEventView(e.value);
      return v && { source: "workspace", event: v };
    }
    case "terminal": {
      const v = toTerminalEventView(e.value);
      return v && { source: "terminal", event: v };
    }
    case "threadList": {
      const v = toThreadListEventView(e.value);
      return v && { source: "threadList", event: v };
    }
    case "thread": {
      const v = toThreadEventView(e.value);
      return v && { source: "thread", event: v };
    }
    case "gh": {
      const v = toGhEventView(e.value);
      return v && { source: "gh", event: v };
    }
    case "gitops": {
      const v = toGitOpsEventView(e.value);
      return v && { source: "gitops", event: v };
    }
    case "ui": {
      const v = toUiIntentView(e.value);
      return v && { source: "ui", event: v };
    }
    case "settings": {
      const s = e.value.event;
      return s.case === "snapshot" ? { source: "settings", event: toSettingsSnapshotView(s.value) } : null;
    }
    case "update": {
      const v = toUpdateEventView(e.value);
      return v && { source: "update", event: v };
    }
    case "action": {
      const v = toActionEventView(e.value);
      return v && { source: "action", event: v };
    }
    case "plugin": {
      const v = toPluginEventView(e.value);
      return v && { source: "plugin", event: v };
    }
    case "skill":
      return { source: "skill", event: toSkillEventView(e.value) };
    case "memory":
      return { source: "memory", event: toMemoryEventView(e.value) };
    case "search":
      return { source: "search", event: toSearchActivityView(e.value) };
    case "theme":
      return { source: "theme", event: toThemeEventView(e.value) };
    case "layout": {
      const v = toLayoutEventView(e.value);
      return v && { source: "layout", event: v };
    }
    case "notification":
      return { source: "notification", event: toNotificationEventView(e.value) };
    case "page":
      return { source: "page", event: toPageEventView(e.value) };
    case "undo":
      return { source: "undo", event: toUndoEventView(e.value) };
    default:
      return null;
  }
}

/**
 * What the GUI tells the daemon about its window: visible (document.visibilityState)
 * and focused (the window is key). The daemon paces GitHub polling by whether a GUI is
 * visible, and counts an open thread view as seen only while one is visible and
 * focused.
 */
export interface ClientState {
  visible: boolean;
  focused: boolean;
}

/** The page's client state now. */
export function pageClientState(): ClientState {
  return { visible: isPageVisible(), focused: isPageFocused() };
}

/**
 * The open EventService.Watch as the daemon knows it: the client id this stream sent
 * and the state the daemon last heard for it.
 */
interface Watching {
  id: string;
  conn: DaemonConnection;
  reported: ClientState;
}

let watching: Watching | null = null;

/**
 * The window's client id while its stream is open ("" while none is): a LayoutService call sends
 * it, so the layout source tags the commits this window made.
 */
export function currentClientId(): string {
  return watching?.id ?? "";
}
let reports: Promise<void> = Promise.resolve();

const joinedHooks = new Set<(clientId: string) => void>();

/**
 * Calls fn with the client id each time a window's events stream has joined the daemon: what
 * the daemon keeps per window (its sidebar's order) starts again with a new stream, as the daemon
 * forgets it when the stream ends. Returns the removal.
 */
export function onStreamJoined(fn: (clientId: string) => void): () => void {
  joinedHooks.add(fn);
  return () => {
    joinedHooks.delete(fn);
  };
}

/** A fresh client id (getRandomValues works outside secure contexts too). */
function newClientId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The window's client id, the same for each stream it opens while its page lives: the daemon keeps
 * a window that lost it for a moment (the Mac slept) by this id, and what it shows for the daemon,
 * a question or a dialog, is still there when it comes back (internal/api Clients.Kept).
 */
const windowId = newClientId();

/**
 * Tells the daemon the page's current visibility and focus over SetClientState, when
 * the open stream reported something else. Calls run one at a time and each reads the
 * state when it runs, so the last word is always the current state, and a call that
 * finds nothing changed sends nothing. Failures are dropped: before the stream has
 * joined (watchEvents calls this again on its first message), or
 * once the stream is gone (the next connect sends the state in its request).
 */
export function reportClientState(): Promise<void> {
  reports = reports.then(sendClientState);
  return reports;
}

async function sendClientState(): Promise<void> {
  const w = watching;
  const now = pageClientState();
  if (!w || (w.reported.visible === now.visible && w.reported.focused === now.focused)) return;
  try {
    const c = await w.conn.client(EventService);
    await c.setClientState({ clientId: w.id, ...now }, { timeoutMs: 5_000 });
    w.reported = now;
  } catch {
    // See reportClientState.
  }
}

/** Envelope metadata from one EventService.Watch message. */
export interface EventEnvelope {
  /** Daemon-wide sequence number: 0n for snapshots and heartbeats, > 0n for live/replayed events. */
  seq: bigint;
  /** Daemon instance epoch (changes on daemon restart). */
  epoch: string;
  isHeartbeat: boolean;
}

/** Optional resume cursor and envelope hook for watchEvents. */
export interface WatchEventsOptions {
  /** Resume after this seq under sinceEpoch; 0n starts fresh with snapshots. */
  sinceSeq?: bigint;
  sinceEpoch?: string;
  /** Called for every message received from the daemon before mapping. */
  onEnvelope?: (meta: EventEnvelope) => void;
}

/**
 * Opens EventService.Watch (all sources) as a GUI client with the page's visibility and
 * focus and yields mapped events and HEARTBEAT for heartbeats. An observer (the shot
 * window's page check) watches as a client the daemon does not count as a window, and
 * reports no visibility or focus.
 */
export async function* watchEvents(
  signal: AbortSignal,
  conn: DaemonConnection = daemon,
  observer = false,
  opts?: WatchEventsOptions,
): AsyncGenerator<EventView | Heartbeat> {
  const c = await conn.client(EventService);
  const me: Watching = { id: windowId, conn, reported: pageClientState() };
  if (!observer) watching = me;
  try {
    let first = !observer;
    const resume = opts?.sinceSeq && opts.sinceSeq > 0n ? { sinceSeq: opts.sinceSeq, ...(opts.sinceEpoch ? { sinceEpoch: opts.sinceEpoch } : {}) } : {};
    const as = observer ? { clientKind: ClientKind.CLI, ...resume } : { clientKind: ClientKind.GUI, clientId: me.id, ...me.reported, ...resume };
    for await (const ev of c.watch(as, { signal })) {
      if (first) {
        // The daemon has registered the stream: catch up on a change made while it opened.
        first = false;
        void reportClientState();
        for (const fn of joinedHooks) fn(me.id);
      }
      const isHeartbeat = ev.event.case === "heartbeat";
      opts?.onEnvelope?.({ seq: ev.seq, epoch: ev.epoch, isHeartbeat });
      if (isHeartbeat) {
        yield HEARTBEAT;
        continue;
      }
      const v = toEventView(ev);
      if (v) yield v;
    }
  } finally {
    if (watching === me) watching = null;
  }
}

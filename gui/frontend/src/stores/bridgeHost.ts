/**
 * The host side of the bridge (docs/notes/bridge-2-gui.md): one per mounted HtmlFrame. A
 * page shown in a thread asks through `/cf/bridge.js`; this answers. `cf:run` becomes
 * CommandService.Invoke with the context and args the CLI inside the owning thread would
 * send (pageContext, fillPageArgs); `cf:on` forwards one of the GUI's own slices (stores/bridgeSources.ts),
 * so a page never talks to the API and never opens a stream. The message shapes are
 * lib/bridge.ts's.
 *
 * The frame (HtmlFrame) hands on only messages from its own window, at its origin, with its
 * nonce (docs/notes/bridge-fix-frames.md); `cf:ready` answers `cf:hello` and nothing else.
 *
 * Every new document in the frame starts over: its predecessor's calls are aborted, its
 * subscriptions stop, a confirmation it opened is cancelled and answers still on their way
 * to it are dropped. A document says hello as its script starts and bye as it goes
 * (pagehide); a load with no hello since the one before is a document without the script
 * (a link followed elsewhere) and starts over too. dispose (the frame unmounts) does the
 * same for good. An untrusted page gets a ready with no thread, no verbs and no sources, and
 * every call refused, whichever thread owns it.
 *
 * Limits (BRIDGE_LIMITS): BRIDGE_LIMITS.runs runs in flight and BRIDGE_LIMITS.subscriptions
 * subscriptions per document, a run id unique among the runs in flight; past them a call
 * is refused `invalid`. A page that gives up on a run (`cf:cancel`) aborts its Invoke, so a
 * daemon-side wait (thread.wait, action.wait) ends with it.
 *
 * A verb that is not read-only runs only while the user is in the frame
 * (BridgeFrame.userPresent), whatever the page's script checked: past that it answers
 * `gesture`. A name that is no command is answered `unavailable` first, gesture or not:
 * cf:ready names every command, so the page sends such a call here instead of asking for
 * a click it does not need. A run that has to ask the user tells the page (`cf:pending`)
 * as its question is queued, so the page's clock stops until the answer (`cf:resume`); a page that gives up
 * (`cf:cancel`), or goes, takes its question with it, declined, and the command never runs.
 * A question is guarded (stores/confirm.ts). A frame has one open at a time. A question the
 * user did not say yes to (a no, a dismiss, the page giving up) holds the next back
 * PAGE_ASKS.gapMs, and PAGE_ASKS.perMinute of those in a minute hold it back until the
 * oldest is a minute old: past those a call is refused `invalid`, with the seconds to wait.
 * A yes holds nothing back. These last across its documents.
 *
 * A page that says yes up front (`yes` beside the args) is not asked what the daemon takes it
 * for an answer to (command.Yes): no question, so none of the above. It needs the gesture as
 * before, and whatever the daemon asks all the same is asked here.
 *
 * A `cf:fetch` (docs/notes/bridge-fetch.md) goes to PageService.ProxyFetch under the page's
 * file: the daemon makes the request, so the API's CORS rules do not apply. It
 * counts with the runs, `cf:cancel` and a new document abort it, and only its `invalid`,
 * `failed` and `timeout` answers reach the error strip.
 *
 * A `cf:read` or `cf:watch` is a resource a page may ask for (pluginsdk/pageapi): the frame's
 * `resources` answer it, the same reads and watches a self-contained page has as cfView
 * (components/files/framedResources.ts). They are the document's: they end with it, so one
 * that is not on screen, whose frame is gone, holds no stream. A failed one is an answer, with
 * the codes of cfView. The strip reports those that are the page's mistakes (READ_REPORTED),
 * not what is only away for now.
 *
 * A run that saved a file (file.export) is shown to the user too, with a way to the file
 * (stores/pageSaved.ts); every other answer goes to the page only.
 *
 * Page storage (docs/notes/bridge-fix-storage.md, page-storage-per-file.md): `cf:ready`
 * carries the stored map and every `cf:store` goes to the daemon: the page file's storage
 * (PageService.PageStorage/SetPageStorage {path}) whichever thread the page acts for. One
 * call at a time per storage, in the order sent;
 * every other frame of that storage (a card and a tab of the same file) hears the map after,
 * and the daemon's page source names the page (storage_paths) to every client, so another
 * window's frames read it again (applyPageStorageEvent); bridge.js tells the page which of its
 * keys changed (cf.storage(prefix).onChange; docs/notes/page-storage-change-event.md).
 * The storage is the frame's page's, so a document of the page that goes on to another file
 * of its own in the frame keeps it.
 *
 * A page check's copy (`check`; docs/notes/page-self-check.md) answers as any frame does, but
 * nobody is at it: a verb that is not read-only is refused `gesture` whatever the frame's
 * focus says, since most such verbs run unasked. Every refusal is reported (a `gesture` too:
 * the page did that on load), its runs, fetches and ready are counted in flight, its
 * cf.storage writes are kept in the page's copy and never saved, and it never asks the user.
 *
 * The daemon has the last word on a page's access (docs/notes/page-access-live.md): a run
 * names its page (pageContext's pagePath), and Invoke refuses it unless the page is trusted
 * now. A refusal for the page's access (that one, PageService's, a storage that cannot be read
 * at ready) tells the page the truth and calls `onStale` once, so the frame reads its grant
 * again and makes a new host under it.
 */
import { listCommands, type CommandView, type UiContextView } from "@/api/command";
import { bridgeErrorOf } from "@/api/bridge";
import { getPageFileStorage, proxyPageFetch, refusedPageOf, setPageFileStorage, type PageEventView, type PageStorageValues } from "@/api/page";
import type { ProxyFetchCall } from "@/api/proxyFetch";
import type { PageErrorCode } from "@/pagelib/operations";
import type { FramedResources, ResourceCall } from "@/components/files/framedResources";
import {
  BRIDGE_LIMITS,
  errorResult,
  fetchCall,
  fetchResult,
  fillPageArgs,
  isBridgeSource,
  jsonSafe,
  needsGesture,
  needsThread,
  NOT_TRUSTED,
  okResult,
  parsePageMessage,
  readyMessage,
  unknownVerb,
  yesInArgs,
  type BridgeError,
  type BridgeErrorCode,
  type CallId,
  type EventMessage,
  type PageMessage,
  type PendingMessage,
  type ReadyMessage,
  type ResourceMessage,
  type ResourceValue,
  type ResultMessage,
  type ResumeMessage,
  type StorageMessage,
} from "@/lib/bridge";
import { REPORTED_CODES, type PageError } from "@/lib/pageErrors";
import { tildify } from "@/lib/path";
import { Code, ConnectError } from "@connectrpc/connect";
import { publishedTheme } from "@/lib/theme";
import { bridgeSources } from "./bridgeSources";
import { invokeConfirmed } from "./commands";
import { requestConfirm, withdrawConfirm, type ConfirmRequest } from "./confirm";
import { isAbort } from "@/api/stream";
import { emptyContext } from "./context";
import { noticePageResult } from "./pageSaved";
import { useThreadsStore } from "./threads";

declare global {
  interface Window {
    /**
     * Dev/test hook (dev builds only): the live hosts, their subscriptions and every post
     * so far, so e2e can see a closed card's frame let go of everything.
     */
    __cfBridge?: { hosts: number; subscriptions: number; posts: number };
  }
}

/** The dev hook's counters; null in a production build. */
const dev = import.meta.env.DEV ? (window.__cfBridge ??= { hosts: 0, subscriptions: 0, posts: 0 }) : null;

/** How long a subscription gathers a burst of changes before it posts. */
export const BRIDGE_DEBOUNCE_MS = 50;

/**
 * How often a frame may ask the user after questions it got no yes to: the gap after one,
 * and how many in a minute before it waits for the oldest to age out. A yes holds nothing
 * back, so a page's second button works right after the first one's yes; the dialog's own
 * guards (ConfirmDialog) keep the press that gave that yes from answering the next.
 */
export const PAGE_ASKS = { gapMs: 5000, perMinute: 3 };

/** The longest name a question quotes. */
const QUOTED_NAME_CHARS = 80;

/** A name the page can choose, quoted and short, so it cannot pass for the dialog's own words. */
function quotedName(name: string): string {
  return JSON.stringify(name.length > QUOTED_NAME_CHARS ? `${name.slice(0, QUOTED_NAME_CHARS)}…` : name);
}

/**
 * What a page's call runs in: its thread and nothing else, which is what the CLI inside
 * that thread sends (UiContext.active_view's proto comment; docs/notes/bridge-1-daemon.md),
 * and the origin that tells the two apart (docs/notes/settings-user-only.md). The page
 * cannot change it: the host builds this. A verb on a worktree or terminal takes it in its
 * args, as from the CLI.
 */
export function pageContext(threadId: string, pagePath: string): UiContextView {
  // threadId is "" for a page no thread owns: the context of the CLI outside any thread. The
  // daemon runs the call only while the page it names is trusted (docs/notes/page-access-live.md).
  return { ...emptyContext, activeView: "", activeThreadId: threadId, origin: "page", pagePath };
}

/** The codes of a fetch's answer the strip reports: not `unavailable` (no bridge, which the page shows itself). */
const FETCH_REPORTED: ReadonlySet<BridgeErrorCode> = new Set(["invalid", "failed", "timeout"]);

/** The codes of a read or a watch the strip reports. */
const READ_REPORTED: ReadonlySet<BridgeErrorCode | PageErrorCode> = new Set(["invalid", "failed", "too-large", "too-many"]);

export type HostMessage = ReadyMessage | ResultMessage | ResourceMessage | EventMessage | PendingMessage | ResumeMessage | StorageMessage;

/** Each page file's storage calls, by path, chained so the daemon sees writes and reads in the order sent. */
const storageChains = new Map<string, Promise<unknown>>();
/** The live hosts of each page file, told its storage after another one wrote. */
const storageFrames = new Map<string, Set<(values: PageStorageValues) => void>>();

function onStorageChain<T>(key: string, call: () => Promise<T>): Promise<T> {
  const next = (storageChains.get(key) ?? Promise.resolve()).then(call);
  const tail = next.catch(() => undefined);
  storageChains.set(key, tail);
  void tail.then(() => {
    if (storageChains.get(key) === tail) storageChains.delete(key);
  });
  return next;
}

/** The files whose storage read for the daemon's news is queued and not started: one more is enough. */
const refreshing = new Set<string>();

/** Reads a page file's storage again on its chain and hands the map to every live frame of it. */
function refreshStorage(path: string): void {
  if (!storageFrames.has(path) || refreshing.has(path)) return;
  refreshing.add(path);
  const read = (): Promise<PageStorageValues> => {
    refreshing.delete(path);
    return getPageFileStorage(path);
  };
  void onStorageChain(path, read).then(
    (values) => {
      for (const hear of storageFrames.get(path) ?? []) hear(values);
    },
    // A storage the page may no longer read: its frame hears that from its own calls.
    () => undefined,
  );
}

/**
 * The daemon's page source (docs/notes/page-storage-change-event.md): a page whose storage a
 * write changed in any client (another window, another GUI, this one), or after a reconnect
 * every page, is read again for the frames that show it here. A frame is handed the whole
 * map, as after a write in this window; bridge.js tells the page only of keys whose value it
 * changed, so the writer's own frames and a repeat of this window's news change nothing.
 */
export function applyPageStorageEvent(ev: Pick<PageEventView, "storagePaths" | "all">): void {
  if (ev.all) {
    for (const path of [...storageFrames.keys()]) refreshStorage(path);
    return;
  }
  for (const path of ev.storagePaths) refreshStorage(path);
}

/**
 * What a page may do (docs/notes/page-ownership-gui.md): everything, for the page at its
 * resolved `path` (PageAccess.path), as `thread`, the thread it acts for ("" for none); or
 * nothing, every call refused with `error`, which the footer shows and the error strip does not.
 */
export type PageBridge = { kind: "trusted"; path: string; thread: string } | { kind: "refused"; error: BridgeError };

/** Whether a PageService error is the daemon's refusal of the page: its trust changed since this frame was told. */
function isTrustError(err: unknown): boolean {
  return err instanceof ConnectError && err.code === Code.PermissionDenied;
}

/** A PageService error as the page sees it. */
function pageErrorOf(err: unknown): BridgeError {
  return isTrustError(err) ? NOT_TRUSTED : bridgeErrorOf(err);
}

/** The daemon's refusal of a verb whose thread arg defaults to the caller's thread, which a page no thread owns has not got. */
const NO_ACTIVE_THREAD = "(default: the active thread; there is none)";

/** No code: the refusals the error strip does not show. */
const QUIET: ReadonlySet<never> = new Set<never>();

export interface BridgeHost {
  /** The frame fired load: a document without the script, unless it said hello since the last load, starts over. */
  loaded: () => void;
  /** A message from the frame's own window (the caller checked `event.source`, origin and nonce). */
  receive: (data: unknown) => void;
  /** The frame unmounts: stop everything. */
  dispose: () => void;
}

export interface BridgeFrame {
  /** What the page may do, for the host's life. */
  page: PageBridge;
  /** The page's file name, quoted under "Asked by" in a confirmation. */
  pageName: string;
  /** Whether the user is in this frame now (lib/frameAttention.ts). */
  userPresent: () => boolean;
  /** Posts to the frame's window. */
  post: (msg: HostMessage) => void;
  /** The reads and watches of one document of the trusted page at path (components/files/framedResources.ts). */
  resources: (path: string, answer: (values: ResourceValue[]) => void, lost: () => void) => FramedResources;
  /**
   * Hears each error the page is answered with whose code the strip reports
   * (lib/pageErrors.ts REPORTED_CODES), for the current document only.
   */
  onError?: (e: Omit<PageError, "count">) => void;
  /**
   * The daemon refused a call for what the host acts under (the page's trust changed in
   * another window or the CLI): the frame's grant should be read again, and a new host
   * follows it. Once.
   */
  onStale?: () => void;
  /** A page check's copy (lib/pageCheck.ts): what the page does is counted, and only its reads run. */
  check?: BridgeCheck;
}

/** What a page check counts of the bridge (lib/pageCheck.ts PageCheckTap). */
export interface BridgeCheck {
  busy: (delta: 1 | -1) => void;
  call: () => void;
  stored: () => void;
}

export function createBridgeHost(frame: BridgeFrame): BridgeHost {
  const { page } = frame;
  /** The thread the page's calls run in, "" for none. */
  const tid = page.kind === "trusted" ? page.thread : "";
  /** The document now in the frame; a reply for an older one is dropped. */
  let doc = 0;
  let disposed = false;
  const subs = new Map<CallId, () => void>();
  let commands: Promise<readonly CommandView[]> | null = null;
  /** The frame's questions, in all its documents: whether one is open, and when each one that
   * ended without a yes in the last minute ended (PAGE_ASKS holds the next back by those). */
  const asks = { open: false, unanswered: [] as number[] };
  /** The runs whose question is open or queued, by call id: cancel declines it. */
  const asking = new Map<CallId, { cancelled: boolean; req: ConfirmRequest }>();
  /** The document's runs in flight, by call id: cancel and a new document abort them. */
  const running = new Map<CallId, AbortController>();
  /** The document's reads and watches, from its first one on. */
  let resources: FramedResources | null = null;
  /** The reads not answered yet and the watches, by call id; `waiting`: nothing came for it so far. */
  const reading = new Map<CallId, { kind: ResourceCall["kind"]; call: string; waiting: boolean }>();
  /** Whether a document said hello since the frame's last load. */
  let greeted = false;
  /** Whether onStale was called. */
  let staleSaid = false;
  const stale = () => {
    if (disposed || staleSaid) return;
    staleSaid = true;
    frame.onStale?.();
  };
  const hearStorage = (values: PageStorageValues) => {
    post(doc, { type: "cf:storage", values });
  };
  // Hear other frames' writes to the page's storage.
  if (page.kind === "trusted") {
    const frames = storageFrames.get(page.path) ?? new Set();
    storageFrames.set(page.path, frames.add(hearStorage));
  }
  const leaveStorage = () => {
    if (page.kind !== "trusted") return;
    const frames = storageFrames.get(page.path);
    frames?.delete(hearStorage);
    if (frames?.size === 0) storageFrames.delete(page.path);
  };

  const post = (forDoc: number, msg: HostMessage) => {
    if (disposed || forDoc !== doc) return;
    if (dev) dev.posts++;
    frame.post(msg);
  };
  if (dev) dev.hosts++;

  /** Answers a call with an error, and reports it when the strip shows such errors. */
  const fail = (
    forDoc: number,
    id: CallId,
    call: string,
    error: BridgeError,
    declined?: { message: string; resultJson: string } | null,
    reported: ReadonlySet<BridgeErrorCode> = REPORTED_CODES,
  ) => {
    if (disposed || forDoc !== doc) return;
    post(forDoc, errorResult(id, error, declined));
    if (frame.check || reported.has(error.code)) frame.onError?.({ call, code: error.code, message: error.message, atMs: Date.now() });
  };

  const listed = (path: string): Promise<readonly CommandView[]> => {
    commands ??= Promise.resolve()
      .then(() => listCommands(pageContext(tid, path), { includeUnavailable: true }))
      .catch((err: unknown) => {
      // Asked again by the next ready or run.
      commands = null;
      throw err;
    });
    return commands;
  };

  const ready = (forDoc: number) => {
    if (page.kind === "refused") {
      post(forDoc, readyMessage({ kind: "none", refusal: page.error.message }, publishedTheme(), []));
      return;
    }
    const { path } = page;
    frame.check?.busy(1);
    const access = tid ? { kind: "thread" as const, thread: { id: tid, name: useThreadsStore.getState().byId[tid]?.name ?? "" } } : { kind: "page" as const };
    const verbs = listed(path).then(
      (cmds) => cmds,
      () => [],
    );
    // A storage the daemon cannot read now reads as empty; a write still goes through. The
    // grant is read again: the page may have lost its trust meanwhile.
    const storage = onStorageChain(path, () => getPageFileStorage(path)).catch(() => {
      stale();
      return {};
    });
    void Promise.all([verbs, storage]).then(([cmds, values]) => {
      const readOnly = cmds.filter((c) => c.readOnly).map((c) => c.name);
      post(forDoc, readyMessage(access, publishedTheme(), readOnly, values, cmds.map((c) => c.name)));
      frame.check?.busy(-1);
    });
  };

  const store = (forDoc: number, id: CallId, key: string, value: string | null) => {
    if (page.kind === "refused") {
      post(forDoc, errorResult(id, page.error));
      return;
    }
    const { path } = page;
    // A check's copy: the page has the write already (bridge.js applies it at once); it is not saved.
    if (frame.check) {
      frame.check.stored();
      post(forDoc, okResult(id, { message: "", resultJson: "" }));
      return;
    }
    void onStorageChain(path, () => setPageFileStorage(path, key, value)).then(
      (values) => {
        post(forDoc, okResult(id, { message: "", resultJson: "" }));
        for (const hear of storageFrames.get(path) ?? []) if (hear !== hearStorage) hear(values);
      },
      async (err: unknown) => {
        if (isTrustError(err)) stale();
        post(forDoc, errorResult(id, pageErrorOf(err)));
        // The page applied the write already: put back what is stored.
        const values = await onStorageChain(path, () => getPageFileStorage(path)).catch(() => null);
        if (values) post(forDoc, { type: "cf:storage", values });
      },
    );
  };

  /** Ends a read or a watch of the page's, or forgets one that was answered for good. */
  const endResource = (id: CallId) => {
    const r = reading.get(id);
    if (!r) return;
    reading.delete(id);
    resources?.stop(id);
    if (r.waiting) frame.check?.busy(-1);
    if (r.kind === "watch" && dev) dev.subscriptions--;
  };

  /** Aborts the document's runs, stops its subscriptions and takes back its questions. */
  const stopAll = () => {
    for (const c of running.values()) c.abort();
    running.clear();
    for (const stop of subs.values()) stop();
    if (dev) dev.subscriptions -= subs.size;
    subs.clear();
    for (const id of [...reading.keys()]) endResource(id);
    resources?.close();
    resources = null;
    for (const call of asking.values()) withdrawConfirm(call.req);
    asking.clear();
  };

  /** A page gave up on a run: its Invoke is aborted, and its question, open or queued, declined. */
  const cancel = (id: CallId) => {
    endResource(id);
    running.get(id)?.abort();
    const call = asking.get(id);
    if (!call) return;
    call.cancelled = true;
    withdrawConfirm(call.req);
  };

  /** Why this frame may not open a new question now, or null. */
  const askRefusal = (): string | null => {
    const now = Date.now();
    const noes = (asks.unanswered = asks.unanswered.filter((at) => now - at < 60_000));
    if (asks.open) return "this page already has a question open; wait for the answer";
    const last = noes.at(-1);
    const capped = noes.length >= PAGE_ASKS.perMinute ? noes[noes.length - PAGE_ASKS.perMinute] : undefined;
    const wait = Math.max(last === undefined ? 0 : last + PAGE_ASKS.gapMs - now, capped === undefined ? 0 : capped + 60_000 - now);
    if (wait > 0) return `this page is asking too often; ask again in ${String(Math.ceil(wait / 1000))} s`;
    return null;
  };

  /** Puts a question to the user: the answer, a no if the page gave up on it first. */
  const question = async (forDoc: number, id: CallId, req: ConfirmRequest): Promise<boolean> => {
    // A check never asks: what needs a yes is not tried.
    if (frame.check) return false;
    const call = { cancelled: false, req };
    asking.set(id, call);
    asks.open = true;
    post(forDoc, { type: "cf:pending", id, reason: "confirm" });
    let yes = false;
    try {
      yes = (await requestConfirm(req)) && !call.cancelled;
      return yes;
    } finally {
      asks.open = false;
      // Only a question the user did not say yes to is the spam the gap and the cap are for.
      if (!yes) asks.unanswered.push(Date.now());
      if (asking.get(id) === call) asking.delete(id);
    }
  };

  /** Why a call in flight cannot start now (a duplicate id, past the cap), or null. */
  const refusal = (id: CallId): BridgeError | null => {
    if (running.has(id)) return { code: "invalid", message: `a call with id ${String(id)} is already running` };
    if (running.size >= BRIDGE_LIMITS.runs) return { code: "invalid", message: `too many calls at once (${String(BRIDGE_LIMITS.runs)}); wait for one to finish` };
    return null;
  };

  /** Who asks, under the confirmation's "Asked by": the page and its thread, or the page's file when it has none. */
  const callerDetail = (path: string): string => {
    const name = `Page ${quotedName(frame.pageName)}`;
    return tid ? `${name} in thread ${quotedName(useThreadsStore.getState().byId[tid]?.name || tid)}` : `${name} at ${tildify(path)}`;
  };

  const run = async (forDoc: number, { id, verb, args, yes }: Extract<PageMessage, { kind: "run" }>, present: boolean) => {
    frame.check?.call();
    if (page.kind === "refused") {
      fail(forDoc, id, verb, page.error, null, QUIET);
      return;
    }
    const { path } = page;
    const refused = refusal(id);
    if (refused) {
      fail(forDoc, id, verb, refused);
      return;
    }
    const abort = new AbortController();
    running.set(id, abort);
    frame.check?.busy(1);
    const asked = { declined: false, refused: null as BridgeError | null, started: false };
    try {
      const cmds = await listed(path).catch(() => []);
      const spec = cmds.find((c) => c.name === verb);
      // A name that is no command says so, not that it needs a click (the daemon would say the
      // same after one). No list (the daemon did not answer) leaves the name to the daemon.
      if (cmds.length > 0 && !spec) {
        fail(forDoc, id, verb, unknownVerb(verb));
        return;
      }
      if (!present && !spec?.readOnly) {
        fail(forDoc, id, verb, needsGesture(verb));
        return;
      }
      if ("yes" in args && spec && !spec.args.some((a) => a.name === "yes")) {
        fail(forDoc, id, verb, yesInArgs(verb));
        return;
      }
      const cwd = tid ? (useThreadsStore.getState().byId[tid]?.worktreePath ?? "") : "";
      const callArgs = spec ? fillPageArgs(args, spec.args, { threadId: tid, cwd }) : args;
      if (abort.signal.aborted) return;
      const res = await invokeConfirmed(verb, callArgs, pageContext(tid, path), undefined, {
        signal: abort.signal,
        ...(yes && { yes }),
        ask: async (req) => {
          // A later stage of a run is the same question going on, not a new one.
          const why = asked.started ? null : askRefusal();
          if (why !== null) {
            asked.refused = { code: "invalid", message: why };
            return false;
          }
          asked.started = true;
          const yes = await question(forDoc, id, { ...req, guarded: true, caller: "a page", callerDetail: callerDetail(path) });
          if (!yes) asked.declined = true;
          else post(forDoc, { type: "cf:resume", id });
          return yes;
        },
      });
      if (asked.refused) fail(forDoc, id, verb, asked.refused);
      else if (asked.declined) fail(forDoc, id, verb, { code: "declined", message: "the user declined" }, res);
      else {
        post(forDoc, okResult(id, res ?? { message: "", resultJson: "" }));
        // The saved file's notice opens it in the thread's panel: a page with no thread has none.
        if (tid) noticePageResult(tid, verb, res);
      }
    } catch (err) {
      // An aborted call's page gave up on it, or is gone: nobody to answer.
      if (abort.signal.aborted && isAbort(err)) return;
      // The daemon would not run a call of a page that is no longer trusted (another window
      // or the CLI stopped it): say so, and read the grant again so the frame follows.
      if (refusedPageOf(err)) {
        stale();
        fail(forDoc, id, verb, NOT_TRUSTED, null, QUIET);
        return;
      }
      const e = bridgeErrorOf(err);
      // A verb that acts on the caller's thread by default, from a page that has none.
      if (!tid && e.message.includes(NO_ACTIVE_THREAD)) fail(forDoc, id, verb, { code: "unavailable", message: `${needsThread(verb).message} unless its args name the thread: ${e.message}` });
      else fail(forDoc, id, verb, e);
    } finally {
      if (running.get(id) === abort) running.delete(id);
      frame.check?.busy(-1);
    }
  };

  const fetch = async (forDoc: number, m: Extract<PageMessage, { kind: "fetch" }>) => {
    const call = fetchCall(m.url);
    frame.check?.call();
    if (page.kind === "refused") {
      fail(forDoc, m.id, call, page.error, null, QUIET);
      return;
    }
    const refused = refusal(m.id);
    if (refused) {
      fail(forDoc, m.id, call, refused, null, FETCH_REPORTED);
      return;
    }
    const abort = new AbortController();
    running.set(m.id, abort);
    frame.check?.busy(1);
    const req: ProxyFetchCall = { url: m.url, method: m.method, headers: m.headers, body: m.body, timeoutMs: m.timeout };
    try {
      post(forDoc, fetchResult(m.id, await proxyPageFetch(page.path, req, { signal: abort.signal })));
    } catch (err) {
      if (abort.signal.aborted && isAbort(err)) return;
      if (isTrustError(err)) stale();
      fail(forDoc, m.id, call, pageErrorOf(err), null, FETCH_REPORTED);
    } finally {
      if (running.get(m.id) === abort) running.delete(m.id);
      frame.check?.busy(-1);
    }
  };

  const unsubscribe = (id: CallId) => {
    const stop = subs.get(id);
    if (!stop) return;
    stop();
    subs.delete(id);
    if (dev) dev.subscriptions--;
  };

  const on = (forDoc: number, id: CallId, source: string) => {
    const call = `cf.on("${source}")`;
    frame.check?.call();
    if (page.kind === "refused") {
      fail(forDoc, id, call, page.error, null, QUIET);
      return;
    }
    if (!isBridgeSource(source)) {
      fail(forDoc, id, call, { code: "invalid", message: `no source ${source}` });
      return;
    }
    // The page's own thread, if it has one. Every other source is app-wide.
    if (source === "thread" && !tid) {
      fail(forDoc, id, call, needsThread(call));
      return;
    }
    unsubscribe(id);
    if (subs.size >= BRIDGE_LIMITS.subscriptions) {
      fail(forDoc, id, call, { code: "invalid", message: `too many subscriptions (${String(BRIDGE_LIMITS.subscriptions)}); end one with cf.off first` });
      return;
    }
    const spec = bridgeSources[source];
    const why = spec.unavailable?.() ?? null;
    if (why !== null) {
      fail(forDoc, id, call, { code: "unavailable", message: why });
      return;
    }
    const send = (event: unknown) => {
      post(forDoc, { type: "cf:event", id, source, event: jsonSafe(event) });
    };
    let last: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const queue: unknown[] = [];
    const flush = () => {
      timer = undefined;
      if (spec.snapshot) {
        const now = spec.snapshot(tid);
        if (now === undefined) return;
        const text = JSON.stringify(now);
        if (text === last) return;
        last = text;
        send(now);
        return;
      }
      for (const ev of queue.splice(0)) send(ev);
    };
    const stop = spec.subscribe(tid, (event) => {
      if (!spec.snapshot) queue.push(event);
      timer ??= setTimeout(flush, BRIDGE_DEBOUNCE_MS);
    });
    subs.set(id, () => {
      stop();
      clearTimeout(timer);
    });
    if (dev) dev.subscriptions++;
    // The state as it is now, before any change.
    if (spec.snapshot) flush();
  };

  /** What came for reads and watches goes to the page, and a failure the page should hear of to its strip. */
  const answerResources = (forDoc: number, values: ResourceValue[], callOf: (id: CallId) => string, reported = READ_REPORTED) => {
    if (disposed || forDoc !== doc) return;
    post(forDoc, { type: "cf:resource", values });
    for (const { id, result } of values) {
      if (result.ok) continue;
      const code = result.code ?? "failed";
      if (frame.check || (!result.revoked && reported.has(code))) frame.onError?.({ call: callOf(id), code, message: result.error, atMs: Date.now() });
    }
  };

  const resource = (forDoc: number, m: ResourceCall) => {
    const call = `cf.${m.kind}(${JSON.stringify(m.name)})`;
    frame.check?.call();
    if (page.kind === "refused") {
      answerResources(forDoc, [{ id: m.id, result: { ok: false, code: "unavailable", error: page.error.message } }], () => call, QUIET);
      return;
    }
    if (reading.has(m.id)) return;
    reading.set(m.id, { kind: m.kind, call, waiting: true });
    // A check waits for a read, and for the first value of a watch.
    frame.check?.busy(1);
    if (m.kind === "watch" && dev) dev.subscriptions++;
    resources ??= frame.resources(page.path, (came) => {
      const values = came.filter(({ id }) => reading.has(id));
      if (values.length === 0) return;
      answerResources(forDoc, values, (id) => reading.get(id)?.call ?? "");
      for (const { id } of values) {
        const r = reading.get(id);
        if (r?.kind === "read") endResource(id);
        else if (r?.waiting) {
          r.waiting = false;
          frame.check?.busy(-1);
        }
      }
    }, stale);
    resources.start(m);
  };

  /** The document now in the frame is a new one: drop everything the last one had. */
  const startOver = () => {
    doc++;
    stopAll();
  };

  /** Acts on one call of the document now in the frame. */
  const dispatch = (m: Exclude<PageMessage, { kind: "hello" | "bye" }>) => {
    const forDoc = doc;
    switch (m.kind) {
      case "run":
        // Now, not after the await for the verb's spec.
        // Nobody is at a page check, whatever took the hidden window's focus.
        void run(forDoc, m, !frame.check && frame.userPresent());
        return;
      case "on":
        on(forDoc, m.id, m.source);
        return;
      case "off":
        unsubscribe(m.id);
        return;
      case "store":
        store(forDoc, m.id, m.key, m.value);
        return;
      case "cancel":
        cancel(m.id);
        return;
      case "read":
      case "watch":
        resource(forDoc, m);
        return;
      case "unwatch":
        endResource(m.id);
        return;
      case "fetch":
        void fetch(forDoc, m);
        return;
      case "bad":
        fail(forDoc, m.id, m.call, { code: "invalid", message: m.message });
        return;
    }
  };

  return {
    loaded: () => {
      if (disposed) return;
      if (greeted) greeted = false;
      else startOver();
    },
    receive: (data) => {
      if (disposed) return;
      const m = parsePageMessage(data);
      if (!m) return;
      switch (m.kind) {
        case "hello":
          startOver();
          greeted = true;
          ready(doc);
          return;
        case "bye":
          startOver();
          return;
      }
      dispatch(m);
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      stopAll();
      leaveStorage();
      if (dev) dev.hosts--;
    },
  };
}

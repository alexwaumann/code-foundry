/**
 * The host side of the bridge: one per mounted HtmlFrame. A page shown in a thread asks
 * through `/cf/v1/bridge.js`; this answers. `cf:run` runs a plugin's own command as the page's act
 * (api/pageAct.ts), with the args that the CLI inside the owning thread would send (fillPageArgs),
 * so a page never talks to the API. The message shapes are lib/bridge.ts's.
 *
 * The frame (HtmlFrame) hands on only messages from its own window, at its origin, with its
 * nonce; `cf:ready` answers `cf:hello` and nothing else.
 *
 * Every new document in the frame starts over: its predecessor's reads and waits are aborted, an
 * action of its that has begun goes on and the user hears how it ends (stores/leftAction.ts), its
 * watches stop, its errors are cleared (onDocument), a confirmation it opened is cancelled and answers still on their way
 * to it are dropped. A document says hello as its script starts and bye as it goes
 * (pagehide); a load with no hello since the one before is a document without the script
 * (a link followed elsewhere) and starts over too. dispose (the frame unmounts) does the
 * same for good. An untrusted page gets a ready with no thread and no verbs, and
 * every call refused, whichever thread owns it.
 *
 * Limits (BRIDGE_LIMITS): BRIDGE_LIMITS.runs runs in flight per document, a run
 * id unique among them; past that a call is refused `too-many`. A page that gives up on a run (`cf:cancel`) aborts its Invoke, so the
 * plugin's command ends with it, and so does its question if the daemon asked one.
 *
 * cf.run runs what cf:ready names: a plugin's own commands (plugin.<name>.<command>), which
 * change something, so each needs the page's click or key (BridgeFrame.press, as PageGesture
 * judges it): past that it answers `gesture`. A name that is no such command is answered
 * `invalid` first, gesture or not, with what to call instead: cf:ready names every one, so the
 * page sends such a call here instead of asking for a click it does not need. The daemon keeps
 * the question of a run that has to ask the user (InvokeCommandResponse.asked) and runs the call
 * it was about on the window's yes. The run tells the page (`cf:pending`) as its question is
 * queued, so the page's clock stops until the answer (`cf:resume`); a page that gives up
 * (`cf:cancel`), or goes, takes its question with it, declined, and the command never runs.
 * A question is guarded (stores/confirm.ts) and goes when the daemon lets it go. A frame has one
 * open at a time. A question the user did not say yes to (a no, a dismiss, the page giving up)
 * holds the next back PAGE_ASKS.gapMs, and PAGE_ASKS.perMinute of those in a minute hold it back
 * until the oldest is a minute old: past those a call is refused `unavailable`, with the seconds
 * to wait. A yes holds nothing back. These last across its documents, and the daemon keeps the
 * same for the page's runs in every window.
 *
 * A page that says yes up front (`yes` beside the args) is not asked what the daemon takes it
 * for an answer to (command.Yes): no question, so none of the above. It needs the gesture as
 * before, and whatever the daemon asks all the same is asked here.
 *
 * A `cf:invoke` is an action or a navigation that pluginsdk/pageapi declares. It takes the way of
 * a self-contained page's (components/page/artifactResources.ts), with the gesture and the limits
 * on questions that a run has here.
 *
 * A page that was written for an earlier version (lib/outdatedPage.ts) says so in its hello, and
 * the frame hears of it once the page asks for anything (`onOutdated`).
 *
 * A `cf:fetch` goes to PageService.Fetch under the page's file: the daemon makes the
 * request, so the API's CORS rules do not apply. It counts with the runs, and `cf:cancel`
 * and a new document abort it.
 *
 * A `cf:read` or `cf:watch` is a resource a page may ask for (pluginsdk/pageapi): the frame's
 * `resources` answer it, the same reads and watches a self-contained page has as cfView
 * (components/page/framedResources.ts). They are the document's: they end with it, so one
 * that is not on screen, whose frame is gone, holds no stream. A failed one is an answer, with
 * the codes of cfView. The strip reports those that are the page's mistakes (READ_REPORTED),
 * not what is only away for now.
 *
 * An action that wrote a file (file.write, page.export) is shown to the user too, with a way to the file
 * (stores/pageSaved.ts); every other answer goes to the page only.
 *
 * Page storage: `cf:ready` carries the stored map and every `cf:store` goes to the daemon: the
 * page file's storage (PageService.Store, by its path) whichever thread the page
 * acts for. One call at a time per storage, in the order sent; every other frame of that storage
 * (a card and a tab of the same file) hears the map after, and the daemon's page source names the
 * page (storage_paths) to every client, so another window's frames read it again
 * (applyPageStorageEvent); bridge.js tells the page which of its keys changed
 * (cf.storage(prefix).onChange). The storage is the frame's page's, so a document of the page that
 * goes on to another file of its own in the frame keeps it. A write outlives its document: one
 * that comes after cf:bye, or after dispose, is what the page saved as it went (`pagehide`), and
 * is kept like any other.
 *
 * A page check's copy (`check`) answers as any frame does, but nobody is at it: a verb that
 * is not read-only is refused `gesture` whatever the frame's focus says, since most such
 * verbs run unasked. Every refusal is reported (a `gesture` too: the page did that on load),
 * its runs, fetches and ready are counted in flight, its cf.storage writes are kept in the
 * page's copy and never saved, and it never asks the user.
 *
 * The daemon has the last word on a page's access: a run names its page (InvokeCommandRequest.page),
 * and Invoke refuses it unless the page is trusted now. A refusal for the page's
 * access (that one, PageService's, a storage that cannot be read at ready) tells the page the
 * truth and calls `onStale` once, so the frame reads its grant again and makes a new host
 * under it.
 */
import { confirmButtonLabel, listCommands, whyNoCommand, type CommandView, type UiContextView } from "@/api/command";
import { artifactActions } from "@/api/artifactActions";
import { isGitOpFailure, isGitOpResult } from "@/api/gitops";
import { getPageFileStorage, proxyPageFetch, refusedPageOf, setPageFileStorage, type PageEventView, type PageStorageValues } from "@/api/page";
import { actPage, answerPage, settledReply, type PageActView, type PageAskView } from "@/api/pageAct";
import { htmlPageRef } from "@/api/pageRef";
import type { ProxyFetchCall } from "@/api/proxyFetch";
import { failed, pageFailure, restartedBeforeAnswer } from "@/api/pageFailure";
import type { PageErrorCode } from "@/pagelib/operations";
import type { PageFailure, PageResult } from "@/pagelib/result";
import type { FramedResources, ResourceCall } from "@/components/page/framedResources";
import type { QuestionGate } from "@/components/plugin/pageAction";
import { PageGesture, questionAnswer, type GestureAction, type PageSight } from "@/components/plugin/pageGesture";
import { pageOperations } from "@/api/pageOperations";
import {
  appCommand,
  BRIDGE_LIMITS,
  declinedRun,
  fetchCall,
  fetchResult,
  fillPageArgs,
  needsGesture,
  needsThread,
  NOT_TRUSTED,
  parsePageMessage,
  readyMessage,
  runResult,
  runsAsOperation,
  unknownAction,
  unknownVerb,
  yesInArgs,
  type CallId,
  type PageMessage,
  type PendingMessage,
  type ReadyMessage,
  type ResourceMessage,
  type ResourceValue,
  type ResultMessage,
  type ResumeMessage,
  type StorageMessage,
} from "@/lib/bridge";
import { NEEDS_UPDATE } from "@/lib/outdatedPage";
import { READ_REPORTED, REPORTED_CODES, type PageError } from "@/lib/pageErrors";
import { tildify } from "@/lib/path";
import { Code, ConnectError } from "@connectrpc/connect";
import { publishedTheme } from "@/lib/theme";
import { commandTitle } from "./commands";
import { onQuestionClose } from "./askedDialog";
import { questionShown, requestConfirm, type ConfirmRequest } from "./confirm";
import { onDaemonLost } from "./health";
import { isAbort } from "@/api/stream";
import { emptyContext } from "./context";
import { tellEnd } from "./leftAction";
import { noticePageResult } from "./pageSaved";
import { useThreadsStore } from "./threads";
import { offerUndo } from "./undos";

declare global {
  interface Window {
    /**
     * Dev/test hook (dev builds only): the live hosts, their watches and every post
     * so far, so e2e can see a closed card's frame let go of everything.
     */
    __cfBridge?: { hosts: number; subscriptions: number; posts: number };
  }
}

/** The dev hook's counters; null in a production build. */
const dev = import.meta.env.DEV ? (window.__cfBridge ??= { hosts: 0, subscriptions: 0, posts: 0 }) : null;

/**
 * How often a frame may ask the user after questions it got no yes to: the gap after one,
 * and how many in a minute before it waits for the oldest to age out. A yes holds nothing
 * back, so a page's second button works right after the first one's yes; the dialog's own
 * guards (ConfirmDialog) keep the press that gave that yes from answering the next.
 */
export const PAGE_ASKS = { gapMs: 5000, perMinute: 3 };

/** The longest name a question quotes. */
const QUOTED_NAME_CHARS = 80;
/** How long after the user's answer to a frame's ask or pick it may act on: bridge.js's GESTURE_MS. */
const ANSWERED_MS = 5000;

/** A name the page can choose, quoted and short, so it cannot pass for the dialog's own words. */
function quotedName(name: string): string {
  return JSON.stringify(name.length > QUOTED_NAME_CHARS ? `${name.slice(0, QUOTED_NAME_CHARS)}…` : name);
}

/**
 * What a page is offered (Command.List): its thread and nothing else, which is what the CLI
 * inside that thread sends (UiContext.active_view's proto comment), and the origin that has the
 * daemon list what cf.run runs. The page cannot change it: the host builds this.
 */
export function pageContext(threadId: string): UiContextView {
  // threadId is "" for a page no thread owns: the context of the CLI outside any thread.
  return { ...emptyContext, activeView: "", activeThreadId: threadId, origin: "page" };
}

export type HostMessage = ReadyMessage | ResultMessage | ResourceMessage | PendingMessage | ResumeMessage | StorageMessage;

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
 * The daemon's page source: a page whose storage a write changed in any client (another
 * window, another GUI, this one), or after a reconnect every page, is read again for the
 * frames that show it here. A frame is handed the whole map, as after a write in this
 * window; bridge.js tells the page only of keys whose value it changed, so the writer's own
 * frames and a repeat of this window's news change nothing.
 */
export function applyPageStorageEvent(ev: Pick<PageEventView, "storagePaths" | "all">): void {
  if (ev.all) {
    for (const path of [...storageFrames.keys()]) refreshStorage(path);
    return;
  }
  for (const path of ev.storagePaths) refreshStorage(path);
}

/**
 * What a page may do: everything, for the page at its resolved `path` (PageAccess.path), as
 * `thread`, the thread it acts for ("" for none); or nothing, every call refused with `error`,
 * which the footer shows and the error strip does not.
 */
export type PageBridge = { kind: "trusted"; path: string; thread: string } | { kind: "refused"; error: PageFailure<never> };

/** Whether a PageService error is the daemon's refusal of the page: its trust changed since this frame was told. */
function isTrustError(err: unknown): boolean {
  return err instanceof ConnectError && err.code === Code.PermissionDenied;
}

/** A PageService error as the page sees it. */
function pageErrorOf(err: unknown): PageFailure<never> {
  return isTrustError(err) ? NOT_TRUSTED : pageFailure(err);
}

/** The daemon's refusal of a verb whose thread arg defaults to the caller's thread, which a page no thread owns has not got. */
const NO_ACTIVE_THREAD = "(default: the active thread; there is none)";

/** No code: the refusals the error strip does not show, as what is in its place says them. */
const QUIET: ReadonlySet<PageErrorCode> = new Set();

export interface BridgeHost {
  /** The frame fired load: a document without the script, unless it said hello since the last load, starts over. */
  loaded: () => void;
  /** A message from the frame's own window (the caller checked `event.source`, origin and nonce). */
  receive: (data: unknown) => void;
  /** The frame unmounts: stop everything. What the page stores as it goes is still kept (components/page/lastWrites.ts). */
  dispose: () => void;
}

export interface BridgeFrame {
  /** What the page may do, for the host's life. */
  page: PageBridge;
  /** The page's file name, quoted under "Asked by" in a confirmation. */
  pageName: string;
  /** Whether the user is in this frame now (lib/frameAttention.ts). */
  userPresent: () => boolean;
  /**
   * The real click or key that the message being handled came just after (PageHandle.press),
   * later ones higher, 0 for none: what lets a run act (PageGesture). Read as the message arrives.
   * null: the frame cannot tell (a browser's), and the user's presence lets a run act, as it is
   * all that the browser itself has.
   */
  press: () => number | null;
  /**
   * Whether the user can see the page now (PageHandle.sight). A page that is not shown acts on
   * nothing. Behind another tab the press it had ends, as a plugin's page's does when hidden: what
   * it does next needs a new click once it is back. Under the app's dialog, such as the question
   * for its own act, it keeps it: the yes there is as good as a click.
   */
  sight: () => PageSight;
  /** Posts to the frame's window. */
  post: (msg: HostMessage) => void;
  /** The reads, watches and actions of one document of the trusted page at path, whose actions run in thread (components/page/framedResources.ts). */
  resources: (path: string, thread: string, answer: (values: ResourceValue[]) => void, lost: () => void, gate: QuestionGate) => FramedResources;
  /**
   * Hears each error the page is answered with whose code the strip reports
   * (lib/pageErrors.ts REPORTED_CODES), for the current document only.
   */
  onError?: (e: Omit<PageError, "count">) => void;
  /** Another document is in the frame, or the one there went: the errors heard so far are over. */
  onDocument?: () => void;
  /** Whether the document is from before the bridge's present version and has asked the app for anything. */
  onOutdated?: (outdated: boolean) => void;
  /** The user said that such a page works as it is (PageAccessView.updateDismissed), read at each call. */
  updateDismissed?: () => boolean;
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
  let commands: Promise<readonly CommandView[]> | null = null;
  /** The frame's questions, in all its documents: whether one is open, and when each one that
   * ended without a yes in the last minute ended (PAGE_ASKS holds the next back by those). */
  const asks = { open: false, unanswered: [] as number[] };
  /** Whether the document in the frame was written for an earlier version. */
  let outdated = false;
  /** The runs whose question is open or queued, by call id: cancel declines it. */
  const asking = new Map<CallId, { cancelled: boolean; taken: AbortController }>();
  /** The document's runs and fetches in flight, by call id: cancel aborts them. A new document does
   * too, but for a run that `acts`: that one goes on, and the user hears how it ends (`left`).
   * `held`: a fetch's hold on the page's click (PageGesture.hold). */
  const running = new Map<CallId, { abort: AbortController; acts?: boolean; left?: true; held?: Pick<GestureAction, "end"> | undefined }>();
  /** What the document's clicks and keys let it do, which a new document starts over. */
  const gesture = new PageGesture();
  /** The document's reads, watches and actions, from its first one on. */
  let resources: FramedResources | null = null;
  /** The reads and actions not answered yet and the watches, by call id; `waiting`: nothing came for it so far. `held`: a read's
   * hold on the page's click, or an action that runs, which the next run may follow (PageGesture). */
  const reading = new Map<CallId, { kind: ResourceCall["kind"]; call: string; waiting: boolean; held?: Pick<GestureAction, "end"> | undefined; waits?: boolean; question?: boolean }>();
  /** When the user last answered, in the app's dialog or picker, an ask or pick of the document now
   * in the frame (what they made or picked, or work they started there that runs on). For as long
   * as bridge.js's own press lasts after it, the page may follow up on it, as after a click in the
   * frame, though the user is in the app's picker or just left it. */
  let answered = { doc: -1, at: Number.NEGATIVE_INFINITY };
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

  /** Answers a call, and reports a failure that the strip shows. */
  const answer = (forDoc: number, id: CallId, call: string, result: PageResult<unknown>, reported: ReadonlySet<PageErrorCode> = REPORTED_CODES) => {
    if (disposed || forDoc !== doc) return;
    post(forDoc, { type: "cf:result", id, result });
    if (!result.ok && (frame.check || reported.has(result.code))) frame.onError?.({ call, code: result.code, message: result.error, atMs: Date.now() });
  };
  /** Whether an action of this document is refused, as it may mean something else by now. */
  const heldBack = () => outdated && !frame.updateDismissed?.();

  const listed = (): Promise<readonly CommandView[]> => {
    commands ??= Promise.resolve()
      .then(() => listCommands(pageContext(tid), { includeUnavailable: true }))
      .catch((err: unknown) => {
      // Asked again by the next ready or run.
      commands = null;
      throw err;
    });
    return commands;
  };

  const ready = (forDoc: number) => {
    if (page.kind === "refused") {
      post(forDoc, readyMessage({ kind: "none", refusal: page.error.error }, publishedTheme()));
      return;
    }
    const { path } = page;
    frame.check?.busy(1);
    const access = tid ? { kind: "thread" as const, thread: { id: tid, name: useThreadsStore.getState().byId[tid]?.name ?? "" } } : { kind: "page" as const };
    const verbs = listed().then(
      (cmds) => cmds,
      () => [],
    );
    // A storage the daemon cannot read now reads as empty; a write still goes through. The
    // grant is read again: the page may have lost its trust meanwhile.
    const storage = onStorageChain(path, () => getPageFileStorage(path)).catch(() => {
      stale();
      return {};
    });
    // The daemon lists a page its plugins' commands alone, which are all that cf.run runs.
    void Promise.all([verbs, storage]).then(([cmds, values]) => {
      post(forDoc, readyMessage(access, publishedTheme(), values, cmds.map((c) => c.name)));
      frame.check?.busy(-1);
    });
  };

  const store = (forDoc: number, id: CallId, key: string, value: string | null) => {
    const stored = (result: PageResult<null>) => {
      post(forDoc, { type: "cf:result", id, result });
    };
    if (page.kind === "refused") {
      stored(page.error);
      return;
    }
    const { path } = page;
    // A check's copy: the page has the write already (bridge.js applies it at once); it is not saved.
    if (frame.check) {
      frame.check.stored();
      stored({ ok: true, data: null });
      return;
    }
    void onStorageChain(path, () => setPageFileStorage(path, key, value)).then(
      (values) => {
        stored({ ok: true, data: null });
        for (const hear of storageFrames.get(path) ?? []) if (hear !== hearStorage) hear(values);
      },
      async (err: unknown) => {
        if (isTrustError(err)) stale();
        stored(pageErrorOf(err));
        // The page applied the write already: put back what is stored.
        const values = await onStorageChain(path, () => getPageFileStorage(path)).catch(() => null);
        if (values) post(forDoc, { type: "cf:storage", values });
      },
    );
  };

  /** Ends a read, a watch or an action of the page's, or forgets one that was answered for good. */
  const endResource = (id: CallId) => {
    const r = reading.get(id);
    if (!r) return;
    reading.delete(id);
    r.held?.end();
    resources?.stop(id);
    if (r.waiting) frame.check?.busy(-1);
    if (r.kind === "watch" && dev) dev.subscriptions--;
  };

  /** Ends the document's reads and watches and takes back its questions. An action goes on. */
  const stopAll = () => {
    for (const call of running.values()) {
      if (call.acts) call.left = true;
      else call.abort.abort();
    }
    gesture.reset();
    running.clear();
    // First, as a call that is stopped by itself is one that the page gave up on.
    resources?.close();
    resources = null;
    for (const id of [...reading.keys()]) endResource(id);
    for (const call of asking.values()) call.taken.abort();
    asking.clear();
  };

  /** A page gave up on a run: its Invoke is aborted, and its question, open or queued, declined. */
  const cancel = (id: CallId) => {
    endResource(id);
    running.get(id)?.abort.abort();
    const call = asking.get(id);
    if (!call) return;
    call.cancelled = true;
    call.taken.abort();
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

  /** Puts a question to the user, and counts an answer that is no yes: only those are the spam the gap and the cap are for. */
  const asked = async <T>(ask: () => Promise<T>, yes: (answer: T) => boolean): Promise<T> => {
    asks.open = true;
    let agreed = false;
    try {
      const answer = await ask();
      agreed = yes(answer);
      return answer;
    } finally {
      asks.open = false;
      if (!agreed) asks.unanswered.push(Date.now());
    }
  };

  /** The same limits for a question of cf.invoke. */
  const gate: QuestionGate = async (ask) => {
    const why = askRefusal();
    return why === null ? asked(ask, (stopped) => stopped === null) : failed("unavailable", why);
  };

  /** A run's question: the answer, a no if the page gave up on it first. `taken` takes it back, open or waiting. */
  const confirm = async (forDoc: number, id: CallId, req: ConfirmRequest, taken: AbortController): Promise<boolean> => {
    // A check never asks: what needs a yes is not tried.
    if (frame.check) return false;
    const call = { cancelled: false, taken };
    asking.set(id, call);
    post(forDoc, { type: "cf:pending", id, reason: "confirm" });
    try {
      return await asked(async () => (await requestConfirm(req, taken.signal)) && !call.cancelled, (yes) => yes);
    } finally {
      if (asking.get(id) === call) asking.delete(id);
    }
  };

  /** Why a call in flight cannot start now (a duplicate id, past the cap), or null. */
  const refusal = (id: CallId): PageFailure | null => {
    if (running.has(id)) return failed("invalid", `a call with id ${String(id)} is already running`);
    if (running.size >= BRIDGE_LIMITS.runs) return failed("too-many", `too many calls at once (${String(BRIDGE_LIMITS.runs)}); wait for one to finish`);
    return null;
  };

  /** Who asks, under the confirmation's "Asked by": the page and its thread, or the page's file when it has none. */
  const callerDetail = (path: string): string => {
    const name = `Page ${quotedName(frame.pageName)}`;
    return tid ? `${name} in thread ${quotedName(useThreadsStore.getState().byId[tid]?.name || tid)}` : `${name} at ${tildify(path)}`;
  };

  /** The user's answer to the question of a run's act: null for a yes, otherwise why it does not go on. `later`: a question of a
   * call that the user said yes to already, which asks again since what it was about changed, and is no new one. */
  const askAbout = async (forDoc: number, id: CallId, verb: string, path: string, q: PageAskView, call: { left?: true }, later: boolean): Promise<PageFailure | null> => {
    if (call.left) return declinedRun(null);
    const why = later ? null : askRefusal();
    if (why !== null) return failed("unavailable", why);
    const title = q.title || commandTitle(verb);
    const req: ConfirmRequest = {
      title, message: q.message, confirmLabel: confirmButtonLabel(title, q.label), command: verb,
      guarded: true, caller: "a page", callerDetail: callerDetail(path),
      ...(q.tone === "success" || q.tone === "neutral" ? { tone: q.tone } : {}),
    };
    // It waits for the user however long they take. The daemon lets go of it when the page goes
    // (onQuestionClose), and with itself, when it goes before the user answers.
    const until: { lost: boolean; closed?: string } = { lost: false };
    const taken = new AbortController();
    const stopWatching = onDaemonLost(() => {
      until.lost = true;
      taken.abort();
    });
    const stopClose = onQuestionClose(q.id, (said) => {
      const shown = questionShown(req);
      until.closed = said;
      taken.abort();
      return shown;
    });
    try {
      const yes = await confirm(forDoc, id, req, taken);
      if (until.lost) return restartedBeforeAnswer;
      if (until.closed !== undefined) return failed("unavailable", until.closed || "the question closed before the user answered");
      if (yes) {
        post(forDoc, { type: "cf:resume", id });
        return null;
      }
      return declinedRun(null);
    } finally {
      stopWatching();
      stopClose();
    }
  };

  /** cf.run. `allowed`: whether the page's click or key let it act when it came (PageGesture). */
  const run = async (forDoc: number, { id, verb, args, yes }: Extract<PageMessage, { kind: "run" }>, allowed: boolean) => {
    frame.check?.call();
    if (page.kind === "refused") {
      answer(forDoc, id, verb, page.error, QUIET);
      return;
    }
    const { path } = page;
    const refused = runsAsOperation(verb) ?? refusal(id);
    if (refused) {
      answer(forDoc, id, verb, refused);
      return;
    }
    const abort = new AbortController();
    const call: { abort: AbortController; acts?: boolean; left?: true } = { abort };
    running.set(id, call);
    frame.check?.busy(1);
    let act: GestureAction | undefined;
    let declined = false;
    try {
      const cmds = await listed().catch(() => []);
      const spec = cmds.find((c) => c.name === verb);
      // A name that cf.run does not run says so, not that it needs a click (the daemon would say
      // the same after one), in the daemon's words where it has some: a command of a plugin that
      // is disabled or needs an update says what to do, one that was renamed its new name, and a
      // command of the app's what to call instead. No list (the daemon did not answer) leaves the
      // name to the daemon.
      if (cmds.length > 0 && !spec) {
        const said = await whyNoCommand(verb, { ...emptyContext, activeView: "", activeThreadId: tid }, undefined, { signal: abort.signal });
        answer(forDoc, id, verb, said?.code === "unavailable" ? said : said ? unknownVerb(verb, said.error) : appCommand(verb));
        return;
      }
      if (!allowed) {
        answer(forDoc, id, verb, needsGesture(verb));
        return;
      }
      if (heldBack()) {
        answer(forDoc, id, verb, NEEDS_UPDATE, QUIET);
        return;
      }
      if ("yes" in args && spec && !spec.args.some((a) => a.name === "yes")) {
        answer(forDoc, id, verb, yesInArgs(verb));
        return;
      }
      const cwd = tid ? (useThreadsStore.getState().byId[tid]?.worktreePath ?? "") : "";
      const callArgs = spec ? fillPageArgs(args, spec.args, { threadId: tid, cwd }) : args;
      const gaveUp = () => abort.signal.aborted;
      if (gaveUp()) return;
      call.acts = true;
      act = gesture.start();
      const began = Date.now();
      const ref = htmlPageRef({ path });
      // The reply brings how far the page's watches must be first, which saves asking Settle after it.
      const settle = resources?.settleSession();
      let res: PageActView = await actPage(ref, verb, JSON.stringify(callArgs), { threadId: tid, yes: !!yes, signal: abort.signal, settle });
      for (let later = false; res.asked; later = true) {
        const asked = res.asked;
        const stopped = await askAbout(forDoc, id, verb, path, asked, call, later);
        if (stopped) {
          // A question nobody said yes to is the daemon's to let go of now, not when it times out.
          void answerPage(ref, asked.id, false).catch(() => undefined);
          declined = stopped.code === "declined";
          if (call.left) tellEnd(verb, frame.pageName, stopped);
          else if (!gaveUp()) answer(forDoc, id, verb, stopped);
          return;
        }
        act.agreed();
        res = await answerPage(ref, asked.id, true, { signal: abort.signal, settle });
      }
      // The act was the user's click: the window offers its undo, also once the page is gone.
      if (res.undo) offerUndo(res.undo);
      // What the page watches shows it what the command did before it hears that it is done.
      if (!call.left) await resources?.settled(began, undefined, settledReply(settle, res));
      const result = runResult(res);
      // A git operation has a toast of its own.
      if (call.left) {
        if (!isGitOpResult(res.resultJson)) tellEnd(verb, frame.pageName, result);
      } else if (!gaveUp()) answer(forDoc, id, verb, result);
    } catch (err) {
      // An aborted call's page gave up on it, or is gone: nobody to answer.
      if (abort.signal.aborted && isAbort(err)) return;
      if (call.left) {
        if (refusedPageOf(err)) stale();
        if (!isGitOpFailure(err)) tellEnd(verb, frame.pageName, pageFailure(err));
        return;
      }
      // The daemon would not run a call of a page that is no longer trusted (another window
      // or the CLI stopped it): say so, and read the grant again so the frame follows.
      if (refusedPageOf(err)) {
        stale();
        answer(forDoc, id, verb, NOT_TRUSTED);
        return;
      }
      const e = pageFailure(err);
      // A command that acts on the caller's thread by default, from a page that has none.
      if (!tid && e.error.includes(NO_ACTIVE_THREAD)) answer(forDoc, id, verb, failed("not-applicable", `${needsThread(verb).error} unless its args name the thread: ${e.error}`));
      else answer(forDoc, id, verb, e);
    } finally {
      act?.end(declined);
      if (running.get(id) === call) running.delete(id);
      frame.check?.busy(-1);
    }
  };

  /** cf.fetch. `press`: the click or key it came just after, which it holds while it runs (PageGesture.hold). */
  const fetch = async (forDoc: number, m: Extract<PageMessage, { kind: "fetch" }>, press: number) => {
    const call = fetchCall(m.url);
    frame.check?.call();
    if (page.kind === "refused") {
      answer(forDoc, m.id, call, page.error, QUIET);
      return;
    }
    const refused = refusal(m.id);
    if (refused) {
      answer(forDoc, m.id, call, refused);
      return;
    }
    const abort = new AbortController();
    const started = { abort, held: gesture.hold(press) };
    running.set(m.id, started);
    frame.check?.busy(1);
    const req: ProxyFetchCall = { url: m.url, method: m.method, headers: m.headers, body: m.body, timeoutMs: m.timeout };
    try {
      answer(forDoc, m.id, call, fetchResult(await proxyPageFetch(page.path, req, { signal: abort.signal })));
    } catch (err) {
      if (abort.signal.aborted && isAbort(err)) return;
      if (isTrustError(err)) stale();
      answer(forDoc, m.id, call, pageErrorOf(err));
    } finally {
      started.held?.end();
      if (running.get(m.id) === started) running.delete(m.id);
      frame.check?.busy(-1);
    }
  };

  /** What came for reads and watches goes to the page, and a failure the page should hear of to its strip. */
  const answerResources = (forDoc: number, values: ResourceValue[], callOf: (id: CallId) => string, reported = READ_REPORTED) => {
    if (disposed || forDoc !== doc) return;
    post(forDoc, { type: "cf:resource", values });
    for (const { id, result } of values) {
      if (result.ok) continue;
      if (frame.check || reported.has(result.code)) frame.onError?.({ call: callOf(id), code: result.code, message: result.error, atMs: Date.now() });
    }
  };

  /** cf.invoke. `present`: whether the user was in the frame when it came. */
  const invoke = (forDoc: number, m: Extract<PageMessage, { kind: "invoke" }>, present: boolean) => {
    frame.check?.call();
    const refused = page.kind === "refused" ? page.error
      : !artifactActions.includes(m.name) ? unknownAction(m.name)
      : !present && !(answered.doc === forDoc && performance.now() - answered.at < ANSWERED_MS) ? needsGesture(m.name)
      : heldBack() ? NEEDS_UPDATE : null;
    if (refused) {
      answer(forDoc, m.id, m.name, refused, page.kind === "refused" || refused === NEEDS_UPDATE ? QUIET : REPORTED_CODES);
      return;
    }
    // A run may follow it, as it follows a run: it notes the click it came with (none in a browser,
    // where presence lets the run).
    gesture.allows(readPress());
    start(forDoc, m, m.name, gesture.start());
  };

  /** cf.read or cf.watch. `press`: the click or key it came just after, which a read holds until it is answered (PageGesture.hold). */
  const resource = (forDoc: number, m: Exclude<ResourceCall, { kind: "invoke" }>, press: number) => {
    const call = `cf.${m.kind}(${JSON.stringify(m.name)})`;
    frame.check?.call();
    if (page.kind === "refused") {
      answerResources(forDoc, [{ id: m.id, result: page.error }], () => call, QUIET);
      return;
    }
    // A watch holds nothing, as it never ends.
    start(forDoc, m, call, m.kind === "read" ? gesture.hold(press) : undefined);
  };

  const start = (forDoc: number, m: ResourceCall, call: string, held?: Pick<GestureAction, "end">) => {
    if (page.kind === "refused" || reading.has(m.id)) {
      held?.end();
      return;
    }
    // A question (dialog.show) waits for the user as a call with ask or pick does.
    const question = m.kind === "invoke" && pageOperations.get(m.name)?.waitsForUser === true;
    reading.set(m.id, { kind: m.kind, call, waiting: true, held, waits: m.kind === "invoke" && (m.ask === true || m.pick === true || question), question });
    // A check waits for a read, and for the first value of a watch.
    frame.check?.busy(1);
    if (m.kind === "watch" && dev) dev.subscriptions++;
    resources ??= frame.resources(page.path, tid, (came) => {
      const values = came.filter(({ id, result }) => {
        const r = reading.get(id);
        if (r?.kind !== "invoke") return !!r;
        // The user's no ends what the click let the page do: a closed question (cancelled) is one.
        const no = result.ok ? r.question === true && questionAnswer(result.data) === "declined" : result.code === "declined";
        if (r.waits && !no && (result.ok || result.code === "running")) answered = { doc: forDoc, at: performance.now() };
        r.held?.end(no);
        r.held = undefined;
        answer(forDoc, id, r.call, result);
        endResource(id);
        // A written file's notice opens it in the thread's panel: a page with no thread has none.
        // It comes last, since the window draws it before it gets to anything else.
        if (tid && result.ok) noticePageResult(tid, r.call, result.data);
        return false;
      });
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
    }, stale, gate);
    resources.start(m);
  };

  /** The document now in the frame is a new one: drop everything the last one had. */
  const startOver = () => {
    doc++;
    stopAll();
    frame.onDocument?.();
  };

  /** What the document now in the frame says of itself. One that goes on to another of its kind, as after a reload, changes nothing until it asks. */
  const written = (earlier: boolean) => {
    outdated = earlier;
    if (!earlier) frame.onOutdated?.(false);
  };

  /** Whether the page's click or key, as the message being handled came, lets it act. */
  const allows = (): boolean => {
    if (inSight() !== "shown") return false;
    const press = frame.press();
    return press === null ? frame.userPresent() : gesture.allows(press);
  };

  /** Where the page is for the user, after ending the press of one behind another tab. */
  const inSight = (): PageSight => {
    const sight = frame.sight();
    if (sight === "away") gesture.reset();
    return sight;
  };

  /** The press that a read or fetch came with, which it holds (PageGesture.hold): none at a check, and none for a page out of sight. */
  const readPress = (): number => {
    if (frame.check) return 0;
    return inSight() === "shown" ? (frame.press() ?? 0) : 0;
  };

  /** Acts on one call of the document now in the frame. */
  const dispatch = (m: Exclude<PageMessage, { kind: "hello" | "bye" }>) => {
    const forDoc = doc;
    // A page that only shows itself, follows the theme or keeps something is none of the user's concern.
    if (outdated && page.kind === "trusted" && m.kind !== "store") frame.onOutdated?.(true);
    switch (m.kind) {
      case "run":
        // Now, not after the await for the verb's spec.
        // Nobody is at a page check, whatever took the hidden window's focus.
        void run(forDoc, m, !frame.check && allows());
        return;
      case "invoke":
        invoke(forDoc, m, !frame.check && frame.userPresent());
        return;
      case "gone":
      case "refused":
        return;
      case "store":
        store(forDoc, m.id, m.key, m.value);
        return;
      case "cancel":
        cancel(m.id);
        return;
      case "read":
      case "watch":
        resource(forDoc, m, readPress());
        return;
      case "unwatch":
        endResource(m.id);
        return;
      case "fetch":
        void fetch(forDoc, m, readPress());
        return;
      case "bad":
        answer(forDoc, m.id, m.call, failed("invalid", m.message));
        return;
    }
  };

  return {
    loaded: () => {
      if (disposed) return;
      if (greeted) {
        greeted = false;
        return;
      }
      startOver();
      written(false);
    },
    receive: (data) => {
      const m = parsePageMessage(data);
      if (!m || (disposed && m.kind !== "store")) return;
      switch (m.kind) {
        case "hello":
          startOver();
          written(m.contract === undefined);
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

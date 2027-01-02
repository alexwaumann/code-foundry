import { preloadAnswered, preloadFor, takePrimes, type PrimeRead } from "@/components/page/pagePreload";
import { useCallback, useContext, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { pageCachePolicy, useCacheablePage } from "@/shell/pageCache";
import { bindTabMenu, parseMenu, type PageMenuItem } from "./tabMenu";
import { bindPageSave } from "@/stores/pageOnSave";
import { confirmDropUnheld, HAND_IN_WAIT_MS, handInFirst, isUnheld, markUnheld } from "@/stores/pageUnheld";
import { useLayoutStore } from "@/stores/layout";
import { PageStreams } from "./pageStreams";
import { maxWatches, PageWatches } from "./pageWatches";
import { PagePrefetches } from "./pagePrefetches";
import { PageFetches } from "./pageFetch";
import { PageGesture, questionAnswer } from "./pageGesture";
import { RunWaits, RUN_WAIT_MS, runOf } from "./runWait";
import { credentialArgs } from "./credentialArgs";
import { notSelected, selectedFields } from "./selectedFields";
import { credentialFetch, pageCredential } from "@/api/pageCredential";
import { runFrontendCall } from "./frontendAction";
import { usePageReport } from "./usePageReport";
import { usePageFind } from "./usePageFind";
import { opensTab } from "./pageAction";
import { keyboardToOpened } from "@/shell/keyboardFollowsOpen";
import { isPageCallNotRun, readPluginPage, requestPageBackend, type PluginPage } from "@/api/plugin";
import type { OpenedTab, SettledReply } from "@/api/pageAct";
import { cancelled, failed, noGesture, pageFailure, tooManyCalls } from "@/api/pageFailure";
import { pageOperations } from "@/api/pageOperations";
import { watchFrontendResources, type PageWatch } from "@/api/pageWatches";
import { errorMessage } from "@/api/stream";
import { NativePage, type PageHandle, type PageMessage } from "@/components/page/NativePage";
import { focusOwnPane, forwardFrameChord } from "@/components/page/frameInput";
import { PageErrors } from "@/components/page/PageErrors";
import { pagePort, usePagePortAvailable } from "@/components/page/pagePort";
import { closePageDialogs, pageDialogMessage, pageDialogSaid } from "./pageDialogHost";
import { pageDialogOnTop, usePageDialogsStore } from "@/stores/pageDialogs";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { frameChordOf, frameChordRuns, frameSaveChord } from "@/keys/frameKeys";
import { copyText } from "@/lib/clipboard";
import { notify } from "@/lib/notify";
import { addPageError, documentErrorOf, documentFailureOf, type PageError } from "@/lib/pageErrors";
import { useActiveTheme } from "@/lib/theme";
import type { PageDocument } from "@/components/page/pageDocuments";
import { useShellPane } from "@/shell/paneContext";
import { ownFileOf, runPageAction, usePluginSurfacesStore } from "@/stores/pluginSurfaces";
import { tellEnd } from "@/stores/leftAction";
import { heldChanged, heldFollowed, keepPageText, pageFileUnheld, pageTextAnswered, pageTextFirst, useFileEditStore } from "@/stores/fileEdit";
import { usePluginsStore } from "@/stores/plugins";
import { useViewCtx } from "./context";
import { PageCaptureContext } from "./pageCapture";
import { loadPreferences, rememberTab, savePreferences, tabState, viewPreferences } from "./pageState";
import { copyViewPreferences } from "./viewCopies";
import { documentSource } from "./documentSource";
import { changeShared, surfaceOf, useSharedPreferences, type SharedValues } from "./sharedPreferences";
import type { PageResult } from "@/pagelib/result";
import type { DiffLocation, GalleryLocation, ProjectLocation, PullRequestDiffLocation, ViewLocation } from "@/pagelib/view";
import type { LocationWrite } from "./locationWrites";
import { retitleTab } from "@/shell/host";
import { tabTitleOf } from "./tabTitle";
import { BuiltInFailure, type Elsewhere } from "./StateNotice";
import { CARRY_MS } from "./FamilyCarry";


const probeInterval = 3000;
/** How long a document that another tab left has to come to its new target. One that is still busy
 * with the old one is not worth a longer wait: a new document takes about this long. */
const enterWait = 500;

/** What a document says of itself, whatever it shows. All else is of the target it names. */
const ofDocument = new Set(["cf:view:pong", "cf:view:tabMenu", "cf:view:saves", "cf:view:unheld", "cf:view:handedIn", "cf:view:shared", "cf:chord"]);
/** Answers to what a page asks, by the message. The rest of its messages get none. */
const answers: Readonly<Record<string, "response" | "resource">> = {
  "cf:view:act": "response", "cf:view:read": "response", "cf:view:invoke": "response", "cf:view:request": "response",
  "cf:view:fetch": "response", "cf:view:credential": "response", "cf:view:credentialStatus": "response", "cf:view:credentialFetch": "response",
};

/**
 * Marks one watch of a page's list (cf:view:watchResources) as it takes the checks of every ask: a
 * message of the page cannot carry it, so the list is the only way in for a watch.
 */
const watchEntry = Symbol("watch");

/** What changes the user's unsaved text that the daemon holds, which only a view of a File tab may do of its own file. */
const HOLDS_TEXT: ReadonlySet<string> = new Set(["file.edit", "file.discard", "file.write"]);
/** The read of the text Code Foundry holds of a file. */
const UNSAVED = "file.unsaved";
/** A question to the user (dialog.show), which goes over the page's own dialog when that is on top. */
const QUESTION = "dialog.show";
/**
 * The hand-in of a view's text needs no click or key press just before: it writes nothing, and the
 * daemon takes it only for the file of the view's own File tab, as the window names it, and holds
 * nothing for the file's own text. So a view hands its text in again by itself after the daemon
 * restarted, and the tab keeps its dot and its question before a close. Without input it lets no
 * other action follow it. Nor does it need the page on screen: what was typed just before the tab
 * went behind another still reaches the daemon, and one on its way is not called off.
 */
const HANDS_IN = "file.edit";

/** The file a hand-in's answer names. */
function handedIn(data: unknown): string | null {
  const path = typeof data === "object" && data !== null ? (data as { path?: unknown }).path : undefined;
  return typeof path === "string" && path !== "" ? path : null;
}

const noCalls = failed("unavailable", "this page has no access to Code Foundry");
const kept: PageResult<null> = { ok: true, data: null };
const picture = failed("unavailable", "a picture of the page changes nothing");
const offScreen = failed("unavailable", "this runs only while the page's tab is on screen");
const justChanged = failed("unavailable", "the plugin has just changed: call again");
/** What a read made for a page as it mounts came to, when it came to nothing (primePage). */
const nothing = failed("unavailable", "nothing was read ahead for this page");
const keepsNothing = failed("unavailable", "a page behind another tab keeps nothing: it is kept with the next value that the page keeps on screen");

/** What stays with a document when another tab takes it. */
interface DocumentMemory {
  /** Every target it was given, with where its values are kept and the last write to them that was heard. */
  targets: Map<string, { tabId: string; identity: string; id: string | undefined; setLocation?: LocationWrite | undefined; writes: number }>;
  /** Its last write to the shared values. It skips what it hears before its own. */
  sharedSeq: number;
  /** The shared values it was told last, and with which of its writes: they are the surface's, so
   * a target of the same surface that it goes on to has them already. */
  sharedTold?: { values: SharedValues; seq: number } | undefined;
  /** Files it asked for that are not in its package. */
  missing: string[];
  /** It was given a read back that met a hidden page, and asks nothing until it hears that it is in view. */
  parked?: boolean;
  /** The body that has it, and what it is to be told once one has it again. */
  port?: PageHandle | undefined;
  untold: unknown[];
  menu?: { revision: number; items: PageMenuItem[] };
  /** The number of its Save (cfView.onSave), which it is asked by. */
  saves?: number;
  /** It has text typed in it that Code Foundry does not hold (cf:view:unheld). */
  unheld?: boolean;
  /** The answers it owes to the host's asks to hand that text in now (askHandIn), by the ask's number. */
  handIns?: Map<number, (held: boolean) => void>;
}
const memories = new WeakMap<PageDocument, DocumentMemory>();
function memoryOf(doc: PageDocument): DocumentMemory {
  const memory = memories.get(doc) ?? { targets: new Map(), sharedSeq: 0, missing: [], untold: [] };
  memories.set(doc, memory);
  return memory;
}

let handInAsks = 0;

/**
 * Asks the page to hand in what is typed in it now (pageClient.js handInAll), before the question
 * about a close: whether Code Foundry holds it all then, and the window has heard so, so that the
 * question names it as held text. False when the page does not answer in time.
 */
async function askHandIn(port: PageHandle): Promise<boolean> {
  const answers = (memoryOf(port.document).handIns ??= new Map<number, (held: boolean) => void>());
  const id = ++handInAsks;
  const held = await new Promise<boolean>((done) => {
    const timer = setTimeout(() => { answers.delete(id); done(false); }, HAND_IN_WAIT_MS);
    answers.set(id, (h) => { clearTimeout(timer); answers.delete(id); done(h); });
    port.post({ type: "cf:view:handIn", id }, "*");
  });
  if (held) await heldFollowed();
  return held;
}

/** Tells a page how a value was kept, also once its document has gone on to another tab: a change of
 * target does not end a write. */
function tellKept(memory: DocumentMemory, id: unknown, result: PageResult<null>) {
  if (typeof id !== "number") return;
  const data = { type: "cf:view:response", id, result };
  if (memory.port) memory.port.post(data, "*");
  else memory.untold.push(data);
}

/** Gives a read back to a page behind another tab, which asks again once it is in view (cf:view:resume). */
function park(port: PageHandle | null, id: number) {
  if (!port) return;
  memoryOf(port.document).parked = true;
  port.post({ type: "cf:view:held", id }, "*");
}

/** What a page waits for. */
interface PageCall {
  controller: AbortController;
  readOnly: boolean;
  /** An action, of the app or of the plugin's backend. */
  acts: boolean;
  /** Of an operation: ends what it needs its page on screen for, a question and what this window does. */
  asks?: AbortController | undefined;
  /** It goes on when it has covered its page, which hears how it went. */
  navigates?: boolean;
  /** An action that has succeeded. The page hears of it once its watches show what it did. */
  done?: true;
  /** The page was hidden meanwhile and was told "cancelled", or it has gone. */
  left?: true;
  /** A hand-in (HANDS_IN), which goes on behind another tab. */
  handsIn?: boolean;
}

/** The page hears no more of a call. A question and a read end with that. An action goes on, as
 * the daemon may be well into it, and the user hears how it ends. */
function leave(call: PageCall) {
  call.asks?.abort();
  if (call.acts) call.left = true;
  else call.controller.abort();
}

type DocumentProps = PageBodyProps & {
  provider: string | undefined;
  /** The document is gone. `reason` is why, "" when nothing says. */
  onFail: (reason: string, stalled?: boolean) => void;
  /** Every uncaught failure the document in view survived. */
  onErrors: (change: (list: readonly PageError[]) => readonly PageError[]) => void;
};

/** The cache's eviction of a page it keeps, which never comes (shell/pageCache.ts). */
const keptOnly = () => {};

/** A page for one target. Another target, or the same one in another tab, is another body, also
 * when it goes on with the same document. So nothing that is known here of one is left for the next. */
function DocumentBody({ page, version, opened = version, identity, tabId, provider, location, setLocation, reusable, family, onFail, onErrors }: DocumentProps) {
  const { instance, watchKey } = useViewCtx();
  const inHostTab = !!provider;
  const pane = useShellPane();
  const paneId = pane?.paneId ?? null;
  // Its tab is behind another: the page's own frame is out of sight.
  const behind = !!pane?.background;
  const capture = useContext(PageCaptureContext);
  const active = useActiveTheme();
  const theme = useMemo(() => capture ? { slots: capture.theme.vars, scheme: capture.theme.scheme } : active, [active, capture]);
  const caller = usePluginSurfacesStore(s => s.watches[watchKey]?.plugin);
  // The thread the page is of: a pull request's task goes there when it links the pull request.
  const handle = useRef<PageHandle | null>(null);
  // A document this body took over, until its first snapshot says so (the page asks again for what it watched).
  const took = useRef<PageHandle | null>(null);
  const [menu, setMenu] = useState<{ port: PageHandle; revision: number; items: PageMenuItem[] }>();
  const [saves, setSaves] = useState<{ port: PageHandle; revision: number }>();
  const [unheld, setUnheld] = useState<PageHandle>();
  const [gesture] = useState(() => new PageGesture());
  const [ready, setReady] = useState<PageHandle | null>(null);
  // A page with a dialog open is not gone when its tab goes behind another: under the dialog the user
  // cannot switch tabs, so somebody else did, and the switch happens behind the dialog. Its dialog is
  // on screen, and what is pressed and typed there is the page's, until the dialog closes. Not in a
  // browser, whose dialog is drawn in the page's own frame, which goes with its tab.
  const dialogOpen = usePageDialogsStore(s => !!ready && s.list.some(d => d.docId === ready.id && !d.inPane));
  const hidden = behind && !dialogOpen;
  const [waiting, setWaiting] = useState(false);
  // A document from another tab still shows what that one had. It is covered until it has drawn
  // this target, so that is never seen here.
  const [stage, setStage] = useState<"given" | "entered" | "drawn">("drawn");
  // Except in the tab where it was on screen, moved to another view of its family: that is a move
  // like one within a target, and it draws over its own last page as it would then. The snapshot
  // still changes in one go, so no page is drawn with one target's data and another's name.
  const [stayed, setStayed] = useState(false);
  const covered = stage !== "drawn" && !stayed;
  // Drawn over its own last page after that let go of it, it takes no press or key until it has
  // drawn this target, so that one meant for a row of the view before does not land on this one.
  // Not past the carry's wait, should the page never say so. Taken in the same commit, it has the
  // new target before anything can be pressed, and keeps the keyboard it had.
  const [guard, setGuard] = useState(false);
  const guarded = guard && stage !== "drawn";
  useEffect(() => {
    if (!guarded) return;
    const timer = setTimeout(() => { setGuard(false); }, CARRY_MS);
    return () => { clearTimeout(timer); };
  }, [guarded]);
  const [fresh, setFresh] = useState(false);
  // Why this target did not stay with the document of another, for whoever develops the plugin.
  const replaced = useRef("");
  const fail = useCallback((reason: string, stalled = false) => {
    const from = handle.current;
    if (from) from.document.fit = false;
    if (!from?.taken) {
      onFail(reason, stalled);
      return;
    }
    // It may be what the last target left in it. A new document shows whether it is this one.
    replaced.current = stalled ? "The page stopped responding" : reason;
    setFresh(true);
  }, [onFail]);
  const id = page.preferencesId;
  useLayoutEffect(() => () => { gesture.reset(); }, [gesture, ready, hidden, capture, opened]);
  useLayoutEffect(() => {
    if (!menu?.items.length || hidden || capture || covered || !ready || menu.port !== ready) return;
    const remove = bindTabMenu(tabId, "contribution", {
      items: menu.items, owner: provider ?? caller ?? instance,
      select(key) {
        if (handle.current !== ready) return;
        gesture.pick();
        // While the click is still going on: the page hears of it too late to copy anything.
        const text = menu.items.find(i => i.id === key)?.copy;
        if (text) void copyText(text);
        ready.post({ type: "cf:view:tabSelected", revision: menu.revision, id: key }, "*");
      },
    });
    return remove;
  }, [tabId, menu, hidden, capture, covered, ready, caller, provider, instance, gesture]);
  // The window's Save File (the menu, the palette, cmd+S outside the page) while this tab is in front.
  useLayoutEffect(() => {
    if (!saves || hidden || capture || covered || !ready || saves.port !== ready) return;
    return bindPageSave(tabId, () => {
      if (handle.current !== ready) return;
      gesture.pick();
      ready.post({ type: "cf:view:save", revision: saves.revision }, "*");
    });
  }, [tabId, saves, hidden, capture, covered, ready, gesture]);
  const shared = useSharedPreferences(instance);
  const [sharedSeq, setSharedSeq] = useState(0);
  // What the view brought, while it is what Store would answer (viewPreferences): the page's first
  // snapshot then waits for no read. Otherwise, and from a daemon that sends none, Store is asked.
  const [brought] = useState(() => (id ? viewPreferences(id, page.preferences) : undefined));
  const saved = useRef<unknown>(brought ? brought.state : null);
  const [loaded, setLoaded] = useState(!id || brought !== undefined);
  // What the window's own view kept, once, for the built-in that took its place (as loadPreferences).
  useEffect(() => {
    if (brought && id) void copyViewPreferences(instance, id);
  }, [brought, instance, id]);
  // Read once for the target, in parallel with WebKit startup. A model
  // refresh or a new run of the plugin must never replace the page's latest edits with an old read.
  useEffect(() => {
    if (!id || loaded) return;
    const controller = new AbortController();
    const signal = controller.signal;
    void loadPreferences(instance, id, signal).then((state) => {
      if (signal.aborted) return;
      saved.current = state;
      setLoaded(true);
    }, (err: unknown) => {
      if (signal.aborted) return;
      // Do not let a page initialized with defaults overwrite a failed read.
      notify({ level: "error", id: "page-read-" + id, title: "Could not load plugin preferences", description: errorMessage(err) });
      onFail("The page's saved preferences could not be read: " + errorMessage(err));
    });
    return () => { controller.abort(); };
  }, [instance, id, loaded, onFail]);
  const calls = useRef(new Map<number, PageCall>());
  const [prefetches] = useState(() => new PagePrefetches());
  const [feeds] = useState(() => new PageStreams());
  const [fetches] = useState(() => new PageFetches());
  const cacheable = loaded && !capture && id && page.bundle && !page.packaged;
  const session = page.bundle?.packageSession;
  // The same package, running, in the same pane: of the same surface, or of the same family.
  const group = reusable && id && session && paneId && !capture && !page.packaged ? JSON.stringify([paneId, family ? `${instance.slice(0, instance.indexOf("/"))}//${family}` : surfaceOf(instance), page.key, session]) : undefined;
  // The file that the user typed into here, as the hand-in that came with a key press in the page
  // says. While Code Foundry holds that text unsaved, the document stays loaded behind other tabs.
  // Once it holds it no more (saved, dropped) it takes another key press.
  const [typed, setTyped] = useState<{ path: string; held: boolean } | null>(null);
  const typedHeld = useFileEditStore(s => typed !== null && s.held[typed.path] !== undefined);
  if (typed && typedHeld !== typed.held) setTyped(typedHeld ? { ...typed, held: true } : null);
  // Text typed in the page that Code Foundry does not hold (pagelib's useUnsavedText until its
  // hand-in is answered, or while another tab's is newer): the tab asks before it closes, having
  // the page hand it in first, and the document stays loaded behind others.
  const keepsText = !capture && !!unheld && unheld === ready;
  // The mark that the page's message put on at once, until the render that follows has its own:
  // a close that the page's next message asks for (its chord) asks first.
  const marked = useRef<(() => void) | null>(null);
  const unmarkEarly = useCallback(() => {
    marked.current?.();
    marked.current = null;
  }, []);
  useLayoutEffect(() => {
    unmarkEarly();
    return keepsText ? markUnheld(tabId, () => askHandIn(ready)) : undefined;
  }, [keepsText, tabId, ready, unmarkEarly]);
  useLayoutEffect(() => unmarkEarly, [unmarkEarly]);
  // A page with a dialog open stays mounted behind another tab, any page: kept, it is never evicted.
  const background = useCacheablePage(tabId, cacheable ? ready?.evict : dialogOpen ? keptOnly : undefined, page.bundle?.backgroundOwner, group, typedHeld || keepsText || dialogOpen);
  // Behind another tab a page reads nothing, so it could not follow to another location. It hears of
  // the last one once it is in view again.
  const [told, setTold] = useState(location);
  if (told !== location && (!hidden || background)) setTold(location);
  useLayoutEffect(() => {
    feeds.setHidden(hidden, pageCachePolicy.subscribeMs, background);
    if (!hidden) return;
    prefetches.stop();
    if (background === false) fetches.stop(handle.current);
    // A prompt belongs to the document that was visible at the gesture.
    // Settle its promise as well as dismissing any native confirmation.
    for (const [seq, call] of calls.current) {
      if ((call.readOnly && background !== false) || call.done || call.handsIn) continue;
      if (call.navigates) {
        call.asks?.abort();
        continue;
      }
      leave(call);
      calls.current.delete(seq);
      if (call.readOnly) park(handle.current, seq);
      else handle.current?.post({ type: "cf:view:response", id: seq, result: cancelled }, "*");
    }
  }, [hidden, feeds, fetches, prefetches, background]);
  // The tab too: what the user showed in a File tab is read there alone (file.show).
  const mounted = useRef({ instance, binding: id ?? "", version, tabId });
  useLayoutEffect(() => { mounted.current = { instance, binding: id ?? "", version, tabId }; });
  // The page's changes of its file's text that wait for its run to be back (receive, `later`): each
  // looks again once the run or its page changed, against the page as it is then.
  const [runWaits] = useState(() => new RunWaits());
  const run = usePluginSurfacesStore(s => runOf(s.watches[watchKey]));
  const runPage = usePluginSurfacesStore(s => s.watches[watchKey]?.page);
  useEffect(() => { runWaits.look(); }, [run, runPage, runWaits]);
  const resources = useRef<PageWatches>(undefined);
  // The page's run is away from a restart of the daemon until its next run is live, and the daemon
  // refuses its watches until then: they go again as soon as it is back.
  const away = usePluginSurfacesStore(s => s.watches[watchKey]?.away === true);
  const awayKey = useRef(watchKey);
  useLayoutEffect(() => { awayKey.current = watchKey; });
  useEffect(() => {
    if (!away) resources.current?.retryNow();
  }, [away]);
  /** The watches of the list being taken, which start together once all of them are checked. */
  const listed = useRef<{ watches: PageWatch[]; ids: Set<number> } | null>(null);
  /** The page's watches of file.stat, whose word that no text is held the window follows (pageFileUnheld). */
  const stats = useRef(new Set<number>());
  const endCalls = useCallback(() => {
    resources.current?.clear();
    stats.current.clear();
    for (const call of calls.current.values()) leave(call);
    calls.current.clear();
    fetches.stop();
    prefetches.stop();
  }, [fetches, prefetches]);
  // A document that goes on to another tab has ended its calls itself, and gets no answers to them.
  const attach = useCallback((h: PageHandle | null) => {
    endCalls();
    feeds.dispose();
    capture?.publish(null);
    // Back from the other view is a new document, for whoever wants to be rid of this one.
    if (handle.current && tabState(identity)?.other) handle.current.document.fit = false;
    if (handle.current) memoryOf(handle.current.document).port = undefined;
    handle.current = h;
    took.current = h?.taken ? h : null;
    // A reconnect can deliver a new package with the same version number.
    if (h) {
      const memory = memoryOf(h.document);
      const { sharedSeq, menu, saves, unheld } = memory;
      memory.port = h;
      for (const data of memory.untold.splice(0)) h.post(data, "*");
      setReady(h.taken ? h : null);
      setStage(h.taken ? "given" : "drawn");
      setStayed(h.stayed && !!family);
      setGuard(h.stayed && !h.unblocked && !!family);
      setMenu(menu && { port: h, ...menu });
      setSaves(saves ? { port: h, revision: saves } : undefined);
      setUnheld(unheld ? h : undefined);
      setWaiting(false);
      setSharedSeq(sharedSeq);
      onErrors(() => replaced.current ? [{ call: "Page opened again", code: "failed", message: replaced.current, atMs: Date.now(), count: 1 }] : []);
    }
  }, [capture, endCalls, feeds, identity, onErrors, family]);
  const lastChord = useRef(-Infinity);
  const assetEntry = page.bundle?.entry;
  const srcDoc = useMemo(() => documentSource(page.html, { entry: assetEntry }), [page.html, assetEntry]);
  // A stream of fresh models must not keep a broken document loading forever.
  // One that runs but waits for a remote script is not broken: WebKit ends that wait.
  useEffect(() => {
    if (ready ? loaded : waiting) return;
    const timeout = setTimeout(() => {
      fail(ready ? "The page's saved preferences did not arrive within 5 seconds" : "The page was not ready after 5 seconds. A script in it may not have finished.");
    }, 5000);
    return () => { clearTimeout(timeout); };
  }, [ready, waiting, loaded, fail]);
  useEffect(() => {
    if (stage !== "given" || !loaded) return;
    const timeout = setTimeout(() => { fail(""); }, enterWait);
    return () => { clearTimeout(timeout); };
  }, [stage, loaded, fail]);

  // Probe the plugin's event loop. Keep one request in
  // flight and give a suspended window a fresh chance when it wakes.
  const probe = useRef<{ id: number; sent: number } | null>(null);
  useEffect(() => {
    if (!loaded || !ready || capture || hidden) return;
    let seq = 0;
    let last = performance.now();
    const reset = () => { probe.current = null; };
    const timer = setInterval(() => {
      if (handle.current !== ready) return;
      const now = performance.now();
      if (document.hidden || now - last > 2 * probeInterval) reset();
      last = now;
      if (document.hidden) return;
      if (probe.current) {
        if (now - probe.current.sent >= 3 * probeInterval) fail("", true);
        return;
      }
      probe.current = { id: ++seq, sent: now };
      ready.post({ type: "cf:view:ping", id: seq }, "*");
    }, probeInterval);
    document.addEventListener("visibilitychange", reset);
    return () => {
      reset();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", reset);
    };
  }, [capture, ready, loaded, fail, hidden]);

  // Before the snapshot, which must not reach a page without them.
  useEffect(() => {
    if (!loaded || !ready || ready !== handle.current) return;
    const memory = memoryOf(ready.document);
    if (memory.sharedTold?.values === shared && memory.sharedTold.seq === sharedSeq) return;
    memory.sharedTold = { values: shared, seq: sharedSeq };
    ready.post({ type: "cf:view:shared", values: shared, seq: sharedSeq }, "*");
  }, [ready, loaded, shared, sharedSeq]);

  /**
   * What the press that opened this tab read ahead (pagePreload.ts), that this page may read: only
   * once, for the first snapshot of the document that the press loaded. The snapshot names them, so
   * that the page's own read of one waits for primePage's rather than asking a second time.
   */
  const primesFor = useEffectEvent((port: PageHandle): PrimeRead[] => {
    const reads = takePrimes(port.id);
    if (!reads.length || !id || capture || hidden) return [];
    const entry = usePluginSurfacesStore.getState().watches[watchKey];
    if (entry?.phase !== "live" || entry.instance !== instance || entry.page?.preferencesId !== id || entry.version !== version) return [];
    return reads.filter(({ command }) => page.bundle?.reads?.includes(command));
  });
  /**
   * Reads each of primesFor's again now for this page, as any read of it is (the daemon checks it
   * against the page's binding and takes the value it read ahead, if it still has it), and sends
   * the page what came of it, keyed by name and arguments. The page gives it to its first read of
   * the same without a select, and to its watches of the same as their first answer until their
   * own comes (pageClient.js, primed). Each gets an outcome, also when it failed or the tab went:
   * then nothing, and the page reads for itself. A page that never reads one cost the daemon one
   * read, which a press makes only for a view whose page reads it at once.
   */
  const primePage = useEffectEvent((port: PageHandle, reads: readonly PrimeRead[]) => {
    if (!id) return;
    for (const { command, argsJson } of reads) {
      const tell = (result: PageResult<unknown>) => {
        port.post({ type: "cf:view:primed", name: command, args: JSON.parse(argsJson) as unknown, result }, "*");
      };
      void readPluginPage({ instance, binding: id, version, command, argsJson, tabId }, AbortSignal.timeout(15000)).then(({ data, message }) => {
        tell(handle.current === port ? { ok: true, data, ...(message && { message }) } : nothing);
      }, () => { tell(nothing); });
    }
  });

  // The page says when it has drawn a target it was given, also one it draws uncovered (stayed).
  const isCovered = useEffectEvent(() => stage !== "drawn");
  const isKept = useEffectEvent(() => stayed);
  useEffect(() => {
    if (!loaded || !ready || ready !== handle.current) return;
    const { targets } = memoryOf(ready.document);
    const writes = targets.get(instance)?.writes ?? 0;
    targets.set(instance, { tabId, identity, id, setLocation, writes });
    const tab = tabState(identity);
    const primes = primesFor(ready);
    ready.post({
      type: "cf:view:snapshot",
      capture: !!capture,
      instance,
      inHostTab,
      model: page.model ?? null,
      actions: page.actions ?? [],
      requests: page.details.requests ?? [],
      reads: page.bundle?.reads ?? [],
      commands: page.bundle?.commands ?? [],
      version,
      location: told,
      theme: theme.slots,
      scheme: theme.scheme,
      state: saved.current,
      draft: tab?.draft ?? null,
      scroll: tab?.scroll,
      writes,
      ...(isCovered() && { covered: true }),
      ...(isKept() && { kept: true }),
      ...(took.current === ready && { taken: true }),
      ...(primes.length && { primes: primes.map(({ command, argsJson }) => ({ name: command, args: JSON.parse(argsJson) as unknown })) }),
    }, "*");
    took.current = null;
    primePage(ready, primes);
  }, [page, version, theme, ready, loaded, tabId, identity, id, instance, capture, inHostTab, told, setLocation]);

  // After the snapshot, so a page with another target has ended what waited.
  useEffect(() => {
    if (!ready || ready !== handle.current || (hidden && !background)) return;
    const memory = memoryOf(ready.document);
    if (!memory.parked) return;
    memory.parked = false;
    ready.post({ type: "cf:view:resume" }, "*");
  }, [ready, hidden, background]);

  const tooLarge = (kib: number) => { notify({ level: "warning", id: "page-size-" + identity, title: `Plugin state exceeds the ${String(kib)} KiB limit` }); };
  /** Keeps what a page says of one target, which may be one that it has left since. */
  async function keep(msg: Record<string, unknown>, of: string, { tabId, identity, id }: { tabId: string; identity: string; id: string | undefined }): Promise<PageResult<null>> {
    if (msg.type === "cf:view:scroll") {
      const { x, y } = msg;
      if (typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y)) {
        rememberTab(tabId, identity, { scroll: { x, y } });
      }
      return kept;
    }
    if (msg.state === undefined) return failed("invalid", "there is no value to keep");
    const json = JSON.stringify(msg.state);
    // Two full Markdown drafts (65,536 characters with JSON escapes)
    // plus tab controls. Persistent preferences retain their own limit.
    const limit = msg.type === "cf:view:draft" ? 800 : 8;
    if (new TextEncoder().encode(json).length > limit * 1024) {
      tooLarge(limit);
      return failed("too-large", `what is kept takes at most ${String(limit)} KiB of JSON`);
    }
    if (msg.type === "cf:view:draft") {
      rememberTab(tabId, identity, { draft: msg.state });
      return kept;
    }
    // Every page the daemon sends has a binding, and only it keeps preferences.
    if (!id) return failed("unavailable", "this page has nowhere to keep its preferences");
    if (of === instance) saved.current = msg.state;
    return savePreferences(of, id, json);
  }

  // Behind the effects that give the page its target, which it must have first.
  const box = useRef<HTMLDivElement>(null);
  const find = usePageFind({ id: tabId, fills: true, port: covered || !loaded || capture ? null : ready, box, paneId, on: !behind });

  // The document is the SDK's script and then the page's HTML.
  const source = (port: PageHandle) => ({ entry: assetEntry, before: srcDoc.slice(0, -page.html.length).split("\n").length - 1, missing: memoryOf(port.document).missing });
  // A page's dialogs go as it leaves the screen, or its document this tab (pageDialogHost.ts): not as
  // its tab goes behind another while one is open (dialogOpen), only once it has closed.
  useEffect(() => {
    if (!ready || hidden || capture) return;
    return () => { closePageDialogs(ready); };
  }, [ready, hidden, capture]);
  function receive({ origin, data }: PageMessage) {
    const port = handle.current;
    // The page's own origin exactly: opaque, or its own for a page that may open dialogs (pageHost.js).
    if (!port || origin !== port.origin || typeof data !== "object" || data === null) return;
    const msg = data as Record<string, unknown>;
    if (msg.type === "cf:view:failed") {
      fail(documentFailureOf(msg, source(port)));
      return;
    }
    const memory = memoryOf(port.document);
    const target = typeof msg.instance === "string" ? memory.targets.get(msg.instance) : undefined;
    if (msg.type === "cf:view:error") {
      port.document.fit = false;
      // One of a target that the document has left says nothing of the one on screen.
      if (typeof msg.instance === "string" && msg.instance !== instance) return;
      const error = documentErrorOf(msg, source(port));
      if (error) onErrors(list => addPageError(list, error));
      return;
    }
    if (msg.type === "cf:view:loading") {
      setWaiting(true);
      return;
    }
    if (msg.type === "cf:view:ready") {
      memory.sharedTold = undefined; // a page that loaded has none of them
      setReady(port);
      port.document.fit ??= true;
      return;
    }
    if (ready !== port) return;
    if (msg.type === "cf:view:window") {
      pageDialogMessage(msg, port, { capture: !!capture, hidden, inPane: !!pagePort()?.documentsOnly, tabId });
      return;
    }
    if (msg.type === "cf:view:watchResources") {
      // Each takes the checks of an ask, and one that fails is refused alone.
      const list = Array.isArray(msg.watches) && msg.watches.length <= maxWatches ? msg.watches as unknown[] : [];
      const taken = { watches: [] as PageWatch[], ids: new Set<number>() };
      listed.current = taken;
      try {
        for (const entry of list) {
          if (entry && typeof entry === "object" && !Array.isArray(entry)) receive({ origin, data: { ...entry, type: undefined, instance: msg.instance, [watchEntry]: true } });
        }
      } finally {
        listed.current = null;
      }
      if (!taken.watches.length) return;
      resources.current ??= new PageWatches(feeds, {
        open: (session, start, signal) => watchFrontendResources(mounted.current, session, start, signal),
        away: () => usePluginSurfacesStore.getState().watches[awayKey.current]?.away === true,
        tell: (values, later) => {
          // The daemon holds no text of a file the page watches, after it took the page's: it may
          // have been saved or dropped elsewhere, which the window's copy follows.
          if (values.some(v => stats.current.has(v.id) && v.result.ok && (v.result.data as { unsaved?: unknown } | null)?.unsaved === false)) pageFileUnheld(mounted.current.tabId);
          handle.current?.post({ type: "cf:view:resource", values, ...(later.length && { later }) }, "*");
        },
      });
      resources.current.add(taken.watches);
      return;
    }
    if (msg.type === "cf:view:entered" || msg.type === "cf:view:drawn") {
      if (msg.instance === instance) setStage(msg.type === "cf:view:drawn" ? "drawn" : now => now === "given" ? "entered" : now);
      return;
    }
    if (msg.type === "cf:view:tabMenu") {
      if (!id || capture || typeof msg.revision !== "number" || !Number.isSafeInteger(msg.revision)) return;
      const items = parseMenu(msg.items);
      if (!items) return;
      memory.menu = { revision: msg.revision, items };
      setMenu({ port, ...memory.menu });
      return;
    }
    if (msg.type === "cf:view:unheld") {
      if (capture) return;
      memory.unheld = msg.on === true || undefined;
      setUnheld(msg.on === true ? port : undefined);
      if (msg.on !== true) unmarkEarly();
      else if (!marked.current && !isUnheld(tabId)) marked.current = markUnheld(tabId, () => askHandIn(port));
      return;
    }
    if (msg.type === "cf:view:handedIn") {
      if (typeof msg.id === "number") memory.handIns?.get(msg.id)?.(msg.held === true);
      return;
    }
    if (msg.type === "cf:view:saves") {
      if (!id || capture || typeof msg.revision !== "number" || !Number.isSafeInteger(msg.revision) || msg.revision < 0) return;
      memory.saves = msg.revision || undefined;
      setSaves(msg.revision ? { port, revision: msg.revision } : undefined);
      return;
    }
    if (msg.type === "cf:view:scroll" || msg.type === "cf:view:remember" || msg.type === "cf:view:draft") {
      if (!target) {
        tellKept(memory, msg.id, failed("invalid", "this page has not shown that target"));
        return;
      }
      if (typeof msg.write === "number") target.writes = msg.write;
      // Only a visible interactive document keeps anything.
      if (capture || hidden) tellKept(memory, msg.id, capture ? picture : keepsNothing);
      else void keep(msg, msg.instance as string, target).then(result => { tellKept(memory, msg.id, result); });
      return;
    }
    if (msg.type === "cf:view:oversize") {
      // The page has refused it itself. Nobody may read what its call answered, so the user hears of it too.
      if (capture || hidden || typeof msg.kib !== "number") return;
      tooLarge(msg.kib);
      if (msg.instance === instance) onErrors(list => addPageError(list, { call: String(msg.call).slice(0, 40), code: "too-large", message: String(msg.error).slice(0, 300), atMs: Date.now() }));
      return;
    }
    if (msg.type === "cf:view:location") {
      if (!target || capture || hidden) return;
      const refused = target.setLocation ? target.setLocation(msg.change) : "this tab has no location";
      if (refused && msg.instance === instance) onErrors(list => addPageError(list, { call: "setLocation", code: "invalid", message: refused, atMs: Date.now() }));
      return;
    }
    if (msg.type === "cf:view:title") {
      // The tab of the target that the page names, which may be behind another by now.
      const title = typeof msg.text === "string" ? tabTitleOf(msg.text) : "";
      if (target && title && inHostTab && !capture) retitleTab("current", target.tabId, title);
      return;
    }
    if (msg.instance !== instance && !ofDocument.has(String(msg.type))) {
      // A call of a target that the page has left since, or of none. It never runs for this one.
      const answer = watchEntry in msg ? "resource" : answers[String(msg.type)];
      if (answer && Number.isSafeInteger(msg.id)) {
        port.post({ type: "cf:view:" + answer, id: msg.id, result: failed("cancelled", "the page was given another target") }, "*");
      }
      return;
    }
    if (find.hear(msg)) return;
    if (msg.type === "cf:view:pong") {
      if (probe.current?.id === msg.id) probe.current = null;
      return;
    }
    if (msg.type === "cf:view:painted") {
      const extent = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n < 1_000_000_000;
      if (capture && msg.version === version && extent(msg.overflow) && extent(msg.overflowX)) {
        capture.publish({ documentId: port.id, version, overflow: msg.overflow, overflowX: msg.overflowX });
      }
      return;
    }
    if (prefetches.receive(msg, port, !id || capture || hidden || (msg.version !== version && !page.packaged) ? null
      : (command, argsJson) => readPluginPage({ instance, binding: id, version, command, argsJson, prefetch: true, tabId }, AbortSignal.timeout(15000)),
    // A key press is no sign: arrow keys sweep a list as a pointer passing over it does.
    port.press() > 0 && !port.keyed())) return;
    if (msg.type === "cf:view:unwatchResource" || msg.type === "cf:view:cancelRead" || msg.type === "cf:view:cancelInvoke") {
      if (typeof msg.id !== "number") return;
      if (msg.type === "cf:view:unwatchResource") {
        resources.current?.remove(msg.id);
      } else {
        const call = calls.current.get(msg.id);
        if (call && call.readOnly === (msg.type === "cf:view:cancelRead")) {
          call.controller.abort();
          calls.current.delete(msg.id);
        }
      }
      return;
    }
    if (fetches.receive(msg, port, { instance, binding: id ?? "" }, !id ? noCalls : hidden && !background && failed("unavailable", "requests are paused while this tab is hidden"), () => gesture.hold(port.press()))) return;
    const backend = msg.type === "cf:view:request";
    const service = msg.type === "cf:view:credentialFetch";
    const credential = service || msg.type === "cf:view:credential" || msg.type === "cf:view:credentialStatus";
    const watch = watchEntry in msg && !!listed.current;
    if (credential || backend || msg.type === "cf:view:read" || msg.type === "cf:view:invoke" || watch) {
      const { id: seq, command, args } = msg;
      if (typeof seq !== "number" || !Number.isSafeInteger(seq) || calls.current.has(seq)) return;
      const hostRead = watch || msg.type === "cf:view:read";
      // What it asks the app itself goes on while its backend sends it other models.
      const ownCall = hostRead || msg.type === "cf:view:invoke";
      if (resources.current?.has(seq)) return;
      if (watch) {
        if (listed.current?.ids.has(seq)) return;
        listed.current?.ids.add(seq);
      }
      const respond = (result: PageResult<unknown>) => {
        if (handle.current === port) port.post({ type: watch ? "cf:view:resource" : "cf:view:response", id: seq, result }, "*");
      };
      const input = credential ? credentialArgs(msg.type, args) : null;
      const readOnly = service || watch || msg.type === "cf:view:read" || msg.type === "cf:view:credentialStatus";
      if (hidden && !background && readOnly && !watch) {
        park(port, seq);
        return;
      }
      const allowed = backend ? page.details.requests : readOnly ? page.bundle?.reads : page.bundle?.commands;
      // Whether the user's input lets this start, asked once: the answer also says whether it starts more.
      let pressed: boolean | undefined;
      const allows = () => (pressed ??= gesture.allows(port.press()));
      const entry = usePluginSurfacesStore.getState().watches[watchKey];
      const known = typeof command === "string" && (credential ? !!input && /^[A-Za-z0-9._-]{1,128}$/.test(command) : !!allowed?.includes(command));
      const given = !!args && typeof args === "object" && !Array.isArray(args) ? args : null;
      const handsIn = msg.type === "cf:view:invoke" && command === HANDS_IN;
      const keyed = handsIn && port.keyed();
      const away = entry?.error ? failed("unavailable", entry.error) : null;
      const refused = !id ? noCalls
        : !known || !given ? failed("invalid", credential
          ? "a key is named with up to 128 letters, digits, dots, hyphens and underscores, and its request takes one URL"
          : `this plugin has no ${backend ? "request" : readOnly ? "read" : "action"} ${JSON.stringify(command)} for its pages`)
        : capture && (credential || !readOnly) ? picture
        : hidden && !readOnly && !handsIn ? offScreen
        : !readOnly && !handsIn && !allows() ? noGesture
        : !watch && calls.current.size >= 8 ? tooManyCalls
        : entry?.error ? away
        : entry?.phase !== "live" || entry.instance !== instance || entry.page?.preferencesId !== id ||
          (entry.version !== version || msg.version !== version) && !(ownCall && page.packaged) ? justChanged
        : null;
      // What the page typed in the tab's own file, as the window gave it, stays with the window too,
      // whatever comes of the call, also when the window holds it back only for now (the daemon is
      // away, the page's run just changed): a daemon that was gone or restarted is handed it again
      // (stores/fileEdit.ts keepPageText). Of any other file, or a call refused for itself, nothing.
      const forNow = refused === away || refused === justChanged;
      if (handsIn && !capture && id && given && (!refused || forNow)) keepPageText(tabId, ownFileOf(entry), given);
      // A watch is the page's for as long as it wants it. One refused only because the run is away
      // or not live yet waits with the page's others, which go again once it is back (PageWatches):
      // told it is refused, the page would take it as ended and stay without its data. One refused
      // for itself, or for a version or binding that is not the page's, is told at once.
      const waits = watch && (refused === away || (refused === justChanged && entry?.phase !== "live"));
      // So does a change of the user's text of the tab's file (HOLDS_TEXT), a save too: the window
      // refused it before it went, so nothing of it ran, and it goes once the run is back, with the
      // text and the etag that the page sent at the press. One whose answer did not come may have
      // written, and is never sent again by itself.
      const holdsText = !watch && msg.type === "cf:view:invoke" && typeof command === "string" && HOLDS_TEXT.has(command);
      const later = refused !== null && holdsText && (refused === away || (refused === justChanged && entry?.phase !== "live"));
      if ((refused && !waits && !later) || !id || !given || typeof command !== "string") {
        respond(refused ?? noCalls);
        return;
      }
      const fields = hostRead ? selectedFields(msg.select) : {};
      if (!fields) {
        respond(notSelected);
        return;
      }
      const argsJson = JSON.stringify(args);
      // A page in a capture draws the first value of each and takes no other (pageClient.js).
      if (watch) {
        listed.current?.watches.push({ id: seq, resource: command, argsJson, ...fields });
        if (command === "file.stat") stats.current.add(seq);
        return;
      }
      // How long a change of the text waits for the page's run, from the press, which is asked of
      // now: it lets this call go once the run is back, and no other.
      // oxlint-disable-next-line react/purity -- this runs on a page's message, never while rendering.
      const until = performance.now() + RUN_WAIT_MS;
      if (holdsText) allows();
      const packaged = ownCall && page.packaged;
      /** It goes once the run is live with a page other than `before`; past `until` it says why. */
      const waitForRun = (before: PluginPage | null | undefined) => {
        const controller = new AbortController();
        calls.current.set(seq, { controller, readOnly, acts: false, handsIn });
        void runWaits.wait(() => {
          const now = usePluginSurfacesStore.getState().watches[watchKey];
          if (now?.error || now?.phase !== "live" || now.away || (before && now.page === before)) return "wait";
          // The page on screen is another than the run's until the window has drawn that one.
          const { instance: own, binding, version: drawn } = mounted.current;
          if (now.instance !== own || now.page?.preferencesId !== binding || now.version !== drawn) return "wait";
          return msg.version !== drawn && !packaged ? justChanged : null;
        }, () => {
          // Past the wait it says why, and the page keeps its text.
          const why = usePluginSurfacesStore.getState().watches[watchKey]?.error;
          const within = `within ${String(RUN_WAIT_MS / 1000)} seconds, so nothing was written`;
          return failed("unavailable", why ? `Code Foundry was not back ${within}: ${why}` : `${provider ?? caller ?? "the plugin"} did not start again ${within}`);
        }, controller.signal, until - performance.now()).then(refusal => {
          if (calls.current.get(seq)?.controller !== controller) return;
          calls.current.delete(seq);
          if (refusal) respond(refusal);
          else if (refusal === null) start({ binding: mounted.current.binding, version: usePluginSurfacesStore.getState().watches[watchKey]?.version ?? mounted.current.version }, true);
        });
      };
      /** `late`: after a wait for the run, which the press let it do and nothing more. */
      const start = (run: { binding: string; version: number }, late = false) => {
        const request = { instance, binding: run.binding, version: run.version, argsJson, tabId, ...fields };
        const sentOn = usePluginSurfacesStore.getState().watches[watchKey]?.page;
        const controller = new AbortController();
        const asks = msg.type === "cf:view:invoke" ? new AbortController() : undefined;
        const call: PageCall = { controller, readOnly, acts: backend || !!asks, asks, navigates: !!asks && opensTab(command), handsIn };
        calls.current.set(seq, call);
        // An act that opens a tab: its page's document loads now, if the press did not start it.
        if (call.navigates) preloadFor(command);
        // It came with the user's press (allows above): the tab it opens with the focus takes the keyboard.
        const opened = call.navigates ? (tab: OpenedTab) => { keyboardToOpened(tab, tabId); } : undefined;
        // One that goes late starts no action of the press's, which would let the page start more.
        const acts = readOnly || late || !allows() ? undefined : gesture.start();
        // A read (a watch has returned above) holds the press it came within until it answers.
        const held = readOnly ? gesture.hold(port.press()) : undefined;
        let declined = false;
        // oxlint-disable-next-line react/purity -- this runs on a page's message, never while rendering.
        const began = Date.now();
        // The number that an act's reply brought for the page's watches, which they wait for in place of asking Settle.
        let replied: SettledReply | undefined;
        const session = readOnly ? undefined : resources.current?.settleSession();
        const settle = session ? { session, got: (reply: SettledReply | undefined) => { replied = reply; } } : undefined;
        const promise: Promise<PageResult<unknown>> = input?.url
          ? credentialFetch({ instance, binding: id }, command, input.url, controller.signal)
          : credential
          ? pageCredential(port.id, instance, id, command, !readOnly, controller.signal, input?.origin)
          : backend
          ? requestPageBackend({ instance, binding: id, version, name: command, inputJson: argsJson, context: usePluginSurfacesStore.getState().watches[watchKey]?.context }, controller.signal)
          // Before a page reads the file's held text, the window's copy of it goes in again where it is not.
          : msg.type === "cf:view:read" && command === UNSAVED ? pageTextFirst(tabId, given).then(() => runFrontendCall({ ...request, command, readOnly }, controller.signal))
          : runFrontendCall({ ...request, command, readOnly, ...(!readOnly && msg.yes === true && { yes: true }), ...(!readOnly && msg.ask === true && { ask: true }), ...(!readOnly && msg.pick === true && { pick: true }), ...(!readOnly && command === QUESTION && pageDialogOnTop(port.id) && { overPageDialog: true }) }, controller.signal, asks?.signal, acts?.agreed, settle, opened);
        void promise
          .then(async result => {
            if (call.navigates) preloadAnswered(command, result.ok);
            declined = !result.ok && result.code === "declined";
            if (result.ok && pageOperations.get(command)?.waitsForUser) {
              if (questionAnswer(result.data) === "declined") declined = true;
              else acts?.agreed();
            }
            // A view's editor hands the user's unsaved text in as the window's does: the window follows.
            if (result.ok && !readOnly && HOLDS_TEXT.has(command)) heldChanged();
            if (!readOnly && HOLDS_TEXT.has(command)) pageTextAnswered(tabId, command, given, result);
            const path = result.ok && keyed ? handedIn(result.data) : null;
            if (path !== null) setTyped(now => now?.path === path ? now : { path, held: false });
            if (result.ok && credential) acts?.agreed();
            if (call.acts && !call.left && result.ok && !controller.signal.aborted) {
              call.done = true;
              // A request to the plugin's backend may have done anything; an action says what it changes.
              await resources.current?.settled(began, backend ? undefined : command, replied);
            }
            if (call.left) {
              tellEnd(command, provider ?? caller ?? page.title, result);
              return;
            }
            if (controller.signal.aborted) return;
            respond(result);
          }, (err: unknown) => {
            // The daemon refused it before any of it ran, as the page's run changed under it, which
            // the window had not heard yet: it goes again with the next run's page, within its wait.
            if (holdsText && isPageCallNotRun(err) && !call.left && !controller.signal.aborted && performance.now() < until) {
              waitForRun(sentOn);
              return;
            }
            const failure = pageFailure(err);
            if (call.navigates) preloadAnswered(command, false);
            // The daemon's refusal of a hand-in comes this way, as one that is behind a newer text.
            if (!readOnly && HOLDS_TEXT.has(command)) pageTextAnswered(tabId, command, given, failure);
            if (call.left) tellEnd(command, provider ?? caller ?? page.title, failure);
            else if (!controller.signal.aborted) respond(failure);
          })
          .finally(() => {
            acts?.end(declined);
            held?.end();
            if (calls.current.get(seq)?.controller === controller) calls.current.delete(seq);
          });
      };
      // A page that is of the run that went away: its binding and version may not be the next run's,
      // which the window has once that run sent its page. The run may say that it is live first.
      if (later) waitForRun(entry?.away && !entry.rejoined ? entry.page : undefined);
      else start({ binding: id, version: entry?.version ?? version });
      return;
    }
    if (msg.type === "cf:view:shared") {
      if (typeof msg.seq !== "number" || typeof msg.patch !== "object" || !msg.patch || Array.isArray(msg.patch)) return;
      if (capture || hidden) {
        tellKept(memory, msg.id, capture ? picture : failed("unavailable", "a page behind another tab changes no shared values"));
      } else {
        void changeShared(instance, id, msg.patch as SharedValues).then(result => {
          if (!result.ok && result.code === "too-large") tooLarge(8);
          tellKept(memory, msg.id, result);
        });
      }
      // Also when nothing changed: the page then hears what is kept.
      memory.sharedSeq = msg.seq;
      setSharedSeq(msg.seq);
      return;
    }
    if (msg.type === "cf:view:act") {
      if (typeof msg.id === "number" && Number.isSafeInteger(msg.id)) actInBackend(port, msg.id, msg.command, msg.version);
      return;
    }
    // Only a visible interactive document can send shortcuts, even on a forged gesture.
    if (capture || hidden) return;
    const chord = frameChordOf(data);
    if (chord && port.present()) {
      // The page's own Save. Its key press in the page lets it write, and nothing more is given:
      // the page can post this message itself.
      const saves = memory.saves && frameSaveChord(chord);
      const run = () => {
        if (find.chord(chord)) return;
        if (saves) {
          port.post({ type: "cf:view:save", revision: memory.saves }, "*");
          return;
        }
        forwardFrameChord(chord, paneId, lastChord, (key, origin) => { port.runKey(key, origin); }, { vouched: port.vouched() });
      };
      // With the page in full screen the app's window is out of sight: a chord that runs something
      // there runs once the page has left it, where the user sees it. Escape and the page's own
      // keys, its Save among them, leave it as it is.
      if (find.takes(chord) || (!saves && frameChordRuns(chord, paneId, port.vouched()))) port.windowed(run);
      else run();
    }
  }

  /** An action of the page's backend. It gets its name alone: no data, context or form values come from the document. */
  function actInBackend(port: PageHandle, id: number, key: unknown, asked: unknown) {
    const reply = (result: PageResult<null>) => { port.post({ type: "cf:view:response", id, result }, "*"); };
    // Read the watch now. A new view may have arrived before React rendered it.
    const { watches, pending } = usePluginSurfacesStore.getState();
    const entry = watches[watchKey];
    const refused = capture ? picture : hidden ? offScreen
      : !gesture.allows(port.press()) ? noGesture
      : entry?.error ? failed("unavailable", entry.error)
      : entry?.phase !== "live" || entry.instance !== instance || entry.version !== version || asked !== version ? justChanged
      : typeof key !== "string" || !entry.page?.actions?.includes(key) ? failed("invalid", `the page's backend offers no action ${JSON.stringify(key)} now`)
      : pending[watchKey]?.[key] ? failed("unavailable", "this action is still running")
      : null;
    if (refused || typeof key !== "string") {
      reply(refused ?? justChanged);
      return;
    }
    const label = entry?.page?.details.labels[key] ?? key;
    const acts = gesture.start();
    const began = Date.now();
    void runPageAction(watchKey, key).then(async result => {
      if (result.ok) await resources.current?.settled(began);
      if (handle.current === port) reply(result);
      // Nobody else is left to say so.
      else if (!result.ok) notify({ level: "error", title: label + " failed", description: result.error });
    }).finally(() => { acts.end(); });
  }

  return <>
    {find.bar}
    <div ref={box} className="relative min-h-0 flex-1">
      <NativePage
        key={String(fresh)}
        group={group}
        family={group && family}
        fresh={fresh}
        srcDoc={srcDoc}
        assets={page.bundle?.assets}
        packageSession={!capture && id && !page.packaged ? session : undefined}
        fullscreen
        dialogs={!capture}
        onDialog={packet => { if (handle.current) pageDialogSaid(packet, handle.current, { tabId, paneId }); }}
        scheme={theme.scheme}
        background={theme.slots["--cf-surface"] ?? "Canvas"}
        name={provider ?? page.title}
        testId="plugin-document"
        attach={attach}
        blocked={!ready || !loaded || covered || guarded}
        backgrounded={behind}
        dialogShown={dialogOpen}
        takesKeyboard={!capture}
        onMessage={receive}
        onEnter={() => { find.entered(); focusOwnPane(paneId); }}
        onLoad={() => {}}
        onFailed={fail}
        onMissing={url => {
          const missing = handle.current && memoryOf(handle.current.document).missing;
          if (missing && missing.length < 20) missing.push(url);
        }}
      />
      {/* A document that had another page covers it with bars only if it takes a while: most draw in a few frames. */}
      {(covered || !ready || !loaded) && <div className="absolute inset-0 bg-cf-surface p-4" role="status" aria-label="Loading view" data-page-cover=""><Skeleton className={cn("h-20", covered && ready && loaded && "animate-late")} /></div>}
    </div>
  </>;
}

/** A plugin's operations stay usable when its document is not. Check the
 * live revision again before sending a click. */
function PageDetails({ page, version }: { page: PluginPage; version: number }) {
  const { watchKey, instance } = useViewCtx();
  const pending = usePluginSurfacesStore(s => s.pending[watchKey]);
  function invoke(key: string) {
    const live = usePluginSurfacesStore.getState().watches[watchKey];
    if (live?.instance !== instance || live.version !== version || live.phase !== "live" ||
      live.error || !live.page?.actions?.includes(key)) return;
    void runPageAction(watchKey, key).then(result => {
      if (!result.ok) notify({ level: "error", title: "The plugin did not take that", description: result.error });
    });
  }
  return (
    <div className="min-h-0 flex-1 overflow-auto p-4">
      <h3 className="text-subheading">{page.title}</h3>
      {page.details.summary && <p className="mt-1 wrap-anywhere whitespace-pre-wrap text-body-sm text-cf-text-muted">{page.details.summary}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        {page.actions?.map(key => (
          <Button key={key} size="sm" variant="outline" disabled={!!pending?.[key]} onClick={() => { invoke(key); }}>
            {page.details.labels[key] ?? key}
          </Button>
        ))}
      </div>
    </div>
  );
}

/** What a role's page is told of the part its tab shows (Snapshot.location). */
export type PageLocation = ViewLocation | GalleryLocation | DiffLocation | PullRequestDiffLocation | ProjectLocation | null;

export interface PageBodyProps {
  tabId: string;
  identity: string;
  page: PluginPage;
  version: number;
  /** The version its document was opened with, which a new run of the plugin can go on with. */
  opened?: number;
  /** The plugin's stream broke off, and the page waits for it. */
  away?: boolean;
  location?: PageLocation | undefined;
  setLocation?: LocationWrite | undefined;
  /** The page's document can be given another target, so the next tab of the surface can have it. */
  reusable?: boolean | undefined;
  /** With `reusable`: the next tab of another surface of the plugin with the same family can have
   * it too, the Projects tab's three views (hostkit.ViewRole.Family). */
  family?: string | undefined;
}

/** What a page body that is a view's built-in has in place of a fallback. */
export interface BuiltInPage {
  elsewhere: Elsewhere | null;
}

/** `children` is the app's own view of the tab, the view's built-in, for a page that takes its
 * place (`provider`): one switch away in the tab menu. A built-in's page (`builtIn`) has nothing
 * to switch to, and says what failed in the app's card.
 * The switch and fallback live in the shell, so even a stuck document can
 * be dismissed. A screenshot must never pass off a fallback as the page. */
export function PluginPageBody({ page, version, opened = version, away = false, identity, tabId, location, setLocation, reusable, family, above, children, provider, builtIn }: PageBodyProps & { above?: ReactNode; children?: ReactNode; provider?: string; builtIn?: BuiltInPage | undefined }) {
  const available = usePagePortAvailable();
  const hidden = useShellPane()?.background;
  const capture = useContext(PageCaptureContext);
  const [mode, setMode] = useState<"custom" | "other">(() => !builtIn && tabState(identity)?.other ? "other" : "custom");
  const [failure, setFailure] = useState<{ reason: string; stalled: boolean } | null>(null);
  const switchTo = useCallback((mode: "other" | "custom") => {
    const go = () => {
      rememberTab(tabId, identity, { other: mode === "other" });
      setMode(mode);
      if (mode === "custom") setFailure(null);
    };
    if (mode === "custom" || !isUnheld(tabId)) {
      go();
      return;
    }
    // Away from the page drops it: what was typed in it a moment ago goes in first, as before a close.
    void handInFirst([tabId]).then(async (still) => {
      const tab = useLayoutStore.getState().tabs[tabId];
      if (still.size === 0 || (await confirmDropUnheld(tab?.name || tab?.title || ""))) go();
    });
  }, [tabId, identity]);
  const fail = useCallback((reason: string, stalled = false) => { setFailure({ reason, stalled }); }, []);
  // Whoever develops the plugin sees them on the page, everyone else next to its details.
  const [errors, setErrors] = useState<readonly PageError[]>([]);
  const { watchKey, instance } = useViewCtx();
  // A frontend-only version identifies the package. For an executable
  // the version belongs to the model. NativePage reloads on new assets.
  const frontendOnly = page.bundle && !page.packaged;
  const documentKey = frontendOnly ? opened : page.html;
  // What went wrong belongs to this target in this document, and goes with either.
  const [of, setOf] = useState({ instance, documentKey, assets: page.bundle?.assets, away });
  const replaced = of.instance !== instance || of.documentKey !== documentKey || of.assets !== page.bundle?.assets;
  if (replaced || of.away !== away) {
    setOf({ instance, documentKey, assets: page.bundle?.assets, away });
    // A page that could not open while the plugin was away gets another try once it is back.
    if (replaced || !away) setFailure(null);
    if (replaced) setErrors([]);
  }
  usePageReport({ instance, preferencesId: capture ? undefined : page.preferencesId, version }, failure && (failure.reason || (failure.stalled ? "The page stopped responding" : "The page did not say why")), errors);
  const plugin = usePluginSurfacesStore(s => s.watches[watchKey]?.plugin);
  const dev = usePluginsStore(s => !!plugin && !!s.byName[plugin]?.dev);
  const failed = mode === "custom" && !!failure;
  const reason = failed ? failure.reason : "";
  useEffect(() => {
    if (!available) capture?.publish({ error: "WebKit is unavailable for the custom page" });
    else if (failed) capture?.publish({ error: "the custom page failed to load or render" + (reason && ": " + reason) });
  }, [available, failed, capture, reason]);
  const fallback = provider && !builtIn ? children : <PageDetails page={page} version={version} />;

  const custom = mode === "custom" && !failure;
  const other = provider ? "Built-in" : "Details";
  useLayoutEffect(() => {
    // A built-in is what the tab falls back to: there is nothing to switch to.
    if (capture || hidden || !available || builtIn) return;
    return bindTabMenu(tabId, "fallback", {
      title: custom ? (provider ? "Switch to Built-in" : "Plugin details") : "Show " + (provider ?? page.title),
      run: () => { switchTo(custom ? "other" : "custom"); },
    });
  }, [capture, hidden, available, builtIn, tabId, custom, provider, page.title, switchTo]);
  if (hidden && (!available || !custom)) return null;
  if (!available) return fallback;
  if (builtIn && failed) {
    return (
      <>
        {above}
        <BuiltInFailure
          heading={failure.stalled ? "The view stopped responding" : "The view could not load"}
          reason={reason || "The page did not say why"}
          retry={() => { switchTo("custom"); }}
          elsewhere={builtIn.elsewhere}
        />
      </>
    );
  }
  return (
    <>
      {(failed || (!custom && !provider) || (errors.length > 0 && (dev || !custom))) && <div className="shrink-0 border-b border-cf-divider bg-cf-surface px-4 py-1.5">
        <div className="flex items-center gap-1">
          <Button size="xs" variant={custom ? "secondary" : "ghost"} aria-pressed={custom} className="min-w-0" onClick={() => { switchTo("custom"); }}>
            <span className="truncate">{failed ? "Retry " : ""}{provider ?? page.title}</span>
          </Button>
          <Button size="xs" variant={!custom ? "secondary" : "ghost"} aria-pressed={!custom} onClick={() => { switchTo("other"); }}>{other}</Button>
          {failed && <span role="status" className="text-caption text-cf-text-muted">{failure.stalled ? "Custom view stopped responding" : "Custom view failed"}</span>}
          {!failed && <PageErrors errors={errors} threadId={null} page={page.title} className="ml-auto" />}
        </div>
        {reason && <p className="mt-1 line-clamp-4 wrap-anywhere text-caption text-cf-text-muted select-text" data-testid="page-failure">{reason}</p>}
      </div>}
      {custom && above}
      {/* A new document must complete its own handshake, even if its HTML reverts during load. */}
      {custom ? <DocumentBody key={documentKey} page={page} version={version} opened={opened} identity={identity} tabId={tabId} provider={provider} location={location} setLocation={setLocation} reusable={reusable} family={family} onFail={fail} onErrors={setErrors} /> : fallback}
    </>
  );
}

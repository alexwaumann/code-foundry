import { lazy, Suspense, useCallback, useContext, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { pageCachePolicy, useCacheablePage } from "@/shell/pageCache";
import { frameNonce } from "@/lib/bridge";
import { bindTabMenu, parseMenu, type PageMenuItem } from "./tabMenu";
import { PageStreams } from "./pageStreams";
import { DashboardPrefetch } from "./dashboardPrefetch";
import { pluginDiffWarm } from "./pluginDiffWarm";
import { PageFetches } from "./pageFetch";
import { credentialArgs } from "./credentialArgs";
import { credentialFetch, pageCredential } from "@/api/pageCredential";
import { followRevert, runFrontendCall } from "./frontendAction";
import { useWindowDialog } from "./windowDialog";
import { usePageDictation } from "./usePageDictation";
import { usePageReport } from "./usePageReport";
import { useReviewPreferences } from "./reviewPreferences";
import { navigationAsks } from "./pageAction";
import { useThreadPrompt } from "./useThreadPrompt";
import { getFrontendSnapshot, requestPageBackend, watchFrontendEvents, watchFrontendResource, type ResourceResultView, type FrontendEventView, type PluginPage } from "@/api/plugin";
import { pageFailure } from "@/api/pageFailure";
import { errorMessage, runStream } from "@/api/stream";
import { NativePage, type PageHandle, type PageMessage } from "@/components/files/NativePage";
import { focusOwnPane, forwardFrameChord, replayKey } from "@/components/files/frameInput";
import { PageErrors } from "@/components/files/PageErrors";
import { usePagePortAvailable } from "@/components/files/pagePort";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { frameChordOf } from "@/keys/frameKeys";
import { notify } from "@/lib/notify";
import { addPageError, documentErrorOf, documentFailureOf, type PageError } from "@/lib/pageErrors";
import { useActiveTheme } from "@/lib/theme";
import type { PageDocument } from "@/components/files/pageDocuments";
import { useShellPane } from "@/shell/paneContext";
import { actOnElement, usePluginSurfacesStore } from "@/stores/pluginSurfaces";
import { usePluginsStore } from "@/stores/plugins";
import { useViewCtx } from "./context";
import { PageCaptureContext } from "./pageCapture";
import { loadPreferences, rememberTab, savePreferences, tabState } from "./pageState";
import { documentSource } from "./documentSource";
import { changeShared, surfaceOf, useSharedPreferences, type SharedValues } from "./sharedPreferences";
import type { DiffLocation, PullRequestDiffLocation, ViewLocation } from "@/pagelib/view";
import type { LocationWrite } from "./locationWrites";

const WindowPrompt = lazy(() => import("./WindowPrompt"));
const ComposeDialog = lazy(() => import("./ComposeDialog"));
const ThreadDialog = lazy(() => import("./ThreadDialog"));

const probeInterval = 3000;
/** How long a document that another tab left has to come to its new target. One that is still busy
 * with the old one is not worth a longer wait: a new document takes about this long. */
const enterWait = 500;

/** What a document says of itself, whatever it shows. All else is of the target it names. */
const ofDocument = new Set(["cf:view:pong", "cf:view:tabMenu", "cf:view:shared", "cf:chord"]);
/** Answers to what a page asks, by the message. The rest of its messages get none. */
const answers: Readonly<Record<string, "response" | "resource" | "result">> = {
  "cf:view:act": "result", "cf:view:watchResource": "resource", "cf:view:read": "response", "cf:view:invoke": "response", "cf:view:request": "response", "cf:view:dialog": "response",
  "cf:view:dictate": "response", "cf:view:fetch": "response", "cf:view:credential": "response", "cf:view:credentialStatus": "response", "cf:view:credentialFetch": "response",
};

/** What stays with a document when another tab takes it. */
interface DocumentMemory {
  /** Every target it was given, with where its values are kept and the last write to them that was heard. */
  targets: Map<string, { tabId: string; identity: string; id: string | undefined; setLocation?: LocationWrite | undefined; writes: number }>;
  /** Its last write to the shared values. It skips what it hears before its own. */
  sharedSeq: number;
  /** Files it asked for that are not in its package. */
  missing: string[];
  /** It was given a read back that met a hidden page, and asks nothing until it hears that it is in view. */
  parked?: boolean;
  menu?: { revision: number; items: PageMenuItem[] };
}
const memories = new WeakMap<PageDocument, DocumentMemory>();
function memoryOf(doc: PageDocument): DocumentMemory {
  const memory = memories.get(doc) ?? { targets: new Map(), sharedSeq: 0, missing: [] };
  memories.set(doc, memory);
  return memory;
}

/** Gives a read back to a page behind another tab, which asks again once it is in view (cf:view:resume). */
function park(port: PageHandle | null, id: number) {
  if (!port) return;
  memoryOf(port.document).parked = true;
  port.post({ type: "cf:view:held", id }, "*");
}

type DocumentProps = PageBodyProps & {
  provider: string | undefined;
  /** The document is gone. `reason` is why, "" when nothing says. */
  onFail: (reason: string, stalled?: boolean) => void;
  /** Every uncaught failure the document in view survived. */
  onErrors: (change: (list: readonly PageError[]) => readonly PageError[]) => void;
};

/** A page for one target. Another target, or the same one in another tab, is another body, also
 * when it goes on with the same document. So nothing that is known here of one is left for the next. */
function DocumentBody({ page, version, identity, tabId, provider, location, setLocation, reusable, onFail, onErrors }: DocumentProps) {
  const { instance, watchKey } = useViewCtx();
  const inHostTab = !!provider;
  const pane = useShellPane();
  const paneId = pane?.paneId ?? null;
  const hidden = !!pane?.background;
  const capture = useContext(PageCaptureContext);
  const active = useActiveTheme();
  const theme = useMemo(() => capture ? { slots: capture.theme.vars, scheme: capture.theme.scheme } : active, [active, capture]);
  const { prompt, request: dialog } = useThreadPrompt();
  const caller = usePluginSurfacesStore(s => s.watches[watchKey]?.plugin);
  const windowDialog = useWindowDialog(tabId, identity, provider ?? caller ?? instance, version);
  const dictation = usePageDictation(provider ?? caller ?? instance, !!page.preferencesId && !capture && !hidden);
  const review = useReviewPreferences(page, !!capture);
  const { mergeMethod, recentReviewers } = review.controls;
  const canDictate = !!page.preferencesId && !capture && dictation.available;
  const handle = useRef<PageHandle | null>(null);
  const [menu, setMenu] = useState<{ port: PageHandle; revision: number; items: PageMenuItem[] }>();
  const selection = useRef<{ port: PageHandle; token: string; until: number; version: number; fromMenu: boolean } | null>(null);
  const [ready, setReady] = useState<PageHandle | null>(null);
  const [waiting, setWaiting] = useState(false);
  // A document from another tab still shows what that one had. It is covered until it has drawn
  // this target, so that is never seen here.
  const [stage, setStage] = useState<"given" | "entered" | "drawn">("drawn");
  const covered = stage !== "drawn";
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
  useLayoutEffect(() => () => { selection.current = null; }, [ready, hidden, capture, version]);
  useLayoutEffect(() => {
    if (!menu?.items.length || hidden || capture || covered || !ready || menu.port !== ready) return;
    const remove = bindTabMenu(tabId, "contribution", {
      items: menu.items, owner: provider ?? caller ?? instance,
      select(key) {
        if (handle.current !== ready) return;
        const token = frameNonce();
        selection.current = { port: ready, token, until: performance.now() + 1500, version, fromMenu: true };
        ready.post({ type: "cf:view:tabSelected", revision: menu.revision, id: key, selection: token }, "*");
      },
    });
    return () => { remove(); if (selection.current?.fromMenu) selection.current = null; };
  }, [tabId, menu, hidden, capture, covered, ready, caller, provider, instance, version]);
  const shared = useSharedPreferences(instance);
  const [sharedSeq, setSharedSeq] = useState(0);
  const saved = useRef<unknown>(tabState(identity)?.state ?? null);
  const [loaded, setLoaded] = useState(!id);
  // Read once for the target, in parallel with WebKit startup. A model
  // refresh must never replace the page's latest edits with an old read.
  useEffect(() => {
    if (!id) return;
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
  }, [instance, id, onFail]);
  const calls = useRef(new Map<number, { controller: AbortController; readOnly: boolean; asks?: AbortController | undefined }>());
  const [dashboard] = useState(() => new DashboardPrefetch());
  const [feeds] = useState(() => new PageStreams());
  const [fetches] = useState(() => new PageFetches());
  const cacheable = loaded && !capture && id && page.bundle && !page.packaged;
  const session = page.bundle?.packageSession;
  // The same package, running, in the same pane.
  const group = reusable && id && session && paneId && !capture && !page.packaged ? JSON.stringify([paneId, surfaceOf(instance), page.key, session]) : undefined;
  const background = useCacheablePage(tabId, cacheable ? ready?.evict : undefined, page.bundle?.backgroundOwner, group);
  // Behind another tab a page reads nothing, so it could not follow to another location. It hears of
  // the last one once it is in view again.
  const [told, setTold] = useState(location);
  if (told !== location && (!hidden || background)) setTold(location);
  useLayoutEffect(() => {
    feeds.setHidden(hidden, pageCachePolicy.subscribeMs, background);
    if (!hidden) return;
    dashboard.hint(null);
    if (background === false) fetches.stop(handle.current);
    // A prompt belongs to the document that was visible at the gesture.
    // Settle its promise as well as dismissing any native confirmation.
    for (const [seq, call] of calls.current) {
      if (call.readOnly && background !== false) continue;
      if (call.asks) {
        call.asks.abort();
        continue;
      }
      call.controller.abort();
      calls.current.delete(seq);
      if (call.readOnly) park(handle.current, seq);
      else handle.current?.post({ type: "cf:view:response", id: seq, result: { ok: false, reason: "cancelled", error: "Action cancelled" } }, "*");
    }
  }, [hidden, feeds, fetches, dashboard, background]);
  const resources = useRef(new Map<number, () => void>());
  const streams = useRef(new Map<string, () => void>());
  const endCalls = useCallback(() => {
    for (const stop of streams.current.values()) stop();
    streams.current.clear();
    for (const stop of resources.current.values()) stop();
    resources.current.clear();
    for (const call of calls.current.values()) call.controller.abort();
    calls.current.clear();
    fetches.stop();
  }, [fetches]);
  // A document that goes on to another tab has ended its calls itself, and gets no answers to them.
  const attach = useCallback((h: PageHandle | null) => {
    endCalls();
    feeds.dispose();
    capture?.publish(null);
    // Back from the other view is a new document, for whoever wants to be rid of this one.
    if (handle.current && tabState(identity)?.standard) handle.current.document.fit = false;
    handle.current = h;
    // A reconnect can deliver a new package with the same version number.
    if (h) {
      const { sharedSeq, menu } = memoryOf(h.document);
      setReady(h.taken ? h : null);
      setStage(h.taken ? "given" : "drawn");
      setMenu(menu && { port: h, ...menu });
      setWaiting(false);
      setSharedSeq(sharedSeq);
      onErrors(() => replaced.current ? [{ call: "Page opened again", code: "failed", message: replaced.current, atMs: Date.now(), count: 1 }] : []);
    }
  }, [capture, endCalls, feeds, identity, onErrors]);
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
    if (loaded && ready && ready === handle.current) ready.post({ type: "cf:view:shared", values: shared, seq: sharedSeq }, "*");
  }, [ready, loaded, shared, sharedSeq]);

  const isCovered = useEffectEvent(() => covered);
  useEffect(() => {
    if (!loaded || !ready || ready !== handle.current) return;
    const { targets } = memoryOf(ready.document);
    const writes = targets.get(instance)?.writes ?? 0;
    targets.set(instance, { tabId, identity, id, setLocation, writes });
    const tab = tabState(identity);
    ready.post({
      type: "cf:view:snapshot",
      capture: !!capture,
      controls: { dictation: canDictate, mergeMethod, recentReviewers },
      instance,
      inHostTab,
      model: page.model ?? null,
      actions: page.actions ?? [],
      requests: page.details?.requests ?? [],
      events: page.bundle?.events ?? [],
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
    }, "*");
  }, [page, version, theme, ready, loaded, tabId, identity, id, instance, capture, inHostTab, told, setLocation, canDictate, mergeMethod, recentReviewers]);

  // After the snapshot, so a page with another target has ended what waited.
  useEffect(() => {
    if (!ready || ready !== handle.current || (hidden && !background)) return;
    const memory = memoryOf(ready.document);
    if (!memory.parked) return;
    memory.parked = false;
    ready.post({ type: "cf:view:resume" }, "*");
  }, [ready, hidden, background]);

  /** Keeps what a page says of one target, which may be one that it has left since. */
  function keep(msg: Record<string, unknown>, of: string, { tabId, identity, id }: { tabId: string; identity: string; id: string | undefined }) {
    if (msg.type === "cf:view:scroll") {
      const { x, y } = msg;
      if (typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y)) {
        rememberTab(tabId, identity, { scroll: { x, y } });
      }
      return;
    }
    if (msg.state === undefined) return;
    const json = JSON.stringify(msg.state);
    // Two full Markdown drafts (65,536 characters with JSON escapes)
    // plus tab controls. Persistent preferences retain their own limit.
    const limit = msg.type === "cf:view:draft" ? 800 : 8;
    if (new TextEncoder().encode(json).length > limit * 1024) {
      notify({ level: "warning", id: "page-size-" + identity, title: `Plugin state exceeds the ${String(limit)} KiB limit` });
      return;
    }
    if (msg.type === "cf:view:draft") {
      rememberTab(tabId, identity, { draft: msg.state });
      return;
    }
    if (of === instance) saved.current = msg.state;
    if (id) void savePreferences(of, id, json);
    else rememberTab(tabId, identity, { state: msg.state });
  }

  // The document is the SDK's script and then the page's HTML.
  const source = (port: PageHandle) => ({ entry: assetEntry, before: srcDoc.slice(0, -page.html.length).split("\n").length - 1, missing: memoryOf(port.document).missing });
  function receive({ origin, data }: PageMessage) {
    const port = handle.current;
    if (!port || origin !== "null" || typeof data !== "object" || data === null) return;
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
      setReady(port);
      port.document.fit ??= true;
      return;
    }
    if (ready !== port) return;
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
    if (msg.type === "cf:view:scroll" || msg.type === "cf:view:remember" || msg.type === "cf:view:draft") {
      if (!target) return;
      if (typeof msg.write === "number") target.writes = msg.write;
      // Only a visible interactive document keeps anything.
      if (!capture && !hidden) keep(msg, msg.instance as string, target);
      return;
    }
    if (msg.type === "cf:view:location") {
      if (!target || capture || hidden) return;
      const refused = target.setLocation ? target.setLocation(msg.change) : "this tab has no location";
      if (refused && msg.instance === instance) onErrors(list => addPageError(list, { call: "setLocation", code: "invalid", message: refused, atMs: Date.now() }));
      return;
    }
    if (msg.instance !== instance && !ofDocument.has(String(msg.type))) {
      // A call of a target that the page has left since, or of none. It never runs for this one.
      const answer = answers[String(msg.type)];
      if (answer && Number.isSafeInteger(msg.id)) {
        port.post({ type: "cf:view:" + answer, id: msg.id, ...(answer === "result" ? { ok: false } : { result: { ok: false, reason: "cancelled", error: "The page was given another target" } }) }, "*");
      }
      return;
    }
    // Tab picks and dialog confirmations originate in the shell. Consume one receipt for
    // this exact visible document. All ordinary grant checks still apply.
    function gesture() {
      const pick = selection.current;
      if (!pick || pick.token !== msg.selection) return port?.present();
      selection.current = null;
      return (msg.type !== "cf:view:dialog" || pick.fromMenu) && pick.port === port && !hidden && !capture && pick.version === version && performance.now() <= pick.until;
    }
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
    if (msg.type === "cf:view:watch" || msg.type === "cf:view:unwatch") {
      const source = msg.source;
      if (typeof source !== "string" || !page.bundle?.events.includes(source)) return;
      if (msg.type === "cf:view:unwatch") {
        streams.current.get(source)?.();
        streams.current.delete(source);
      } else if (capture && !streams.current.has(source)) {
        // Send every initial event together, including the empty case. A
        // live feed has no marker for the end of its initial snapshot.
        if (!id) {
          fail("The page has no binding to read events with");
          return;
        }
        const controller = new AbortController();
        streams.current.set(source, () => { controller.abort(); });
        void getFrontendSnapshot(instance, version, id, source, controller.signal).then((events) => {
          if (!controller.signal.aborted) port.post({ type: "cf:view:events", source, events }, "*");
        }, (err: unknown) => {
          if (!controller.signal.aborted) fail(`The events of "${source}" could not be read: ${errorMessage(err)}`);
        });
      } else if (!streams.current.has(source)) {
        streams.current.set(source, feeds.subscribe(() => runStream<FrontendEventView>({
          open: (signal) => watchFrontendEvents(instance, version, source, signal),
          onEvent: (event) => { if (handle.current === port) port.post({ type: "cf:view:event", source, ...event }, "*"); },
        })));
      }
      return;
    }
    if (msg.type === "cf:view:prefetchPullRequest") {
      const entry = usePluginSurfacesStore.getState().watches[watchKey];
      if (!capture && !hidden && entry?.phase === "live" && !entry.error && entry.instance === instance &&
        entry.version === version && msg.version === version && entry.view?.page?.bundle?.reads?.includes("pr.detail")) {
        dashboard.hint(msg.target);
      }
      return;
    }
    if (msg.type === "cf:view:unwatchResource" || msg.type === "cf:view:cancelRead" || msg.type === "cf:view:cancelInvoke") {
      if (typeof msg.id !== "number") return;
      if (msg.type === "cf:view:unwatchResource") {
        resources.current.get(msg.id)?.();
        resources.current.delete(msg.id);
      } else {
        const call = calls.current.get(msg.id);
        if (call && call.readOnly === (msg.type === "cf:view:cancelRead")) {
          call.controller.abort();
          calls.current.delete(msg.id);
        }
      }
      return;
    }
    if (fetches.receive(msg, port, { instance, binding: id ?? "" }, !id ? "This page cannot make requests" : hidden && !background && "Requests are paused while this tab is hidden")) return;
    if (msg.type === "cf:view:reviewPreference") {
      const entry = usePluginSurfacesStore.getState().watches[watchKey];
      if (id && !capture && !hidden && entry?.phase === "live" && !entry.error && entry.instance === instance &&
        entry.view?.page?.preferencesId === id && entry.version === version && msg.version === version && port.present()) {
        review.change(msg);
      }
      return;
    }
    const windowPrompt = msg.type === "cf:view:dialog";
    const dictate = msg.type === "cf:view:dictate";
    const backend = msg.type === "cf:view:request";
    const service = msg.type === "cf:view:credentialFetch";
    const credential = service || msg.type === "cf:view:credential" || msg.type === "cf:view:credentialStatus";
    if (windowPrompt || dictate || credential || backend || msg.type === "cf:view:read" || msg.type === "cf:view:invoke" || msg.type === "cf:view:watchResource") {
      const { id: seq, command, args } = msg;
      if (typeof seq !== "number" || !Number.isSafeInteger(seq) || calls.current.has(seq)) return;
      const watch = msg.type === "cf:view:watchResource";
      const hostRead = watch || msg.type === "cf:view:read";
      if (resources.current.has(seq)) return;
      const respond = (result: object) => {
        if (handle.current === port) port.post({ type: watch ? "cf:view:resource" : "cf:view:response", id: seq, result }, "*");
      };
      const input = credential ? credentialArgs(msg.type, args) : null;
      const readOnly = service || watch || msg.type === "cf:view:read" || msg.type === "cf:view:credentialStatus";
      if (hidden && !background && readOnly && !watch) {
        park(port, seq);
        return;
      }
      const allowed = backend ? page.details?.requests : readOnly ? page.bundle?.reads : page.bundle?.commands;
      const entry = usePluginSurfacesStore.getState().watches[watchKey];
      const permitted = typeof command === "string" && (windowPrompt ? !dictation.request && !dialog
        : dictate ? canDictate && !dialog && !windowDialog.request : credential
        ? input && (readOnly || !hidden) && !capture && /^[A-Za-z0-9._-]{1,128}$/.test(command)
        : allowed?.includes(command));
      if (!id || !permitted ||
        (hidden && !readOnly) || (!readOnly && (capture || !(credential || dictate ? port.present() : gesture()))) || (watch ? resources.current.size >= 16 : calls.current.size >= 8) ||
        entry?.phase !== "live" || entry.error || entry.instance !== instance ||
        entry.view?.page?.preferencesId !== id || entry.version !== version || msg.version !== version ||
        !args || typeof args !== "object" || Array.isArray(args)) {
        respond({ ok: false, error: "Command unavailable for this page or gesture", ...(hostRead && { code: "failed" }) });
        return;
      }
      const argsJson = JSON.stringify(args);
      const request = { instance, binding: id, version, argsJson };
      // Captures settle on a single snapshot. Live subscriptions reconnect
      // only as long as this exact document is mounted.
      if (watch && !capture) {
        const board = command === "pr.dashboard" && page.bundle?.reads?.includes("pr.detail") ? dashboard : null;
        const warm = command === "pr.detail" && page.bundle?.commands?.includes("pr.diff.show")
          ? pluginDiffWarm(page.model, args) : null;
        const stop = feeds.subscribe(() => runStream<ResourceResultView>({
          open: signal => watchFrontendResource({ ...request, resource: command }, signal),
          onEvent: result => {
            board?.update(seq, result);
            if (!feeds.hidden) warm?.update(result);
            respond(result);
          },
          onError: err => { board?.update(seq); warm?.release(); respond({ ok: false, ...pageFailure(err) }); },
        }), warm?.release);
        resources.current.set(seq, () => { board?.update(seq); warm?.release(); stop(); });
        return;
      }
      const controller = new AbortController();
      const cancel = () => { controller.abort(); };
      const asks = msg.type === "cf:view:invoke" ? navigationAsks(command) : undefined;
      if (watch) resources.current.set(seq, cancel);
      else calls.current.set(seq, { controller, readOnly, asks });
      const promise = windowPrompt ? windowDialog.open(command, args, controller.signal)
        : dictate ? dictation.start(controller.signal) : input?.url
        ? credentialFetch({ instance, binding: id }, command, input.url, controller.signal)
        : credential
        ? pageCredential(port.id, instance, id, command, !readOnly, controller.signal, input?.origin)
        : backend
        ? requestPageBackend({ instance, binding: id, version, name: command, inputJson: argsJson }, controller.signal)
        : runFrontendCall({ ...request, command, readOnly, ...(!readOnly && msg.yes === true && { yes: true }) }, controller.signal, prompt, asks?.signal);
      void promise
        .then(result => {
          if (controller.signal.aborted) return;
          if (windowPrompt && result.ok && handle.current === port) {
            const token = frameNonce();
            selection.current = { port, token, until: performance.now() + 1500, version, fromMenu: false };
            port.post({ type: "cf:view:response", id: seq, result, selection: token }, "*");
          } else respond(result);
          if (!("exitCode" in result) || !result.ok || result.exitCode || result.asked) return;
          if (msg.type === "cf:view:read" && command === "pr.reviewers") review.searched(args, result.data);
          if (msg.type !== "cf:view:invoke") return;
          if (command === "pr.review.request") review.requested(args);
          if (inHostTab && command === "pr.revert" && page.bundle?.commands?.includes("pr.show")) {
            void followRevert(request, page.model, args, result.data, controller.signal);
          }
        }, (err: unknown) => {
          if (!controller.signal.aborted) respond({ ok: false, reason: "failed", ...(hostRead ? pageFailure(err) : { error: errorMessage(err) }) });
        })
        .finally(() => {
          if (resources.current.get(seq) === cancel) resources.current.delete(seq);
          if (calls.current.get(seq)?.controller === controller) calls.current.delete(seq);
        });
      return;
    }
    if (msg.type === "cf:view:shared") {
      if (typeof msg.seq !== "number" || typeof msg.patch !== "object" || !msg.patch || Array.isArray(msg.patch)) return;
      if (!capture && !hidden && !changeShared(instance, id, msg.patch as SharedValues)) {
        notify({ level: "warning", id: "page-size-" + identity, title: "Plugin state exceeds the 8 KiB limit" });
      }
      // Also when nothing changed: the page then hears what is kept.
      memory.sharedSeq = msg.seq;
      setSharedSeq(msg.seq);
      return;
    }
    // Only a visible interactive document can edit preferences, send
    // shortcuts or dispatch actions, even on a forged gesture.
    if (capture || hidden) {
      if (msg.type === "cf:view:act" && Number.isSafeInteger(msg.id)) port.post({ type: "cf:view:result", id: msg.id, ok: false }, "*");
      return;
    }
    const chord = frameChordOf(data);
    if (chord && port.present()) {
      forwardFrameChord(chord, paneId, lastChord, (key) => {
        port.focusShell();
        replayKey(port.element, key);
      });
      return;
    }
    if (msg.type !== "cf:view:act" || !Number.isSafeInteger(msg.id)) return;
    const reply = (ok: boolean) => {
      if (handle.current === port) port.post({ type: "cf:view:result", id: msg.id, ok }, "*");
    };
    // Read the watch now. A new view may have arrived before React rendered
    // it. No event name, data, context or form values come from the document.
    const { watches, pending } = usePluginSurfacesStore.getState();
    const entry = watches[watchKey];
    if (
      !gesture() || entry?.phase !== "live" || entry.error || entry.instance !== instance ||
      entry.version !== version || msg.version !== version || typeof msg.key !== "string" ||
      pending[watchKey]?.[msg.key] || !entry.view?.page?.actions?.includes(msg.key)
    ) {
      reply(false);
      return;
    }
    void actOnElement(watchKey, msg.key).then(reply);
  }

  return (
    <div className="relative min-h-0 flex-1">
      <NativePage
        key={String(fresh)}
        group={group}
        fresh={fresh}
        srcDoc={srcDoc}
        assets={page.bundle?.assets}
        packageSession={!capture && id && !page.packaged ? session : undefined}
        scheme={theme.scheme}
        background={theme.slots["--cf-surface"] ?? "Canvas"}
        name={provider ?? page.title}
        testId="plugin-document"
        attach={attach}
        blocked={!ready || !loaded || covered}
        backgrounded={hidden}
        onMessage={receive}
        onEnter={() => { focusOwnPane(paneId); }}
        onLoad={() => {}}
        onFailed={fail}
        onMissing={url => {
          const missing = handle.current && memoryOf(handle.current.document).missing;
          if (missing && missing.length < 20) missing.push(url);
        }}
      />
      {!hidden && windowDialog.request && <Suspense fallback={null}><WindowPrompt {...windowDialog.request} scheme={theme.scheme} /></Suspense>}
      {!hidden && dictation.request && <Suspense fallback={null}><ComposeDialog {...dictation.request} /></Suspense>}
      {!hidden && dialog && <Suspense fallback={null}><ThreadDialog {...dialog} /></Suspense>}
      {covered ? <div className="absolute inset-0 bg-cf-surface" role="status" aria-label="Loading view" />
        : (!ready || !loaded) && <div className="absolute inset-0 bg-cf-surface p-4" role="status" aria-label="Loading view"><Skeleton className="h-20" /></div>}
    </div>
  );
}

/** A UI 2 backend can expose the current operations even if its document
 * is offline. Check the live revision again before sending a click. */
function PageDetails({ page, version }: { page: PluginPage; version: number }) {
  const { watchKey, instance, inert } = useViewCtx();
  const pending = usePluginSurfacesStore(s => s.pending[watchKey]);
  function invoke(key: string) {
    const live = usePluginSurfacesStore.getState().watches[watchKey];
    if (inert || live?.instance !== instance || live.version !== version || live.phase !== "live" ||
      live.error || !live.view?.page?.actions?.includes(key)) return;
    void actOnElement(watchKey, key);
  }
  return (
    <div className="min-h-0 flex-1 overflow-auto p-4">
      <h3 className="text-subheading">{page.title}</h3>
      {page.details?.summary && <p className="mt-1 wrap-anywhere whitespace-pre-wrap text-body-sm text-cf-text-muted">{page.details.summary}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        {page.actions?.map(key => (
          <Button key={key} size="sm" variant="outline" disabled={inert || !!pending?.[key]} onClick={() => { invoke(key); }}>
            {page.details?.labels[key] ?? key}
          </Button>
        ))}
      </div>
    </div>
  );
}

/** What a role's page is told of the part its tab shows (Snapshot.location). */
export type PageLocation = ViewLocation | DiffLocation | PullRequestDiffLocation | null;

export interface PageBodyProps {
  tabId: string;
  identity: string;
  page: PluginPage;
  version: number;
  location?: PageLocation | undefined;
  setLocation?: LocationWrite | undefined;
  /** The page's document can be given another target, so the next tab of the surface can have it. */
  reusable?: boolean | undefined;
}

/** The switch and fallback live in the shell, so even a stuck document can
 * be dismissed. A screenshot must never pass off a fallback as the page. */
export function PluginPageBody({ page, version, identity, tabId, location, setLocation, reusable, above, children, provider }: PageBodyProps & { above?: ReactNode; children: ReactNode; provider?: string }) {
  const available = usePagePortAvailable();
  const hidden = useShellPane()?.background;
  const capture = useContext(PageCaptureContext);
  const [mode, setMode] = useState<"custom" | "standard">(() => tabState(identity)?.standard ? "standard" : "custom");
  const [failure, setFailure] = useState<{ reason: string; stalled: boolean } | null>(null);
  const switchTo = useCallback((mode: "standard" | "custom") => {
    rememberTab(tabId, identity, { standard: mode === "standard" });
    setMode(mode);
    if (mode === "custom") setFailure(null);
  }, [tabId, identity]);
  const fail = useCallback((reason: string, stalled = false) => { setFailure({ reason, stalled }); }, []);
  // Whoever develops the plugin sees them on the page, everyone else next to its details.
  const [errors, setErrors] = useState<readonly PageError[]>([]);
  const { watchKey, instance } = useViewCtx();
  // A frontend-only version identifies the package. For an executable
  // the version belongs to the model. NativePage reloads on new assets.
  const frontendOnly = page.bundle && !page.packaged;
  const documentKey = frontendOnly ? version : page.html;
  // What went wrong belongs to this target in this document, and goes with either.
  const [of, setOf] = useState({ instance, documentKey, assets: page.bundle?.assets });
  if (of.instance !== instance || of.documentKey !== documentKey || of.assets !== page.bundle?.assets) {
    setOf({ instance, documentKey, assets: page.bundle?.assets });
    setFailure(null);
    setErrors([]);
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
  const fallback = !provider && page.details ? <PageDetails page={page} version={version} /> : children;

  const custom = mode === "custom" && !failure;
  const fullPage = !!(provider || frontendOnly || page.details);
  const other = provider ? "Original" : "Details";
  useLayoutEffect(() => {
    if (capture || hidden || !available || !fullPage) return;
    return bindTabMenu(tabId, "fallback", {
      title: custom ? (provider ? "Switch to Original" : "Plugin details") : "Show " + (provider ?? page.title),
      run: () => { switchTo(custom ? "standard" : "custom"); },
    });
  }, [capture, hidden, available, fullPage, tabId, custom, provider, page.title, switchTo]);
  if (hidden && (!available || !custom)) return null;
  if (!available) return fallback;
  return (
    <>
      {(!fullPage || failed || (!custom && !provider) || (errors.length > 0 && (dev || !custom))) && <div className="shrink-0 border-b border-cf-divider bg-cf-surface px-4 py-1.5">
        <div className="flex items-center gap-1">
          <Button size="xs" variant={custom ? "secondary" : "ghost"} aria-pressed={custom} className="min-w-0" onClick={() => { switchTo("custom"); }}>
            <span className="truncate">{failed ? "Retry " : ""}{provider ?? page.title}</span>
          </Button>
          <Button size="xs" variant={!custom ? "secondary" : "ghost"} aria-pressed={!custom} onClick={() => { switchTo("standard"); }}>{fullPage ? other : "Standard"}</Button>
          {failed && <span role="status" className="text-caption text-cf-text-muted">{failure.stalled ? "Custom view stopped responding" : "Custom view failed"}</span>}
          {!failed && <PageErrors errors={errors} threadId={null} page={page.title} className="ml-auto" />}
        </div>
        {reason && <p className="mt-1 line-clamp-4 wrap-anywhere text-caption text-cf-text-muted select-text" data-testid="page-failure">{reason}</p>}
      </div>}
      {custom && above}
      {/* A new document must complete its own handshake, even if its HTML reverts during load. */}
      {custom ? <DocumentBody key={documentKey} page={page} version={version} identity={identity} tabId={tabId} provider={provider} location={location} setLocation={setLocation} reusable={reusable} onFail={fail} onErrors={setErrors} /> : fallback}
    </>
  );
}

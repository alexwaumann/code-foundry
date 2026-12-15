import { lazy, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
import { useShellPane } from "@/shell/paneContext";
import { actOnElement, usePluginSurfacesStore } from "@/stores/pluginSurfaces";
import { usePluginsStore } from "@/stores/plugins";
import { useViewCtx } from "./context";
import { PageCaptureContext } from "./pageCapture";
import { loadPreferences, rememberTab, savePreferences, tabState } from "./pageState";
import { documentSource } from "./documentSource";
import { changeShared, useSharedPreferences, type SharedValues } from "./sharedPreferences";
import type { ViewLocation } from "@/pagelib/view";

const WindowPrompt = lazy(() => import("./WindowPrompt"));
const ComposeDialog = lazy(() => import("./ComposeDialog"));
const ThreadDialog = lazy(() => import("./ThreadDialog"));

const probeInterval = 3000;

/** What a document says of itself, whatever it shows. All else is of the target it names. */
const ofDocument = new Set(["cf:view:pong", "cf:view:tabMenu", "cf:view:shared", "cf:chord"]);
/** Answers to what a page asks, by the message. The rest of its messages get none. */
const answers: Readonly<Record<string, "response" | "resource" | "result">> = {
  "cf:view:act": "result", "cf:view:watchResource": "resource", "cf:view:read": "response", "cf:view:invoke": "response", "cf:view:request": "response", "cf:view:dialog": "response",
  "cf:view:dictate": "response", "cf:view:fetch": "response", "cf:view:credential": "response", "cf:view:credentialStatus": "response", "cf:view:credentialFetch": "response",
};

type DocumentProps = PageBodyProps & {
  provider: string | undefined;
  /** The document is gone. `reason` is why, "" when nothing says. */
  fail: (reason: string, stalled?: boolean) => void;
  /** Every uncaught failure the document in view survived. */
  onErrors: (change: (list: readonly PageError[]) => readonly PageError[]) => void;
};

function DocumentBody({ page, version, identity, tabId, provider, location, fail, onErrors }: DocumentProps) {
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
  const id = page.preferencesId;
  useLayoutEffect(() => () => { selection.current = null; }, [ready, hidden, capture, version]);
  useLayoutEffect(() => {
    if (!menu?.items.length || hidden || capture || !ready || menu.port !== ready) return;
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
  }, [tabId, menu, hidden, capture, ready, caller, provider, instance, version]);
  const shared = useSharedPreferences(instance);
  // The last write to them that this document sent. It skips what it hears before its own.
  const [sharedSeq, setSharedSeq] = useState(0);
  const saved = useRef<unknown>(tabState(identity)?.state ?? null);
  // Every target the document was given, with where its values are kept.
  const targets = useRef(new Map<string, { identity: string; id: string | undefined }>());
  const [loadedFor, setLoadedFor] = useState("");
  const loaded = !id || loadedFor === instance;
  // Read once for the target, in parallel with WebKit startup. A model
  // refresh must never replace the page's latest edits with an old read.
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    const signal = controller.signal;
    void loadPreferences(instance, id, signal).then((state) => {
      if (signal.aborted) return;
      saved.current = state;
      setLoadedFor(instance);
    }, (err: unknown) => {
      if (signal.aborted) return;
      // Do not let a page initialized with defaults overwrite a failed read.
      notify({ level: "error", id: "page-read-" + id, title: "Could not load plugin preferences", description: errorMessage(err) });
      fail("The page's saved preferences could not be read: " + errorMessage(err));
    });
    return () => { controller.abort(); };
  }, [instance, id, fail]);
  const calls = useRef(new Map<number, { controller: AbortController; readOnly: boolean; asks?: AbortController | undefined }>());
  const [dashboard] = useState(() => new DashboardPrefetch());
  const [feeds] = useState(() => new PageStreams());
  const [fetches] = useState(() => new PageFetches());
  const cacheable = loaded && !capture && id && page.bundle && !page.packaged;
  const background = useCacheablePage(tabId, cacheable ? ready?.evict : undefined, page.bundle?.backgroundOwner);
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
      handle.current?.post({ type: "cf:view:response", id: seq, result: { ok: false, reason: "cancelled", error: call.readOnly ? "Read cancelled" : "Action cancelled" } }, "*");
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
  // A document with another target has ended its calls itself, and gets no answers to them.
  useLayoutEffect(() => endCalls, [endCalls, instance]);
  const missing = useRef<string[]>([]);
  const attach = useCallback((h: PageHandle | null) => {
    endCalls();
    missing.current = [];
    feeds.dispose();
    capture?.publish(null);
    handle.current = h;
    targets.current.clear();
    // A reconnect can deliver a new package with the same version number.
    if (h) {
      setReady(null);
      setWaiting(false);
      setSharedSeq(0);
      onErrors(() => []);
    }
  }, [capture, endCalls, feeds, onErrors]);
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

  useEffect(() => {
    if (!loaded || !ready || ready !== handle.current) return;
    targets.current.set(instance, { identity, id });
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
      location,
      theme: theme.slots,
      scheme: theme.scheme,
      state: saved.current,
      draft: tab?.draft ?? null,
      scroll: tab?.scroll,
    }, "*");
  }, [page, version, theme, ready, loaded, identity, id, instance, capture, inHostTab, location, canDictate, mergeMethod, recentReviewers]);

  /** Keeps what a page says of one target, which may be one that it has left since. */
  function keep(msg: Record<string, unknown>, of: string, { identity, id }: { identity: string; id: string | undefined }) {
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
  const source = () => ({ entry: assetEntry, before: srcDoc.slice(0, -page.html.length).split("\n").length - 1, missing: missing.current });
  function receive({ origin, data }: PageMessage) {
    const port = handle.current;
    if (!port || origin !== "null" || typeof data !== "object" || data === null) return;
    const msg = data as Record<string, unknown>;
    if (msg.type === "cf:view:failed") {
      fail(documentFailureOf(msg, source()));
      return;
    }
    if (msg.type === "cf:view:error") {
      // One of a target that the document has left says nothing of the one on screen.
      if (typeof msg.instance === "string" && msg.instance !== instance) return;
      const error = documentErrorOf(msg, source());
      if (error) onErrors(list => addPageError(list, error));
      return;
    }
    if (msg.type === "cf:view:loading") {
      setWaiting(true);
      return;
    }
    if (msg.type === "cf:view:ready") {
      setReady(port);
      return;
    }
    if (!loaded || ready !== port) return;
    if (msg.type === "cf:view:tabMenu") {
      if (!id || capture || typeof msg.revision !== "number" || !Number.isSafeInteger(msg.revision)) return;
      const items = parseMenu(msg.items);
      if (items) setMenu({ port, revision: msg.revision, items });
      return;
    }
    const target = typeof msg.instance === "string" ? targets.current.get(msg.instance) : undefined;
    if (msg.type === "cf:view:scroll" || msg.type === "cf:view:remember" || msg.type === "cf:view:draft") {
      // Only a visible interactive document keeps anything.
      if (target && !capture && !hidden) keep(msg, msg.instance as string, target);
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
      const allowed = backend ? page.details?.requests : readOnly ? page.bundle?.reads : page.bundle?.commands;
      const entry = usePluginSurfacesStore.getState().watches[watchKey];
      const permitted = typeof command === "string" && (windowPrompt ? !dictation.request && !dialog
        : dictate ? canDictate && !dialog && !windowDialog.request : credential
        ? input && (service || !hidden) && !capture && /^[A-Za-z0-9._-]{1,128}$/.test(command)
        : allowed?.includes(command));
      if (!id || !permitted ||
        (hidden && !watch && !(readOnly && background)) || (!readOnly && (capture || !(credential || dictate ? port.present() : gesture()))) || (watch ? resources.current.size >= 16 : calls.current.size >= 8) ||
        entry?.phase !== "live" || entry.error || entry.instance !== instance ||
        entry.view?.page?.preferencesId !== id || entry.version !== version || msg.version !== version ||
        !args || typeof args !== "object" || Array.isArray(args)) {
        respond({ ok: false, error: "Command unavailable for this page or gesture", ...(hostRead && { code: hidden ? "unavailable" : "failed" }) });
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
        srcDoc={srcDoc}
        assets={page.bundle?.assets}
        packageSession={!capture && id && !page.packaged ? page.bundle?.packageSession : undefined}
        scheme={theme.scheme}
        background={theme.slots["--cf-surface"] ?? "Canvas"}
        name={provider ?? page.title}
        testId="plugin-document"
        attach={attach}
        blocked={!ready || !loaded}
        backgrounded={hidden}
        onMessage={receive}
        onEnter={() => { focusOwnPane(paneId); }}
        onLoad={() => {}}
        onFailed={fail}
        onMissing={url => { if (missing.current.length < 20) missing.current.push(url); }}
      />
      {!hidden && windowDialog.request && <Suspense fallback={null}><WindowPrompt {...windowDialog.request} scheme={theme.scheme} /></Suspense>}
      {!hidden && dictation.request && <Suspense fallback={null}><ComposeDialog {...dictation.request} /></Suspense>}
      {!hidden && dialog && <Suspense fallback={null}><ThreadDialog {...dialog} /></Suspense>}
      {(!ready || !loaded) && <div className="absolute inset-0 bg-cf-surface p-4" role="status" aria-label="Loading view"><Skeleton className="h-20" /></div>}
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

export interface PageBodyProps {
  tabId: string;
  identity: string;
  page: PluginPage;
  version: number;
  location?: ViewLocation | null | undefined;
}

/** The switch and fallback live in the shell, so even a stuck document can
 * be dismissed. A screenshot must never pass off a fallback as the page. */
export function PluginPageBody({ page, version, identity, tabId, location, children, provider }: PageBodyProps & { children: ReactNode; provider?: string }) {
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
      {/* A new document must complete its own handshake, even if its HTML reverts during load. */}
      {custom ? <DocumentBody key={documentKey} page={page} version={version} identity={identity} tabId={tabId} provider={provider} location={location} fail={fail} onErrors={setErrors} /> : fallback}
    </>
  );
}

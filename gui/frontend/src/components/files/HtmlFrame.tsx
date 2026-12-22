import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import { LoaderCircle, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { usePageFind, type PageFindPort } from "@/components/plugin/usePageFind";
import { useThreadPrompt } from "@/components/plugin/useThreadPrompt";
import { createBridgeHost, type BridgeHost, type PageBridge } from "@/stores/bridgeHost";
import { watchFrameAttention } from "@/lib/frameAttention";
import { frameNonce, nonceMatches, NOT_TRUSTED, withNonce } from "@/lib/bridge";
import { addPageError, type PageError } from "@/lib/pageErrors";
import { frameShapeOf, pageRefusalOf, scriptErrorOf, type PageCheckTap } from "@/lib/pageCheck";
import { activeThemeSlots, onThemePublished, subscribeThemeSlots, themeFrameMessage, useActiveTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { fileWatcher } from "@/stores/fileStamps";
import { openUrl } from "@/stores/gh";
import { focusOwnPane, replayKey, forwardFrameChord, CHORD_GAP_MS } from "./frameInput";
import { useShellPane } from "@/shell/paneContext";
import { frameChordAllowed, frameChordOf } from "@/keys/frameKeys";
import { NativePage, type PageHandle, type PageMessage } from "./NativePage";
import { framedResources } from "./framedResources";
import { frameReport, grantFiles } from "./frameFiles";
import { hearAWhile, isWrite } from "./lastWrites";
import { framePath, keepPageScroll, pageScrollNote, pageScrollOf } from "./pageScroll";
import { isThemeAck, pageFrameNote, pageKey, pageOpenUrl, pageUnsupported, resizeHeight, themedUrl } from "./previewGrant";

const ThreadDialog = lazy(() => import("@/components/plugin/ThreadDialog"));

/**
 * The sandbox of an untrusted page (a File tab on an arbitrary HTML file):
 * scripts, forms, and the dialogs, downloads and popups the frame's script answers for
 * (a link to another site opens in the browser), and an opaque origin, so it cannot reach another page's frame (a thread's,
 * whose bridge it would otherwise drive through `parent.frames`) nor keep any storage
 * (docs/notes/bridge-fix-frames.md). Never `allow-top-navigation`, so a link cannot
 * replace the app.
 */
export const HTML_PREVIEW_SANDBOX = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";

/**
 * The sandbox of a trusted page: HTML_PREVIEW_SANDBOX and `allow-same-origin`, so
 * it has localStorage and IndexedDB (docs/notes/bridge-2-gui.md), for the app's session
 * only: WebKit never writes a cross-site frame's storage to disk, so cf.storage is the
 * daemon's (docs/notes/bridge-fix-storage.md). That origin is its grant's own on the
 * daemon's pages listener (`http://<grant>.localhost:<pages port>`,
 * docs/notes/page-preview-serving.md), never the app's and never the API's, whose CORS
 * refuses it: the page still cannot reach Code Foundry's window or the daemon's
 * authenticated routes, and reaches Code Foundry only through the bridge. Pages of one tree
 * share that origin, so two of them on screen can reach each other's window (accepted: both
 * are trusted).
 */
export const THREAD_PAGE_SANDBOX = `${HTML_PREVIEW_SANDBOX} allow-same-origin`;

/**
 * How long a frame waits, after a new theme reached the daemon, for the page to answer
 * `cf:theme` with `{ type: "cf:theme:ack" }` before it reloads (docs/notes/inline-html-2-fixes.md).
 */
export const THEME_ACK_MS = 300;

/**
 * How long a frame stays hidden waiting for its `load` before it shows anyway: `load` waits
 * for every image and script, and a page held up by a slow one should still show what it has
 * (a thread's page is painted in the theme from its first byte, so it is not white then).
 */
export const FRAME_REVEAL_MS = 1000;

/** A frame given no bridge: a linked file beside the page that was trusted, say. */
const UNTRUSTED: PageBridge = { kind: "refused", error: NOT_TRUSTED };

/** How long a frame waits after one of its document's files was written before it reloads the document, so a build writing several reloads it once. */
export const FILES_RELOAD_MS = 150;

/** The least time between two links a frame sends to the browser. */
export const OPEN_GAP_MS = 500;

/** The least time between two chords a frame's page has the app run (docs/notes/page-frame-keys.md). */
export { CHORD_GAP_MS };

/**
 * How long after a `load` a frame waits for its document's answer to `cf:ping` before it
 * takes the document for another site's.
 */
export const LEFT_WAIT_MS = 400;

/**
 * An HTML page in a sandboxed frame at a granted URL (usePreviewGrant). The File tab's
 * preview and a thread's inline page are this one frame (docs/notes/
 * html-preview-interactive.md, inline-html.md). A page that links `/cf/v1/theme.css` paints in
 * the user's theme; the frame is also posted `{ type: "cf:theme", id, scheme, vars }` on
 * load and on every theme change (docs/notes/theme-css-route.md), to "*" as before the
 * bridge (a page holds nothing secret in it).
 *
 * Theme changes (inline-html-2-fixes.md):
 * - The iframe element's own `color-scheme` is the app's scheme, which WebKit hands the page
 *   as its `prefers-color-scheme` (live, without a reload), so a page with a
 *   `prefers-color-scheme` block follows the app, not macOS. Only the element's own value
 *   counts: the one it inherits from `<html>` does not.
 * - A page that applies `cf:theme` itself answers `{ type: "cf:theme:ack" }` and keeps its
 *   state. Once the daemon has a theme other than the one the frame loaded in
 *   (onThemePublished) and the page did not ack it, the frame is posted the theme again
 *   and reloads THEME_ACK_MS later unless an ack came meanwhile: a page that only links the
 *   stylesheet (fetched once, no-store) repaints, its state going with the reload.
 * - An untrusted page (an opaque frame, served as written) is reloaded only when its
 *   document said it uses the theme (`/cf/v1/theme.css` or the bridge; the `theme` of its
 *   `cf:here`, frame.js): any other HTML file has nothing of the theme to repaint, and a reload
 *   would lose what the user did in it (docs/notes/page-frame-states.md). A trusted page is
 *   painted in the theme by the daemon, so it reloads as above.
 *
 * `onResize` hears this frame's own `{ type: "cf:resize", height }` messages (a page asking
 * for its height). A page zooms with the app (lib/zoom.ts).
 *
 * No white flash (docs/notes/inline-page-frame.md): the iframe is transparent over a
 * `bg-cf-surface` box (className and style size the box) and hidden until its `load`, or
 * FRAME_REVEAL_MS, a spinner on the surface meanwhile; then it fades in over 120 ms (at once
 * with reduced motion). Every load starts hidden again (a theme reload, a new owning thread;
 * the host's `key` for an edit). A trusted page is asked for with THEMED_PARAM, so the daemon
 * paints it in the theme from its first byte; an opaque frame's page (any other HTML file) is
 * served as written and, once shown, has a white canvas, as in a browser.
 *
 * The page's other files (`scope`, the directory its grant serves): the frame watches the
 * files under it its document said it loaded (stylesheets, scripts, data; frameFiles.ts),
 * and asks the document to reload itself (`{ type: "cf:reload" }`) FILES_RELOAD_MS after one
 * is written, so it stays on the file it is at. The page's own file is its host's to watch.
 *
 * The bridge (stores/bridgeHost.ts): a page loading `/cf/v1/bridge.js` runs verbs and
 * follows the app's state as `bridge` says (docs/notes/page-ownership-gui.md): a trusted
 * page as the thread it acts for, or without one; an untrusted page is in an opaque origin
 * (HTML_PREVIEW_SANDBOX) and has every call refused. A change of `bridge` loads the frame
 * again (its sandbox changes with it), so the page starts over under it. The frame's src carries a nonce of its own in its query (lib/bridge.ts
 * withNonce; the fragment is the page's), which the script sends back on every message. Only this
 * frame's own window, at the origin its URL names ("null" in the sandbox), with that
 * nonce is heard; `cf:resize` and `cf:theme:ack` may come without one (a page without the
 * script), never with another. A frame navigated to another URL, another page's grant
 * included, loses the nonce and with it the bridge; the page's own way to another file
 * under its grant keeps it (bridge.js carries the nonce on). Replies go to that window and
 * origin.
 * `onKey` hears this frame's own `{ type: "cf:key", key: "Escape" }`, with its nonce only:
 * Escape the page left alone (the lightbox closes on it; docs/notes/page-library-fixes-b.md).
 *
 * The app's chords in the page (docs/notes/page-frame-keys.md): keys in the frame never reach
 * the app's document. The user entering the frame (a click, Tab: the host's own focus change,
 * lib/frameAttention.ts) focuses the pane it is in. The frame's script posts a chord with cmd
 * or ctrl, and an Escape the page left alone, as `{ type: "cf:chord", ... }` (no nonce: the page
 * can post it as well, so it is taken as forged). It is heard from this frame's own window only
 * while the user is in the frame, outside a page check, at most one per CHORD_GAP_MS, and only
 * when keys/frameKeys.ts frameChordAllowed lets its command run here (a frame in no pane: Escape
 * only); then it is replayed as a key-down on the iframe element, which the app's key handling
 * takes as a key pressed there. Escape (this message, or the bridge's `cf:key`) goes to `onKey`
 * when the host gave one (the lightbox: it closes, full screen stays), else is replayed too
 * (full screen ends).
 *
 * ⌘F and its like (docs/notes/page-find.md) are the app's in every page: the document that answered
 * the last ping searches itself (internal/preview/find.js, which the daemon writes in front of
 * frame.js), and the bar is over the frame. In a tab (`tabId`) the keys are the page's wherever the
 * keyboard is in the tab, else only while it is in this box: the thread behind an expanded page keeps
 * its own. The page is told the keys and the query, and is heard for the count alone. A key it posts
 * counts as any chord does, only while the user is in the page.
 *
 * `onPageErrors` hears the errors the bridge answered the frame's document with
 * (lib/pageErrors.ts; deduped, the latest few), and [] again for each new document and on unmount.
 *
 * `onOutdated` hears whether the document is one written for an earlier bridge that has asked the
 * app for anything (lib/outdatedPage.ts), and false again on unmount. `updateDismissed`, the user's
 * answer to that, never loads the frame again.
 *
 * What a frame cannot do (docs/notes/page-frame-links.md): the daemon writes a script into
 * every document the frame loads (internal/preview/frame.js), bridge or not. A link to
 * another site, and `window.open`, arrive as `{ type: "cf:open", url }` and open in the
 * browser (view.open.url) while the user is in the frame, at most one per OPEN_GAP_MS; an
 * `alert`, `confirm`, `prompt`, download or storage use (in an opaque frame, whose
 * storage frame.js keeps in memory) arrives as `cf:unsupported` and joins the page's errors.
 * Neither needs the nonce: a page that left for another document of its own keeps them.
 *
 * A page check (`check`; docs/notes/page-self-check.md) hears everything else too: the
 * frame's load, the document's answers with its height and the TSX loader's state, its script
 * errors (`cf:script-error`, which only a check reads), every bridge refusal (the app's, and
 * the bridge's own in the page: `cf:refused`) and the bridge's
 * calls (stores/bridgeHost.ts `check`), and it may ping the document itself.
 *
 * A frame that went to another site anyway (docs/notes/leftovers-pages.md): after each
 * `load` the frame posts `{ type: "cf:ping", seq }`, which the script in every document the
 * daemon serves answers `{ type: "cf:here", seq }`; a document says `cf:going` before it
 * goes on to one at its own origin. A load whose document answers nothing in LEFT_WAIT_MS,
 * with no `cf:going` before it, after a document of the page's answered, is another site's
 * (or anything else the frame cannot show as the page): the frame is covered by "This page
 * went to another site" and Reload, which loads the page again. The answer, not a message
 * the document sends as it starts, because the frame's `load` may come before that.
 *
 * Where the reader left the page (`scrollKey`, pageScroll.ts; docs/notes/pages-tab-polish.md):
 * a page behind another tab or space, or a card scrolled far away, is unloaded and loads afresh
 * when shown again. The page's own document reports its scroll (`cf:scroll`, frame.js), kept
 * under `scrollKey` while it is the page's file (not another file the page went on to), and the
 * first ping of each load of the frame hands it back; frame.js puts it back unless the page or
 * the user placed it first.
 */
export function HtmlFrame({
  url,
  name,
  className,
  style,
  onResize,
  testId,
  bridge = UNTRUSTED,
  onStale,
  onPageErrors,
  onOutdated,
  updateDismissed = false,
  onKey,
  check,
  onNativeFailure,
  previewID,
  onFollow,
  scope = null,
  scrollKey = "",
  tabId,
}: {
  url: string;
  /** The directory the page's grant serves (none for a one-file grant): the files its document loaded under it are watched. */
  scope?: string | null;
  name: string;
  /** What the page may do with its bridge (usePageThread); absent: nothing, every call refused. */
  bridge?: PageBridge;
  /** The daemon refused a call because what the page acts under is no longer true (its trust changed): read the grant again. */
  onStale?: () => void;
  className?: string;
  style?: CSSProperties;
  onResize?: (height: number) => void;
  /** The errors the page's bridge answered, for its strip (components/files/PageErrors.tsx). */
  onPageErrors?: (errors: readonly PageError[]) => void;
  /** The page is from before the bridge's present version and has asked the app for anything, so it needs an update. */
  onOutdated?: (outdated: boolean) => void;
  /** The user said that such a page works as it is: it may act. */
  updateDismissed?: boolean | undefined;
  /** Escape pressed in the page and not consumed there (its bridge forwards it). */
  onKey?: (key: "Escape") => void;
  /** A page check's tap (lib/pageCheck.ts): set for the frame's life, never changed. */
  check?: PageCheckTap;
  /** Dedicated tabs and expanded pages report WebKit failure to their host. */
  onNativeFailure?: (() => void) | undefined;
  /** Direct entry verified by the daemon on this specific navigation. */
  previewID?: string | undefined;
  onFollow?: ((url: string) => void) | undefined;
  testId: string;
  /** The place and file the page's scroll is kept under (pageScrollKey); "" keeps none. */
  scrollKey?: string;
  /** The tab that the page fills; absent: it is in no tab of its own. */
  tabId?: string | undefined;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const native = useRef<PageHandle | null>(null);
  // The native view of the document shown last.
  const nativeId = useRef("");
  const attachNative = useCallback((handle: PageHandle | null) => {
    native.current = handle;
    if (handle) nativeId.current = handle.id;
  }, []);
  const receiveNative = useRef<((message: PageMessage) => void) | null>(null);
  const send = useCallback((data: unknown, target: string) => {
    if (native.current) native.current.post(data, target);
    else frameRef.current?.contentWindow?.postMessage(data, target);
  }, []);
  const theme = useActiveTheme();
  const scheme = theme.scheme;
  // The frame's load (its key): a reload is a new one.
  const [load, setLoad] = useState(0);
  // The slots the page shows: what it loaded in, or the last it acked.
  const shown = useRef(activeThemeSlots());
  // The slots of the last post, and the last ones the page acked.
  const posted = useRef<Readonly<Record<string, string>> | null>(null);
  const acked = useRef<Readonly<Record<string, string>> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Whether the document in the frame said it uses the app's theme (its cf:here).
  const themed = useRef(false);
  // Direct documents have their preview origin. Bridge access comes from the page's trust alone.
  const opaque = bridge.kind === "refused" && !previewID;
  const threadless = bridge.kind === "refused" || !bridge.thread;
  const opaqueRef = useRef(opaque);
  useEffect(() => {
    opaqueRef.current = opaque;
  });
  const post = () => {
    posted.current = activeThemeSlots();
    send(themeFrameMessage(), "*");
  };
  const postRef = useRef(post);
  useEffect(() => {
    postRef.current = post;
  });
  useEffect(() => {
    const stopSlots = subscribeThemeSlots(() => {
      postRef.current();
    });
    const stopPublished = onThemePublished(() => {
      const slots = activeThemeSlots();
      if (shown.current === slots) return;
      // A page served as written that does not use the theme: nothing to repaint, nothing to lose.
      if (acked.current === slots || (opaqueRef.current && !themed.current)) {
        shown.current = slots;
        return;
      }
      postRef.current();
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        const now = activeThemeSlots();
        if (acked.current === now) {
          shown.current = now;
          return;
        }
        shown.current = now;
        acked.current = null;
        setLoad((n) => n + 1);
      }, THEME_ACK_MS);
    });
    return () => {
      stopSlots();
      stopPublished();
      clearTimeout(timer.current);
    };
  }, []);
  // The errors of the document now in the frame.
  const errors = useRef<readonly PageError[]>([]);
  const errorsRef = useRef(onPageErrors);
  useEffect(() => {
    errorsRef.current = onPageErrors;
  });
  const report = useCallback((list: readonly PageError[]) => {
    errors.current = list;
    errorsRef.current?.(list);
  }, []);
  useEffect(
    () => () => {
      if (errors.current.length > 0) report([]);
    },
    [report],
  );
  // An untrusted page is in an opaque origin, which messages name "null" and a post cannot target.
  const pageOrigin = useMemo(() => originOf(url), [url]);
  const origin = opaque ? "null" : pageOrigin;
  const target = opaque ? "*" : pageOrigin;
  const [nonce] = useState(frameNonce);
  const src = useMemo(() => withNonce(opaque ? url : themedUrl(url), nonce), [url, nonce, opaque]);
  // Whether a document of the page answered in this load of the frame, the last ping and the
  // last one answered, and whether a document said it went on to its own origin.
  const here = useRef({ seen: false, ping: 0, answered: 0, going: false });
  const leftTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(
    () => () => {
      clearTimeout(leftTimer.current);
    },
    [],
  );
  // The files to watch, one per line ("" for none), and the scope the next report maps under.
  const [files, setFiles] = useState("");
  const scopeRef = useRef(scope);
  useEffect(() => {
    scopeRef.current = scope;
  });
  const host = useRef<BridgeHost | null>(null);
  const present = useRef<() => boolean>(() => false);
  const openedAt = useRef(Number.NEGATIVE_INFINITY);
  const chordAt = useRef(Number.NEGATIVE_INFINITY);
  // The shell pane the frame is in (none: the lightbox, a popup, a page check).
  const shellPane = useShellPane();
  const paneId = shellPane?.paneId ?? null;
  const paneRef = useRef(paneId);
  useEffect(() => {
    paneRef.current = paneId;
  });
  const box = useRef<HTMLDivElement>(null);
  const own = useId();
  const nameRef = useRef(name);
  const staleRef = useRef(onStale);
  const outdatedRef = useRef(onOutdated);
  const dismissedRef = useRef(updateDismissed);
  useEffect(() => {
    nameRef.current = name;
    staleRef.current = onStale;
    outdatedRef.current = onOutdated;
    dismissedRef.current = updateDismissed;
  });
  useEffect(() => () => outdatedRef.current?.(false), []);
  const { prompt, request: threadDialog } = useThreadPrompt();
  // The page's access as one value an effect can follow (PageBridge may be a fresh object each render).
  const access = JSON.stringify(bridge);
  const frameKey = `${String(load)}:${access}`;
  const frameKeyRef = useRef(frameKey);
  useEffect(() => { frameKeyRef.current = frameKey; });
  // The document that answered, and the frame's load it came in. One that went to another site, or is
  // still loading, is not searched.
  const [answered, setAnswered] = useState<{ load: string; port: PageFindPort } | null>(null);
  const searchable = !check && answered?.load === frameKey ? answered.port : null;
  const find = usePageFind({ id: tabId ?? own, fills: !!tabId, port: searchable, box, paneId, on: !shellPane?.background });
  const findRef = useRef({ ...find, port: searchable });
  useEffect(() => { findRef.current = { ...find, port: searchable }; });
  // The bridge's host for this frame: one per access, gone on unmount.
  useEffect(() => {
    const attention = watchFrameAttention(() => frameRef.current, () => {
      findRef.current.entered();
      focusOwnPane(paneRef.current);
    });
    const userPresent = () => native.current?.present() ?? attention.present();
    const h = createBridgeHost({
      page: JSON.parse(access) as PageBridge,
      get pageName() {
        return nameRef.current;
      },
      onStale: () => staleRef.current?.(),
      userPresent,
      onOutdated: (outdated) => outdatedRef.current?.(outdated),
      updateDismissed: () => dismissedRef.current,
      resources: (path, answer, lost, gate) => framedResources(path, answer, lost, gate, prompt),
      post: (msg) => {
        if (target) send(msg, target);
      },
      onError: (e) => {
        report(addPageError(errors.current, e));
        check?.problem({ kind: "bridge", call: e.call, code: e.code, message: e.message, where: "" });
      },
      // Not at the frame's load, which comes after the errors of the document's own script.
      onDocument: () => {
        if (errors.current.length > 0) report([]);
      },
      ...(check ? { check } : {}),
    });
    host.current = h;
    present.current = userPresent;
    return () => {
      h.dispose();
      attention.stop();
      if (host.current === h) host.current = null;
    };
  }, [access, target, report, check, send, prompt]);
  const resizeRef = useRef(onResize);
  const keyRef = useRef(onKey);
  const scrollKeyRef = useRef(scrollKey);
  useEffect(() => {
    resizeRef.current = onResize;
    keyRef.current = onKey;
    scrollKeyRef.current = scrollKey;
  });
  useEffect(() => {
    const replay = (chord: KeyboardEventInit) => {
      native.current?.focusShell();
      replayKey(native.current?.element ?? frameRef.current, chord);
    };
    const receive = (e: PageMessage) => {
      if (!origin || e.origin !== origin) return;
      const chord = frameChordOf(e.data);
      if (chord) {
        const { port, chord: finds } = findRef.current;
        if (!check && present.current() && !(port && finds(chord))) forwardFrameChord(chord, paneRef.current, chordAt, replay, keyRef.current);
        return;
      }
      if (typeof e.data === "object" && e.data && findRef.current.hear(e.data as Record<string, unknown>)) return;
      if (isThemeAck(e.data)) {
        if (nonceMatches(e.data, nonce, true)) acked.current = posted.current;
        return;
      }
      const h = resizeHeight(e.data);
      if (h !== null) {
        if (nonceMatches(e.data, nonce, true)) {
          resizeRef.current?.(h);
          check?.resize(h);
        }
        return;
      }
      const link = pageOpenUrl(e.data);
      if (link !== null) {
        const now = performance.now();
        if (check || !present.current() || now - openedAt.current < OPEN_GAP_MS) return;
        openedAt.current = now;
        void openUrl(link);
        return;
      }
      const cannot = pageUnsupported(e.data, threadless);
      if (cannot !== null) {
        report(addPageError(errors.current, { ...cannot, code: "unavailable", atMs: Date.now() }));
        check?.problem({ kind: "unsupported", call: cannot.call, code: "", message: cannot.message, where: "" });
        return;
      }
      // A check's alone: the page's own errors and the loader's end (internal/preview/frame.js).
      const scriptError = scriptErrorOf(e.data);
      if (scriptError) {
        check?.problem(scriptError);
        return;
      }
      const shape = frameShapeOf(e.data);
      if (shape && check) check.note(shape);
      // A call the page's bridge refused itself (no click, say): the strip leaves those to the page.
      const refusal = pageRefusalOf(e.data);
      if (refusal) {
        if (!nonceMatches(e.data, nonce)) return;
        check?.problem(refusal);
        host.current?.receive(e.data);
        return;
      }
      const at = pageScrollNote(e.data);
      if (at) {
        // The page's own file only: a file it went on to is not where the frame loads it.
        if (scrollKeyRef.current && at.path === framePath(url)) keepPageScroll(scrollKeyRef.current, at);
        return;
      }
      const doc = frameReport(e.data);
      if (doc) {
        themed.current = doc.theme;
        setFiles(scopeRef.current ? grantFiles(url, scopeRef.current, doc.files).join("\n") : "");
      }
      const note = pageFrameNote(e.data);
      if (note) {
        const h = here.current;
        if (note.note === "going") h.going = true;
        else if (note.seq === h.ping) {
          if (h.answered !== note.seq && target) {
            setAnswered({ load: frameKeyRef.current, port: {
              document: {},
              post: (data) => { send(data, target); },
              focusShell: () => { native.current?.focusShell(); },
              focusPage: () => {
                if (native.current) native.current.focusPage();
                else frameRef.current?.focus();
              },
            } });
          }
          here.current = { ...h, seen: true, answered: note.seq, going: false };
        }
        return;
      }
      const key = pageKey(e.data);
      if (key !== null) {
        if (!nonceMatches(e.data, nonce)) return;
        if (keyRef.current) {
          keyRef.current(key);
          return;
        }
        const now = performance.now();
        if (check || !present.current() || now - chordAt.current < CHORD_GAP_MS || !frameChordAllowed("escape", paneRef.current)) return;
        chordAt.current = now;
        replay({ key: "Escape", code: "Escape" });
        return;
      }
      if (nonceMatches(e.data, nonce)) host.current?.receive(e.data);
    };
    receiveNative.current = receive;
    const onMessage = (e: MessageEvent) => {
      const win = frameRef.current?.contentWindow;
      if (win && e.source === win) receive(e);
    };
    window.addEventListener("message", onMessage);
    return () => {
      receiveNative.current = null;
      window.removeEventListener("message", onMessage);
    };
  }, [origin, target, send, nonce, report, threadless, url, check]);
  // A check pings the document itself, for its height once the page is quiet.
  useEffect(() => {
    if (!check) return;
    return check.attach((seq) => {
      if (target) send({ type: "cf:ping", seq }, target);
    });
  }, [check, target, send]);
  // The files the document said it loaded, watched: one written reloads the document in place.
  useEffect(() => {
    if (!files) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const reload = () => {
      clearTimeout(t);
      t = setTimeout(() => {
        if (previewID) setLoad(n => n + 1);
        else if (target) send({ type: "cf:reload" }, target);
      }, FILES_RELOAD_MS);
    };
    const stops = files.split("\n").map((f) => fileWatcher.watch(f, reload));
    return () => {
      clearTimeout(t);
      for (const stop of stops) stop();
    };
  }, [files, target, send, previewID]);
  // The frame's load: visible once its `load` came (or FRAME_REVEAL_MS passed). A new grant's
  // URL for the same frame (a daemon restart) keeps it visible: that page is up.
  // What the document stores as it goes comes once it is out of the window (lastWrites.ts). Here
  // the host and the view are still the ones it had.
  useLayoutEffect(() => () => {
    const h = host.current;
    const id = nativeId.current;
    const take = ({ origin: from, data }: PageMessage) => {
      if (from === pageOrigin && nonceMatches(data, nonce) && isWrite(data)) h?.receive(data);
    };
    if (!id) {
      hearAWhile("message", (e) => {
        const { source, origin: from, data } = e as MessageEvent<unknown>;
        // The next document's are heard as always.
        if (!source || source !== frameRef.current?.contentWindow) take({ origin: from, data });
      });
      return;
    }
    hearAWhile("cf-page-view", (e) => {
      const { detail } = e as CustomEvent<{ id: string; packet: { type: string; origin: string; json: string } }>;
      if (detail.id === id && detail.packet.type === "message") take({ origin: detail.packet.origin, data: JSON.parse(detail.packet.json) });
    });
  }, [frameKey, src, pageOrigin, nonce]);
  const [visibleKey, setVisibleKey] = useState<string | null>(null);
  // The frame load whose document went to another site.
  const [leftKey, setLeftKey] = useState<string | null>(null);
  const left = leftKey === frameKey;
  // Before the frame can load: a later effect could run after `load`, and forget the ping that its document answers.
  useLayoutEffect(() => {
    here.current = { seen: false, ping: 0, answered: 0, going: false };
    clearTimeout(leftTimer.current);
  }, [frameKey]);
  // The frame load whose ping handed the page its scroll: only the first load of each (a page's
  // own way back to its file starts at the top, as in a browser).
  const scrolledFor = useRef<string | null>(null);
  const loaded = () => {
    const seq = here.current.ping + 1;
    here.current.ping = seq;
    const key = frameKey;
    const at = scrolledFor.current !== key && scrollKey ? pageScrollOf(scrollKey) : null;
    scrolledFor.current = key;
    if (target) send({ type: "cf:ping", seq, ...(at ? { scroll: { ...at, path: framePath(url) } } : {}) }, target);
    clearTimeout(leftTimer.current);
    leftTimer.current = setTimeout(() => {
      const h = here.current;
      const excused = h.going;
      h.going = false;
      if (h.ping !== seq || h.answered === seq || !h.seen || excused || frameKeyRef.current !== key) return;
      setLeftKey(key);
    }, LEFT_WAIT_MS);
  };
  const visible = visibleKey === frameKey;
  useEffect(() => {
    if (visible) return;
    const t = setTimeout(() => {
      setVisibleKey(frameKey);
    }, FRAME_REVEAL_MS);
    return () => {
      clearTimeout(t);
    };
  }, [frameKey, visible]);
  const frameLoaded = () => {
    themed.current = false;
    setAnswered(null);
    setVisibleKey(frameKey);
    post();
    host.current?.loaded();
    loaded();
    check?.loaded();
  };
  const sandbox = opaque ? HTML_PREVIEW_SANDBOX : THREAD_PAGE_SANDBOX;
  return (
    <div ref={box} className={cn("flex w-full flex-col", (!onNativeFailure || !visible || left) && "bg-cf-surface", className)} style={style} data-testid={`${testId}-box`}>
      {find.bar}
      <div className="relative min-h-0 flex-1">
        {onNativeFailure ? (
          <NativePage
            key={frameKey}
            attach={attachNative}
            src={src}
            previewID={previewID}
            onNavigate={next => {
              if (next === src) setLoad(n => n + 1);
              else onFollow?.(next);
            }}
            scheme={scheme}
            background={opaque ? "Canvas" : theme.slots["--cf-surface"] ?? "Canvas"}
            sandbox={sandbox}
            name={name}
            testId={testId}
            blocked={left || !visible || !!threadDialog}
            onEnter={() => { find.entered(); focusOwnPane(paneRef.current); }}
            onMessage={(message) => { receiveNative.current?.(message); }}
            onLoad={frameLoaded}
            onFailed={onNativeFailure}
          />
        ) : (
          <iframe
            key={frameKey}
            ref={frameRef}
            onLoad={frameLoaded}
            aria-label={`${name} (rendered)`}
            src={src}
            sandbox={sandbox}
            allow="clipboard-write"
            referrerPolicy="no-referrer"
            // Transparent: the box's surface shows until the page paints, and behind a trusted
            // page with no background. An opaque frame's page turns white once shown, as in a browser.
            className={cn("absolute inset-0 size-full border-0 transition-opacity duration-120 ease-out motion-reduce:transition-none", visible ? "opacity-100" : "opacity-0", visible && opaque && "bg-white")}
            style={{ colorScheme: scheme }}
            data-testid={testId}
            data-load={load}
            data-shown={visible || undefined}
          />
        )}
        {threadDialog && <Suspense fallback={null}><ThreadDialog {...threadDialog} /></Suspense>}
        {left && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-cf-surface p-4 text-center" role="status" data-testid={`${testId}-left`}>
            <p className="text-body font-medium">This page went to another site</p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setLoad((n) => n + 1);
              }}
              data-testid={`${testId}-left-reload`}
            >
              <RotateCw />
              Reload
            </Button>
          </div>
        )}
        {!visible && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-cf-text-muted" data-testid={`${testId}-loading`}>
            <LoaderCircle className="size-4 animate-spin" aria-label="Loading" />
          </div>
        )}
      </div>
    </div>
  );
}

/** The origin a frame URL names; null for one that does not parse. */
function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

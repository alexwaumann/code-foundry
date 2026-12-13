import { memo, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ChevronRight, Code, FileCode, LoaderCircle, Maximize2, PanelRight, RotateCw, TriangleAlert, X, type LucideIcon } from "lucide-react";
import type { ThreadItemView } from "@/api/thread";
import { readFile } from "@/api/files";
import { ArtifactPermissions } from "@/components/files/ArtifactPermissions";
import { CodeBody } from "@/components/files/CodeBody";
import { DedicatedHtml } from "@/components/files/DedicatedHtml";
import { usePreviewNavigation } from "@/components/files/usePreviewNavigation";
import { HtmlFrame } from "@/components/files/HtmlFrame";
import { usePageConsent } from "@/components/files/usePageConsent";
import { PageConsentBand } from "@/components/files/PageConsentBand";
import { PageErrors } from "@/components/files/PageErrors";
import { pageScrollKey } from "@/components/files/pageScroll";
import { usePreviewGrant, type PreviewGrant } from "@/components/files/previewGrant";
import { pageStoragePath, usePageThread } from "@/components/files/usePageThread";
import { useFileChanges, useTabRead } from "@/components/files/useTabRead";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";
import { SHELL_GAP } from "@/design/tokens";
import { frameHeight, inlinePage, type InlinePage } from "@/lib/inlinePage";
import type { PageError } from "@/lib/pageErrors";
import { tildify } from "@/lib/path";
import type { HtmlNode } from "@/lib/threadTimeline";
import { cn } from "@/lib/utils";
import { getTimeline } from "@/stores/cite";
import { openFileInPanel } from "@/stores/filePanel";
import {
  closePageModal,
  flashPage,
  openPageModal,
  PAGE_FLASH_MS,
  setPageModalSource,
  setRowExpanded,
  useRowExpanded,
  usePageFlash,
  usePageModal,
  usePageModalPath,
  useThreadItem,
  type PageModalState,
} from "@/stores/thread";
import { useThreadsStore } from "@/stores/threads";
import { HoldTopContext, PaneOverlayContext, useThreadCtx } from "./context";

/**
 * A page the model showed inline (code-foundry view.inline; docs/notes/inline-html.md),
 * sketch variant A (docs/sketches/model-phase1): a work-log row "Showed <file> <dir>" and,
 * while open, a card: a strip (the path, then open as a tab, reload, expand and
 * source) over the page in the same sandboxed frame as the File tab's preview
 * (HtmlFrame). The page may ask for its height (`{ type: "cf:resize", height }`); the card
 * follows it up to 60% of the pane, else 420px (lib/inlinePage.ts). Open by default, and
 * the turn's fold never closes it: only its row does (docs/notes/thread-fold-5-text-and-html.md).
 * A closed card and a row scrolled away (the timeline is virtualized) hold no frame.
 *
 * The card acts for its thread, whoever else owns the page, and keeps the page's cf.storage
 * for its file (docs/notes/page-storage-per-file.md): "Open in a tab" opens it beside the thread,
 * where the tab, linked to this thread (an owner: it showed the page), acts for it too, with
 * the same data.
 *
 * One live instance per file (docs/notes/inline-page-shows.md): an earlier show of a page
 * shown again later is a one-line link row to the latest card (lib/threadTimeline
 * linkRepeatShows), and while the pane's modal (Expand) shows a file, that file's card keeps
 * its row and strip but drops its frame.
 */

/** The thread's scrolling timeline around an element (the pane the height cap is a share of). */
function timelineOf(el: Element | null): HTMLElement | null {
  return el?.closest<HTMLElement>('[data-testid="thread-timeline"]') ?? null;
}

/** The row's page, from its item; null until the item is there (or when it is not a page). */
function usePage(threadId: string, id: string): InlinePage | null {
  const item = useThreadItem(threadId, id);
  return useMemo(() => (item?.kind === "html" ? inlinePage(item) : null), [item]);
}

/** "Showed <b>name</b> dir": the row's label. */
function ShowedLabel({ page }: { page: InlinePage }) {
  return (
    <span className="lbl">
      Showed <b>{page.name}</b>
      {page.dir && (
        <>
          {" "}
          <span className="mono text-cf-text-muted">{page.dir}</span>
        </>
      )}
    </span>
  );
}

/** The work-log row and, while open, the card; an earlier show of a page shown again is a link row. */
export const HtmlRow = memo(function HtmlRow({ node }: { node: HtmlNode }) {
  const { threadId } = useThreadCtx();
  const page = usePage(threadId, node.id);
  // Open until the reader closes it with its row; the turn's fold never changes it. Leaving
  // the thread forgets the choice, so the card is open again on return.
  const key = `html:${node.id}`;
  const open = useRowExpanded(threadId, key, true);
  const flash = usePageFlash(threadId, node.id);
  if (!page) return null;
  if (node.later) return <EarlierShow threadId={threadId} page={page} id={node.id} later={node.later} />;
  return (
    <div data-testid="thread-html" data-item={node.id} data-open={open || undefined}>
      <button
        type="button"
        className="row"
        aria-expanded={open}
        data-testid="thread-html-row"
        onClick={() => {
          setRowExpanded(threadId, key, !open);
        }}
      >
        <span className="ico">
          <FileCode aria-hidden />
        </span>
        <ShowedLabel page={page} />
        {page.title && <span className="meta max-w-72 truncate">{page.title}</span>}
        <ChevronRight className="chev" aria-hidden />
      </button>
      {open && <HtmlCard threadId={threadId} id={node.id} page={page} flash={flash} />}
    </div>
  );
});

/**
 * An earlier show of a page the thread showed again later: one line, never a card. Clicking
 * it (or Enter/Space) brings the latest card into view and rings it a moment.
 */
function EarlierShow({ threadId, page, id, later }: { threadId: string; page: InlinePage; id: string; later: string }) {
  return (
    <div data-testid="thread-html" data-item={id} data-earlier>
      <button
        type="button"
        className="row"
        data-testid="thread-html-earlier"
        onClick={() => {
          showLatestCard(threadId, later);
        }}
      >
        <span className="ico">
          <FileCode aria-hidden />
        </span>
        <ShowedLabel page={page} />
        <span className="meta">
          <span className="inline-flex items-center gap-1 text-link">
            Shown again below
            <ArrowDown className="size-3.5" aria-hidden />
          </span>
        </span>
      </button>
    </div>
  );
}

/** Scrolls the thread's timeline to a page's card (its row key) and rings the card. */
function showLatestCard(threadId: string, rowKey: string): void {
  // Open it first: a card the reader closed with its row would have nothing to ring.
  setRowExpanded(threadId, `html:${rowKey}`, true);
  getTimeline(threadId)?.showRow(rowKey);
  flashPage(threadId, rowKey);
}

/** The page's frame, or its source; a page that cannot be rendered says why over its source. */
function CardBody({
  threadId,
  page,
  grant,
  source,
  height,
  version,
  covered,
  onResize,
  onPageErrors,
  scrollKey,
}: {
  threadId: string;
  page: InlinePage;
  grant: PreviewGrant;
  source: boolean;
  height: number;
  version: number;
  /** The pane's modal shows this file: its frame is the file's one, so here the surface only. */
  covered?: boolean;
  onResize?: (h: number) => void;
  onPageErrors?: (errors: readonly PageError[]) => void;
  /** Where the reader left the page is kept under this (HtmlFrame `scrollKey`): the card's, not the lightbox's. */
  scrollKey?: string;
}) {
  if (grant.loading)
    return (
      <div className="flex items-center justify-center text-cf-text-muted" style={{ height }} data-testid="thread-html-loading">
        <LoaderCircle className="size-4 animate-spin" aria-label="Loading" />
      </div>
    );
  if (!grant.preview)
    return (
      <>
        <div className="flex items-start gap-2 border-b border-cf-border bg-cf-warning-surface px-3 py-2 text-caption t-amber" data-testid="thread-html-failed" role="status">
          <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
          <span className="shrink-0">Could not render this page.</span>
          {grant.error && <span className="min-w-0 text-cf-text-muted">{grant.error}</span>}
        </div>
        <SourceView page={page} height={Math.min(height, 240)} version={version} />
      </>
    );
  if (source) return <SourceView page={page} height={height} version={version} />;
  if (covered) return <div className="bg-cf-surface" style={{ height }} data-testid="thread-html-covered" />;
  // External cards stay opaque. Only a full view verifies a manually
  // trusted document before connecting its separately approved bridge.
  return (
    <HtmlFrame
      key={version}
      url={grant.preview.url}
      scope={grantScope(grant)}
      name={page.title || page.name}
      thread={grant.preview.page?.trustState || grant.preview.page?.consent === "unavailable" ? null : threadId}
      storagePath={pageStoragePath(grant.preview.page)}
      style={{ height }}
      onResize={onResize}
      onPageErrors={onPageErrors}
      testId="thread-html-frame"
      {...(scrollKey ? { scrollKey } : {})}
    />
  );
}

/** The file read-only as code (the File tab's code view), or why it cannot be read. */
function SourceView({ page, height, version }: { page: InlinePage; height: number; version: number }) {
  const read = useTabRead(`${page.abs}\u0000${String(version)}`, (signal) => readFile(page.baseDir, page.path, undefined, signal));
  const text = read.data?.text ?? null;
  const lines = useMemo(() => (text === null ? 0 : text.split("\n").length), [text]);
  let body: ReactNode;
  if (read.data === null && read.error === null) body = <LoaderCircle className="m-3 size-4 animate-spin text-cf-text-muted" aria-label="Loading" />;
  else if (text === null) {
    const why = read.error ?? (read.data?.notFound ? `no file at ${tildify(page.abs)}` : "it is not a text file");
    body = <p className="px-3 py-2 text-caption text-cf-text-muted">The source cannot be read either: {why}</p>;
  } else body = <CodeBody name={page.name} text={text} lines={lines} />;
  return (
    <div className="flex min-h-0 flex-col" style={text === null ? undefined : { height }} data-testid="thread-html-source">
      {body}
    </div>
  );
}

/** An edge action of the strip, with its tooltip. A disabled one keeps its tooltip (aria-disabled). */
function Action({ label, icon: Icon, onClick, pressed, disabled, testId }: { label: string; icon: LucideIcon; onClick?: () => void; pressed?: boolean; disabled?: boolean; testId: string }) {
  return (
    <Tip label={label}>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className={cn("text-cf-text-muted", pressed && "bg-cf-control-hover text-cf-text", disabled && "cursor-default opacity-50 hover:bg-transparent hover:text-cf-text-muted")}
        aria-label={label}
        aria-pressed={pressed}
        aria-disabled={disabled || undefined}
        data-testid={testId}
        onClick={disabled ? undefined : onClick}
      >
        <Icon aria-hidden />
      </Button>
    </Tip>
  );
}

/** The strip over the page: its path (the directory muted), then the actions. */
function Strip({ page, children, big }: { page: InlinePage; children: ReactNode; big?: boolean }) {
  return (
    <div className={cn("flex shrink-0 items-center gap-1.5 border-b border-cf-border bg-cf-surface-sunken pr-1 text-cf-text-muted dark:bg-cf-text/4", big ? "h-10 pl-3.5" : "h-8 pl-2.5")} data-testid="thread-html-strip">
      <FileCode className="size-3.5 shrink-0" aria-hidden />
      <span className="mono min-w-0 flex-1 truncate text-caption" data-testid="thread-html-path">
        {page.dir && <span>{page.dir}/</span>}
        <span className="text-cf-text/85">{page.name}</span>
      </span>
      {children}
    </div>
  );
}

/** The strip's actions: page errors, open in a tab beside the thread, reload (the page as written, from wherever it went), expand (the card's, in a pane with a modal), source, save. */
function Actions({
  threadId,
  page,
  errors,
  onAsk,
  onExpand,
  onReload,
  source,
  onSource,
  failed,
}: {
  threadId: string;
  page: InlinePage;
  errors: readonly PageError[];
  onAsk?: () => void;
  onExpand?: () => void;
  onReload: () => void;
  source: boolean;
  onSource: () => void;
  failed: boolean;
}) {
  const project = useThreadsStore((s) => s.byId[threadId]?.projectId ?? "");
  const label = page.title ? `${page.title} (${tildify(page.abs)})` : tildify(page.abs);
  return (
    <>
      <PageErrors errors={errors} threadId={threadId} page={label} onAsk={onAsk} />
      <Action
        label="Open in a tab"
        icon={PanelRight}
        onClick={() => {
          openFileInPanel(`thread:${threadId}`, { project, base: page.baseDir, path: page.abs });
        }}
        testId="thread-html-panel"
      />
      <Action label="Reload page" icon={RotateCw} disabled={source} onClick={onReload} testId="thread-html-reload" />
      {onExpand && <Action label="Expand" icon={Maximize2} onClick={onExpand} testId="thread-html-expand" />}
      <Action label={source ? "Show page" : "Show source"} icon={Code} pressed={source} disabled={failed} onClick={onSource} testId="thread-html-source-toggle" />
    </>
  );
}

const NO_ERRORS: readonly PageError[] = [];

/** The directory a page's grant serves, whose files its frame watches; null for a one-file grant (or none yet). */
function grantScope(grant: PreviewGrant): string | null {
  return grant.preview && !grant.preview.singleFile ? grant.preview.scope : null;
}

/**
 * Reload: asks the daemon for the page's grant again and, once it answered, loads the page
 * again as written (the frame up meanwhile stays). So a card whose file was deleted or moved,
 * or whose checkout went, says so ("Could not render this page") instead of showing the
 * preview's bare 404, and one that could not render recovers once the file is back
 * (docs/notes/page-frame-states.md).
 */
function useReload(grant: PreviewGrant, setVersion: (f: (v: number) => number) => void): () => void {
  const [asked, setAsked] = useState<{ preview: PreviewGrant["preview"]; error: string | null } | null>(null);
  if (asked && (grant.preview !== asked.preview || grant.error !== asked.error)) {
    setAsked(null);
    setVersion((v) => v + 1);
  }
  return () => {
    setAsked({ preview: grant.preview, error: grant.error });
    grant.retry();
  };
}

/** The card: strip and page; Expand shows the same in the pane's modal (PaneOverlay). */
function HtmlCard({ threadId, id, page, flash }: { threadId: string; id: string; page: InlinePage; flash: number }) {
  const grant = usePreviewGrant(page.baseDir, page.path);
  const scope = useContext(PaneOverlayContext);
  const covered = usePageModalPath(scope) === page.abs;
  const [source, setSource] = useState(false);
  const [asked, setAsked] = useState<number | null>(null);
  const [pane, setPane] = useState(() => window.innerHeight);
  const [version, setVersion] = useState(0);
  const [errors, setErrors] = useState<readonly PageError[]>([]);
  const ref = useRef<HTMLDivElement>(null);
  const reload = useReload(grant, setVersion);
  // The file was written (an edit, `cp` over it, `touch`): load it again (the grant holds),
  // or, for a card that could not render it, ask for the grant again: the file is back.
  useFileChanges(page.abs, () => {
    if (!grant.loading) grant.retry();
    setVersion((v) => v + 1);
  });
  useEffect(() => {
    const el = timelineOf(ref.current);
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setPane(el.clientHeight);
    });
    ro.observe(el);
    setPane(el.clientHeight);
    return () => {
      ro.disconnect();
    };
  }, []);
  // A link row pointed here: the card rings a moment (data-flash), as long as is left of it
  // when the card mounts (the timeline may bring it in a frame or two later).
  useEffect(() => {
    const el = ref.current;
    const left = flash + PAGE_FLASH_MS - Date.now();
    if (!el || flash === 0 || left <= 0) return;
    el.dataset.flash = "";
    const t = setTimeout(() => {
      delete el.dataset.flash;
    }, left);
    return () => {
      clearTimeout(t);
      delete el.dataset.flash;
    };
  }, [flash]);
  const height = frameHeight(asked, pane);
  // A page resizing under the pointer or with focus (a list it filters) keeps the card's top
  // where it is, not the timeline's bottom (docs/notes/page-library-fixes-b.md).
  const holdTop = useContext(HoldTopContext);
  const onResize = (h: number) => {
    const card = ref.current;
    const frame = card?.querySelector('[data-testid="thread-html-frame"]');
    if (card && frame && frameHeight(h, pane) !== height && (frame.matches(":hover") || document.activeElement === frame)) holdTop(card);
    setAsked(h);
  };
  return (
    <div
      ref={ref}
      className={cn(
        "mt-1 mb-2.5 ml-1 overflow-hidden rounded-lg border border-cf-border bg-cf-surface-raised transition-[box-shadow,border-color] duration-300 motion-reduce:transition-none",
        "data-flash:border-cf-focus data-flash:ring-[3px] data-flash:ring-cf-focus/50",
      )}
      data-testid="thread-html-card"
      data-page={page.abs}
    >
      <Strip page={page}>
        <Actions
          threadId={threadId}
          page={page}
          errors={covered ? NO_ERRORS : errors}
          onReload={reload}
          source={source}
          onSource={() => {
            setSource((s) => !s);
          }}
          failed={!grant.loading && !grant.preview}
          onExpand={
            scope === null
              ? undefined
              : () => {
                  openPageModal(scope, threadId, id, source);
                }
          }
        />
      </Strip>
      <CardBody threadId={threadId} page={page} grant={grant} source={source} height={height} version={version} covered={covered} onResize={onResize} onPageErrors={setErrors} scrollKey={pageScrollKey("card", threadId, id, page.abs)} />
    </div>
  );
}

/**
 * A pane body's page modal (Expand): its scope for the cards inside (PaneOverlayContext),
 * and the modal itself over the body when the store has one open for the scope
 * (stores/thread.ts pageModals). It lives here, not in the card, so it outlives the card's
 * row (the timeline drops rows scrolled away) and is up again when the reader comes back
 * to the thread. Render it inside the pane's `relative` body, after what the modal covers.
 */
export function PaneOverlay({ scope, threadId, children }: { scope: string; threadId: string; children: ReactNode }) {
  const modal = usePageModal(scope);
  return (
    <PaneOverlayContext.Provider value={scope}>
      {children}
      {modal && <PageModal key={`${modal.thread}:${modal.id}`} scope={scope} threadId={threadId} modal={modal} />}
    </PaneOverlayContext.Provider>
  );
}

/**
 * The open page. Nothing until its thread's log is here (back on a thread whose log was let
 * go); its item leaving the log shuts it in the store (stores/thread.ts applyWatchBatch).
 */
function PageModal({ scope, threadId, modal }: { scope: string; threadId: string; modal: PageModalState }) {
  const item = useThreadItem(modal.thread, modal.id);
  if (modal.thread !== threadId || item?.kind !== "html") return null;
  return <PageModalBox scope={scope} threadId={threadId} item={item} source={modal.source} />;
}

function PageModalBox({ scope, threadId, item, source }: { scope: string; threadId: string; item: Extract<ThreadItemView, { kind: "html" }>; source: boolean }) {
  const page = useMemo(() => inlinePage(item), [item]);
  const grant = usePreviewGrant(page.baseDir, page.path);
  const [version, setVersion] = useState(0);
  const [errors, setErrors] = useState<readonly PageError[]>([]);
  const reload = useReload(grant, setVersion);
  const fullPage = usePageThread(page.abs, undefined, grant.preview);
  const bridge = usePageConsent(fullPage.access?.trustState === "manual" ? fullPage.access : null);
  const navigation = usePreviewNavigation(grant.preview?.page?.documentId, `${String(version)}:${String(source)}`);
  useFileChanges(page.abs, () => {
    if (!grant.loading && !grant.preview) grant.retry();
    setVersion((v) => v + 1);
  });
  const close = () => {
    closePageModal(scope);
  };
  return (
    <Lightbox onClose={close} returnFocus={(pane) => pane?.querySelector<HTMLElement>(`[data-testid="thread-html-card"][data-page="${CSS.escape(page.abs)}"] [data-testid="thread-html-expand"]`) ?? null}>
      <Strip page={page} big>
        <ArtifactPermissions access={grant.preview?.page} filePath={page.abs} compact hidden={!!navigation.linked} />
        <Actions
          threadId={threadId}
          page={page}
          errors={errors}
          onAsk={close}
          onReload={reload}
          source={source}
          onSource={() => {
            setPageModalSource(scope, !source);
          }}
          failed={!grant.loading && !grant.preview}
        />
        <Button type="button" variant="ghost" size="xs" className="ml-1 text-cf-text-muted" data-lightbox-close data-testid="thread-html-close" onClick={close}>
          <X aria-hidden />
          Close
        </Button>
      </Strip>
      {!source && !navigation.linked && bridge.asking && <PageConsentBand busy={bridge.answering} onAnswer={bridge.answer} />}
      {grant.preview && !source ? (
        <DedicatedHtml
          key={version}
          navigation={navigation}
          access={grant.preview.page}
          url={grant.preview.url}
          scope={grantScope(grant)}
          name={page.title || page.name}
          thread={grant.preview.page?.trustState || grant.preview.page?.consent === "unavailable" ? null : threadId}
          {...(grant.preview.page?.trustState && {
            page: fullPage.bridge, pagePath: grant.preview.page.path, onStale: grant.retry, onAsk: bridge.ask,
          })}
          storagePath={pageStoragePath(grant.preview.page)}
          className="min-h-0 flex-1"
          onPageErrors={setErrors}
          onKey={close}
          testId="thread-html-lightbox-frame"
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-auto">
          <CardBody threadId={threadId} page={page} grant={grant} source={source} height={2000} version={version} />
        </div>
      )}
    </Lightbox>
  );
}

/**
 * The page over the thread pane's body (the conversation and its composer; not its header,
 * the sidebar or the other panes, which stay usable), dimming it; Esc (pressed in that body,
 * or with nothing focused), Close or a click on the dimmed edge closes it, and its frame
 * goes with it. Opening moves focus to Close, not
 * the frame: keys inside the frame never reach the app (it is another document), so ⌘[ works
 * only while focus is outside it; Close stays one click or Tab away. Esc inside the frame
 * closes it too when the page loads /cf/bridge.js and nothing in the page consumed it: the
 * bridge forwards it as `cf:key` and the lightbox's frame (never the card's) hears it
 * (docs/notes/page-library-fixes-b.md). Closing hands focus back to the card's Expand
 * button (returnFocus, given the pane body). docs/notes/inline-html-2-fixes.md,
 * inline-page-shows.md.
 */
function Lightbox({ onClose, returnFocus, children }: { onClose: () => void; returnFocus: (pane: HTMLElement | null) => HTMLElement | null; children: ReactNode }) {
  const close = useRef(onClose);
  const back = useRef(returnFocus);
  const root = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    close.current = onClose;
    back.current = returnFocus;
  });
  useEffect(() => {
    const pane = root.current?.parentElement ?? null;
    box.current?.querySelector<HTMLElement>("[data-lightbox-close]")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Only a press in the pane it covers, or with nothing focused: the bottom terminal, the
      // other panes and a layer opened over the app keep their own Escape.
      const t = e.target;
      if (t instanceof Element && t !== document.body && t !== document.documentElement && !pane?.contains(t)) return;
      e.preventDefault();
      e.stopPropagation();
      close.current();
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      // Not "what had focus before": WebKit does not focus a button on click. Only while the
      // pane is still there (closing, not leaving the thread).
      if (pane?.isConnected) back.current(pane)?.focus();
    };
  }, []);
  return (
    <div
      ref={root}
      className="absolute inset-y-0 right-[var(--ti-inset,0px)] left-0 z-40 bg-black/55"
      data-testid="thread-html-lightbox"
      data-page-dialog=""
      role="dialog"
      aria-label="Page"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close.current();
      }}
    >
      <div
        ref={box}
        className="absolute flex flex-col overflow-hidden rounded-pane border border-cf-border-strong bg-cf-surface-raised shadow-2xl"
        style={{ inset: SHELL_GAP }}
        data-testid="thread-html-lightbox-box"
      >
        {children}
      </div>
    </div>
  );
}

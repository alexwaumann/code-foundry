import { memo, useContext, useMemo } from "react";
import { GitBranch, House, Layers, PencilLine, ShieldQuestionMark, Square, X, type LucideIcon } from "lucide-react";
import { ProjectKindIcon } from "@/components/icons/ProjectKindIcon";
import { useProjectKind } from "@/components/icons/projectKind";
import { useShallow } from "zustand/react/shallow";
import { Tip } from "@/components/ui/tooltip";
import { rowHasBranchLine, useThreadPlace } from "@/components/thread/useThreadPlace";
import { type DraftRow, type MainHeaderRow, type NeedsScope, type ShellThreadRow } from "@/lib/shellSections";
import { statusLine } from "@/lib/statusLine";
import { requestLines, type RequestKind, type RequestLine } from "@/lib/needsAsk";
import { statusBadge, statusRegistry } from "@/lib/statusRegistry";
import { threadBadge } from "@/lib/thread";
import { cn } from "@/lib/utils";
import { useThreadDrag } from "@/shell/drag/draggable";
import { useNameProvisional } from "@/shell/useThreadName";
import { discardDraft } from "@/shell/drafts";
import { runCommandForResult } from "@/stores/commands";
import { spaceOfThread, useLayoutStore } from "@/stores/layout";
import { useLiveCount } from "@/stores/lineage";
import { useThreadTilt } from "@/stores/arrivals";
import { useThreadMark } from "@/stores/notifications";
import { useProjectsStore } from "@/stores/projects";
import { NEEDS_SCOPE_KEY, useNeedsScope } from "@/stores/shellList";
import { toggleActiveCollapsed, toggleNeedsCollapsed } from "@/stores/shellSidebar";
import { useThreadsStore } from "@/stores/threads";
import { useUiStore } from "@/stores/ui";
import { useWorkspacesStore } from "@/stores/workspaces";
import { linkedPrTag } from "../linkedPrTag";
import { HoverSlot, MadeByThreadGlyph, PinGlyph, PlaceIcon, RenameField, RowCounts, RowStatus, SectionHeaderBar, SingleLineLabel, ThreadTooltip } from "../SidebarRow";
import { useLinkedPrFacts, useLinkKeys } from "../useLinkedPrs";
import { RowTooltipsEnabled } from "../rowTooltips";
import { NEEDS_LINE_ZONE, NeedsHoverCard } from "@/components/needs/NeedsCard";
import { openNeedsPopup, useNeedsStore } from "@/stores/needs";
import { useOpenRequests } from "@/stores/thread";
import { useRowMultiSelected } from "@/stores/sidebarSelection";
import { MultiSelectEnabled, type ClickMods } from "./multiSelect";
import { JumpHint } from "../JumpHint";
import { HIDDEN_UNDER_JUMP } from "../jumpHints";

/**
 * The shell sidebar's rows (docs/notes/shell-model.md, "Sidebar"; docs/notes/shell-16-sidebar.md):
 * the thread row's three lines, a Needs you row, a composer draft, and the Needs you and Active
 * headers (the footers' look, SidebarRow's SectionHeaderBar) with the scope button; the
 * Snoozed and Archived rows keep the classic one line (SingleLineLabel) and drag as the others do.
 */

/**
 * A thread row's fill: in the multi-selection (docs/notes/sidebar-bulk-select.md) the theme's accent
 * tint, which the open thread's neutral step never is; the open thread's; else the hover's.
 */
function threadFill(selected: boolean, picked: boolean): string {
  if (picked) return "bg-cf-accent-surface text-cf-sidebar-foreground";
  return selected ? "bg-cf-sidebar-row-selected text-cf-sidebar-foreground" : "text-cf-sidebar-foreground/90 hover:bg-cf-sidebar-row-hover";
}

/** A thread row's fill as a layer under cmd+1..9's number (JumpHint `under`): the same as threadFill's background. */
function fillUnder(selected: boolean, picked: boolean): string {
  if (picked) return "bg-cf-accent-surface";
  return selected ? "bg-cf-sidebar-row-selected" : "group-hover/row:bg-cf-sidebar-row-hover";
}

/** cmd+1..9's number at a row's right, centred on the row, while cmd is held (JumpHint). */
function RowJumpHint({ n, selected, picked }: { n: number | null; selected: boolean; picked: boolean }) {
  if (n === null) return null;
  return <JumpHint n={n} under={fillUnder(selected, picked)} className="top-1/2 right-2 -translate-y-1/2" />;
}

/** A row's box: the classic row's colours, the lines stacked. */
function rowClass(selected: boolean, cursor: boolean, draft = false, picked = false): string {
  return cn(
    "group/row relative flex h-full cursor-default flex-col rounded-md px-2 py-1 text-body-sm select-none",
    // A draft keeps a light amber tint at all times, stronger on hover and when selected (docs/notes/shell-model.md, "Drafts").
    draft ? (selected ? "bg-cf-warning/20 text-cf-sidebar-foreground" : "bg-cf-warning-surface text-cf-sidebar-foreground/90 hover:bg-cf-warning/15") : threadFill(selected, picked),
    cursor && "group-focus:ring-1 group-focus:ring-cf-focus group-focus:ring-inset",
  );
}

/** Whether this thread's row is in the sidebar's multi-selection (never on the rail, which has none). */
function usePicked(id: string): boolean {
  const enabled = useContext(MultiSelectEnabled);
  const picked = useRowMultiSelected(id);
  return enabled && picked;
}

/** Whether a click carries cmd or shift: it selects the row (the row's own click), so a part of the row that opens something on click lets it through. */
const selecting = (e: React.MouseEvent) => e.metaKey || e.shiftKey;

/** Line 1's left: the made-by-thread glyph, the place's icon and the project (or "No project"), the pin. */
function PlaceLabel({ id }: { id: string }) {
  const { project, noProject, set, inFolder } = useThreadPlace(id);
  return (
    <span
      className="flex min-w-0 items-center gap-[3px] text-cf-sidebar-muted-foreground"
      data-testid="row-project"
      data-no-project={noProject || undefined}
      data-set={set !== null || undefined}
    >
      <MadeByThreadGlyph id={id} />
      <PlaceIcon id={id} noProject={noProject} set={set !== null} />
      <span className="truncate">{inFolder ? set : project}</span>
      <PinGlyph id={id} />
    </span>
  );
}

/**
 * The title: the row's whole width, at most two lines, then cut with an ellipsis. Nothing sits
 * beside it, so nothing ever narrows it. The id stands in while the thread is unnamed; a
 * provisional name is muted and italic until the model's title lands.
 */
function Title({ id, quiet = false }: { id: string; quiet?: boolean }) {
  const name = useThreadsStore((s) => s.byId[id]?.name ?? "");
  const provisional = useNameProvisional(id);
  const renaming = useUiStore((s) => s.renamingThreadId === id);
  if (renaming) {
    return (
      <span className="flex min-w-0 py-px">
        <RenameField id={id} name={name} />
      </span>
    );
  }
  return (
    <span
      className={cn(
        "line-clamp-2 text-body break-words",
        quiet ? "text-cf-sidebar-muted-foreground" : "font-medium text-inherit",
        (!name || provisional) && "text-cf-sidebar-muted-foreground",
        provisional && "italic",
      )}
      data-testid="thread-name"
      data-provisional={provisional || undefined}
    >
      {name || id}
    </span>
  );
}

/** Whether the thread has something for line 3's right: live agents, background shells, notifications naming it, or a pull request tag. */
function useHasCounts(id: string): boolean {
  const agents = useLiveCount(id);
  const shells = useThreadsStore((s) => s.byId[id]?.backgroundShellsRunning ?? 0);
  const notifications = useThreadMark(id).count;
  const tag = linkedPrTag(useLinkedPrFacts(useLinkKeys(id)));
  return agents > 0 || shells > 0 || notifications > 0 || tag !== null;
}

/**
 * Line 3: the branch (a thread with a project with git; empty until the branch is known), then
 * the pull request tag and the counts on the right (RowCounts). Only when the thread has a branch
 * line or counts: a thread without a project has none unless it has a tag or counts.
 */
function LineBranch({ id }: { id: string }) {
  const place = useThreadPlace(id);
  const counts = useHasCounts(id);
  if (!rowHasBranchLine(place) && !counts) return null;
  return (
    <span className="flex h-4 min-w-0 items-center text-caption-sm" data-testid="row-line-3">
      {place.branch !== "" && (
        <span className="flex min-w-0 items-center gap-[3px] text-cf-sidebar-muted-foreground">
          <GitBranch className="size-3 shrink-0" aria-hidden data-testid="row-branch-icon" />
          <span className="truncate font-mono" data-testid="row-branch">
            {place.branch}
          </span>
        </span>
      )}
      <span className="ml-auto flex shrink-0 items-center gap-2 pl-1.5">
        <RowCounts id={id} />
      </span>
    </span>
  );
}

/** A thread row's lines: the place with the status (the snooze and archive controls on hover), the title, the branch. */
function ThreadLines({ id, cursor }: { id: string; cursor: boolean }) {
  const kind = useThreadsStore((s) => statusLine(s.byId[id]).kind);
  const badge = useThreadsStore((s) => threadBadge(s.byId[id]));
  return (
    <span className="flex min-w-0 flex-col" data-testid="thread-body" data-status-line={kind} data-thread-badge={badge}>
      <span className="flex h-4 min-w-0 items-center text-caption-sm" data-testid="row-line-1">
        <PlaceLabel id={id} />
        <HoverSlot id={id} cursor={cursor}>
          <RowStatus id={id} />
        </HoverSlot>
      </span>
      <Title id={id} />
      <LineBranch id={id} />
    </span>
  );
}

/**
 * What a Needs you thread asks: the status's icon and word in its tone ("Permission", "Question");
 * "N items", muted, when it has several open requests (its lines say which). Only the icon tilts
 * when the thread enters Needs you (lib/arrivals.ts), never the word.
 */
function AskKind({ id }: { id: string }) {
  const line = useThreadsStore(useShallow((s) => statusLine(s.byId[id])));
  const count = useOpenRequests(id).length;
  const badge = statusBadge(line);
  const Icon = badge.icon;
  const { className: tiltClass, place: tiltPlace } = useThreadTilt(id, Icon);
  if (count > 1) {
    return (
      <span className="flex shrink-0 items-center text-caption-sm text-cf-sidebar-muted-foreground tabular-nums" data-testid="row-ask" data-kind="items" data-count={count}>
        {count} items
      </span>
    );
  }
  return (
    <span className={cn("flex shrink-0 items-center gap-1 text-caption-sm font-medium", badge.toneClass)} data-testid="row-ask" data-kind={line.kind}>
      {Icon && <Icon className={cn("size-3.5 shrink-0", tiltClass)} ref={tiltPlace} aria-hidden data-testid="row-ask-icon" />}
      {badge.word}
    </span>
  );
}

const WORKING = statusBadge({ kind: "working", detail: "", at: null });

/**
 * A lead that works on under a worker's question it passed up to the user (busyUnderPassUp,
 * docs/notes/pass-up-question.md): the working circle before what it asks, as a snoozed thread
 * that works shows it before its countdown. Its word is for screen readers only, as on any row;
 * nothing while the question is not passed up or the lead is not working.
 */
function AskWorking({ id }: { id: string }) {
  const on = useThreadsStore((s) => s.byId[id]?.busyUnderPassUp === true);
  const Icon = WORKING.icon;
  if (!on || Icon === null) return null;
  return (
    <span className={cn("flex shrink-0 items-center", WORKING.toneClass)} data-testid="row-ask-working">
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className="sr-only">{WORKING.word}</span>
    </span>
  );
}

/** A request kind's icon: the status registry's for that kind of ask. */
const LINE_ICONS: Readonly<Record<RequestKind, LucideIcon>> = {
  permission: statusRegistry.input.icon ?? ShieldQuestionMark,
  question: statusRegistry.question.icon ?? ShieldQuestionMark,
  plan: statusRegistry.plan.icon ?? ShieldQuestionMark,
};

/** One line's look: the icon in the attention tone, the text in the row's, cut to one line. */
function LineBody({ icon: Icon, text }: { icon: LucideIcon | null; text: string }) {
  return (
    <>
      {Icon ? <Icon className="size-3 shrink-0 text-cf-warning-text" aria-hidden /> : <span className="size-3 shrink-0" aria-hidden />}
      <span className="min-w-0 truncate">{text}</span>
    </>
  );
}

const lineClass = "flex h-4 min-w-0 cursor-pointer items-center gap-1.5 rounded-sm text-caption text-cf-sidebar-foreground/90 hover:text-cf-sidebar-foreground";

/**
 * One open request under a Needs you row (docs/notes/needs-you-line-items.md): hovering shows the
 * card of that request, a click opens the popup on it. The text is cut to one line; the card
 * has it whole, so no tooltip.
 */
function RequestLineView({ id, anchor, line }: { id: string; anchor: string; line: RequestLine }) {
  const lineAnchor = `${anchor}#${line.requestId}`;
  return (
    <NeedsHoverCard threadId={id} requestId={line.requestId} anchor={lineAnchor}>
      <span
        {...{ [NEEDS_LINE_ZONE]: "" }}
        className={lineClass}
        data-testid="needs-line"
        data-request-id={line.requestId}
        data-kind={line.kind}
        onClick={(e) => {
          if (selecting(e)) return;
          e.stopPropagation();
          openNeedsPopup(id, lineAnchor, line.requestId);
        }}
      >
        <LineBody icon={LINE_ICONS[line.kind]} text={line.text} />
      </span>
    </NeedsHoverCard>
  );
}

/**
 * A Needs you row's open requests, one line each, oldest first, behind a thin rule; nothing for
 * a thread with one (or none: a woken snooze). Past MAX_REQUEST_LINES the last
 * line is "+N more", which opens the popup on the first request not listed.
 */
function RequestLines({ id, anchor }: { id: string; anchor: string }) {
  const open = useOpenRequests(id);
  const { lines, more } = useMemo(() => requestLines(open), [open]);
  if (lines.length === 0) return null;
  return (
    <span className="mt-1 ml-0.5 flex min-w-0 flex-col gap-[3px] border-l border-cf-divider pl-2" data-testid="needs-lines" data-count={open.length}>
      {lines.map((line) => (
        <RequestLineView key={line.requestId} id={id} anchor={anchor} line={line} />
      ))}
      {more && (
        <span
          {...{ [NEEDS_LINE_ZONE]: "" }}
          className={cn(lineClass, "text-cf-sidebar-muted-foreground")}
          data-testid="needs-line-more"
          data-request-id={more.requestId}
          onClick={(e) => {
            if (selecting(e)) return;
            e.stopPropagation();
            openNeedsPopup(id, anchor, more.requestId);
          }}
        >
          <LineBody icon={null} text={`+${String(more.count)} more`} />
        </span>
      )}
    </span>
  );
}

/**
 * A Needs you row's lines: the place and the kind of ask, then the title, then one line per open
 * request when it has several. No controls: a click on the title opens the thread's popup
 * (`anchor` names the hover card it shuts until the next hover), a click on a request's line opens
 * it on that request, a click elsewhere goes to the thread (the row's own click).
 */
function NeedsLines({ id, anchor }: { id: string; anchor: string }) {
  return (
    <span className="flex min-w-0 flex-col" data-testid="thread-body" data-needs>
      <span className="flex h-4 min-w-0 items-center text-caption-sm" data-testid="row-line-1">
        <PlaceLabel id={id} />
        <span className={cn("ml-auto flex shrink-0 items-center gap-1.5 pl-1.5", HIDDEN_UNDER_JUMP)}>
          <AskWorking id={id} />
          <AskKind id={id} />
        </span>
      </span>
      <span
        className="flex min-w-0 cursor-pointer"
        data-testid="needs-title"
        onClick={(e) => {
          if (selecting(e)) return;
          e.stopPropagation();
          openNeedsPopup(id, anchor);
        }}
      >
        <Title id={id} />
      </span>
      <RequestLines id={id} anchor={anchor} />
    </span>
  );
}

interface RowProps<R> {
  row: R;
  selected: boolean;
  cursor: boolean;
  /** cmd+N's number while cmd is held, for the first nine threads cmd+1..9 reach; else null or absent. */
  jump?: number | null;
  /** The row's click; a thread row passes its modifier keys (cmd and shift select: ThreadListbox). */
  onActivate: (row: R, mods?: ClickMods) => void;
}

/**
 * A thread row of the main list or the Working footer. It drags into the pane grid (ShellDnd)
 * while the thread lives in the current space, and onto a space tab whatever its space. Live rows
 * keep the classic hover card; a Needs you row has the inbox's (components/needs/NeedsCard.tsx).
 */
export const ShellThreadRowView = memo(function ShellThreadRowView({ row, selected, cursor, jump = null, onActivate }: RowProps<ShellThreadRow>) {
  const id = row.threadId;
  const needs = row.section === "needs";
  const anchor = `sidebar:${id}`;
  const cards = useContext(RowTooltipsEnabled);
  const keyCursor = useNeedsStore((s) => s.keyCursor);
  const elsewhere = useLayoutStore((s) => spaceOfThread(s, id) !== s.currentSpaceId);
  // A thread of another space drags too: only a space tab in the top bar takes it (ShellDnd).
  const { setNodeRef, listeners, describedBy, dragging } = useThreadDrag(id);
  const picked = usePicked(id);
  const body = (
    <div
      ref={setNodeRef}
      {...listeners}
      id={`row-${row.key}`}
      role="option"
      aria-selected={selected || picked}
      aria-describedby={describedBy}
      data-row-kind="thread"
      data-row-key={row.key}
      data-section={row.section}
      data-cursor={cursor || undefined}
      data-elsewhere={elsewhere || undefined}
      data-picked={picked || undefined}
      data-jump={jump ?? undefined}
      className={cn(rowClass(selected, cursor, false, picked), dragging && "opacity-60")}
      onClick={(e) => {
        onActivate(row, e);
      }}
      onDoubleClick={() => {
        useUiStore.getState().setRenaming(id);
      }}
    >
      {needs ? <NeedsLines id={id} anchor={anchor} /> : <ThreadLines id={id} cursor={cursor} />}
      <RowJumpHint n={jump} selected={selected} picked={picked} />
    </div>
  );
  if (!needs) return <ThreadTooltip id={id}>{body}</ThreadTooltip>;
  // The Needs-you card: on hover anywhere on the row, or while the list's keyboard cursor is on it.
  return (
    <NeedsHoverCard threadId={id} anchor={anchor} keyboardOpen={cursor && keyCursor} enabled={cards}>
      {body}
    </NeedsHoverCard>
  );
});

/**
 * A Snoozed or Archived row: the classic one line (the quiet name and the time on the right), and
 * a drag source like every thread row (docs/notes/preview-tabs-2-row-drag.md). A snoozed thread
 * drags as an active one does; an archived one, living in no space, drops in the grid and onto a
 * space tab only while its tab is open (shell/drag/threadSource.ts). A drop never unarchives or
 * unsnoozes. A click opens the thread as before.
 */
export const ShellQuietRowView = memo(function ShellQuietRowView({ row, selected, cursor, jump = null, onActivate }: RowProps<ShellThreadRow>) {
  const id = row.threadId;
  const { setNodeRef, listeners, describedBy, dragging } = useThreadDrag(id);
  const picked = usePicked(id);
  return (
    <ThreadTooltip id={id}>
      <div
        ref={setNodeRef}
        {...listeners}
        id={`row-${row.key}`}
        role="option"
        aria-selected={selected || picked}
        aria-describedby={describedBy}
        data-row-kind="thread"
        data-row-key={row.key}
        data-section={row.section}
        data-cursor={cursor || undefined}
        data-picked={picked || undefined}
        data-jump={jump ?? undefined}
        className={cn(
          "group/row relative flex h-full cursor-default items-center gap-1.5 rounded-md px-2 text-body-sm select-none",
          threadFill(selected, picked),
          cursor && "group-focus:ring-1 group-focus:ring-cf-focus group-focus:ring-inset",
          dragging && "opacity-60",
        )}
        onClick={(e) => {
          onActivate(row, e);
        }}
        onDoubleClick={() => {
          useUiStore.getState().setRenaming(id);
        }}
      >
        <SingleLineLabel id={id} section={row.section === "archived" ? "archived" : "snoozed"} />
        <RowJumpHint n={jump} selected={selected} picked={picked} />
      </div>
    </ThreadTooltip>
  );
});

/** One param of a draft of the current space ("" when it has none). */
function useDraftParam(draftId: string, key: "project" | "workspace" | "like"): string {
  return useLayoutStore((s) => s.spaces[s.currentSpaceId]?.drafts.find((d) => d.id === draftId)?.params[key] ?? "");
}

/** Where a draft's thread will start, as a thread row's line 1 shows a thread's: like another thread, in a workspace, in a project, or "No project". */
function DraftPlaceLabel({ draftId }: { draftId: string }) {
  const like = useDraftParam(draftId, "like");
  const workspaceId = useDraftParam(draftId, "workspace");
  const projectId = useDraftParam(draftId, "project");
  const workspace = useWorkspacesStore((s) => (workspaceId ? (s.byId[workspaceId]?.name ?? "") : ""));
  const project = useProjectsStore((s) => (projectId ? (s.byId[projectId]?.name ?? "") : ""));
  const kind = useProjectKind(projectId);
  // Like another thread: that thread's own place.
  if (like) return <PlaceLabel id={like} />;
  const noProject = !workspaceId && !projectId;
  return (
    <span className="flex min-w-0 items-center gap-[3px] text-cf-sidebar-muted-foreground" data-testid="row-project" data-no-project={noProject || undefined} data-set={workspaceId !== "" || undefined}>
      {noProject ? (
        <House className="size-3 shrink-0" aria-hidden data-testid="row-place-icon" data-place="none" />
      ) : workspaceId ? (
        <Layers className="size-3 shrink-0" aria-label="workspace" data-testid="row-workspace" />
      ) : (
        <ProjectKindIcon kind={kind} className="size-3 shrink-0" data-testid="row-place-icon" />
      )}
      <span className="truncate">{noProject ? "No project" : workspaceId ? workspace : project}</span>
    </span>
  );
}

/**
 * A composer draft under Active, on a light amber tint, with a thread row's lines
 * (docs/notes/shell-model.md, "Drafts"): line 1 the place its thread will start in and Discard on
 * hover; then its label as the title, or "Untitled draft" muted while it has none; then, where a
 * thread row shows its branch, a pencil and "Draft". A click focuses its tab or opens it in the
 * focused pane (onActivate: composer.draft.open).
 */
export const DraftRowView = memo(function DraftRowView({ row, selected, cursor, onActivate }: RowProps<DraftRow>) {
  return (
    <div
      id={`row-${row.key}`}
      role="option"
      aria-selected={selected}
      data-row-kind="draft"
      data-row-key={row.key}
      data-draft-id={row.draftId}
      data-section="active"
      data-cursor={cursor || undefined}
      className={rowClass(selected, cursor, true)}
      onClick={() => {
        onActivate(row);
      }}
    >
      <span className="flex h-4 min-w-0 items-center text-caption-sm" data-testid="row-line-1">
        <DraftPlaceLabel draftId={row.draftId} />
        <span className="relative ml-auto flex h-4 shrink-0 items-center pl-1.5">
          <button
            type="button"
            tabIndex={cursor ? 0 : -1}
            aria-label="Discard draft"
            className="pointer-events-none flex h-5 shrink-0 items-center gap-[3px] rounded-sm px-1 text-caption-sm font-medium text-cf-icon-muted opacity-0 outline-none group-hover/row:pointer-events-auto group-hover/row:opacity-100 hover:text-cf-error-text focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-cf-focus"
            data-testid="row-discard-draft"
            onClick={(e) => {
              e.stopPropagation();
              void discardDraft(row.draftId);
            }}
          >
            <X className="size-3 shrink-0" aria-hidden />
            Discard
          </button>
        </span>
      </span>
      <span className={cn("line-clamp-2 text-body break-words", row.label ? "font-medium text-inherit" : "text-cf-sidebar-muted-foreground italic")} data-testid="draft-label">
        {row.label || "Untitled draft"}
      </span>
      <span className="flex h-4 min-w-0 items-center gap-[3px] text-caption-sm text-cf-sidebar-muted-foreground" data-testid="row-line-3">
        <PencilLine className="size-3 shrink-0" aria-hidden data-testid="row-draft-mark" />
        <span className="truncate">Draft</span>
      </span>
    </div>
  );
});

const SCOPE_LOOK: Readonly<Record<NeedsScope, { icon: typeof Layers; label: string; next: NeedsScope; tip: string }>> = {
  all: { icon: Layers, label: "All spaces", next: "space", tip: "Show only this space" },
  space: { icon: Square, label: "This space", next: "all", tip: "Show all spaces" },
};

/**
 * The Needs you header's one scope button: it names the scope in force (every space, or this
 * one) and switches it (settings.set sidebar.needs_scope, a global setting). Small enough for
 * the header's line at the sidebar's narrowest width.
 */
export function NeedsScopeToggle() {
  const scope = useNeedsScope();
  const look = SCOPE_LOOK[scope];
  const Icon = look.icon;
  return (
    <Tip label={look.tip} side="bottom">
      <button
        type="button"
        className="flex h-5 shrink-0 items-center gap-1 rounded-full border border-cf-divider px-2 text-caption-sm whitespace-nowrap text-cf-sidebar-muted-foreground outline-none hover:bg-cf-sidebar-row-hover hover:text-cf-sidebar-foreground focus-visible:ring-1 focus-visible:ring-cf-focus"
        data-testid="needs-scope"
        data-scope={scope}
        onMouseDown={(e) => {
          e.preventDefault();
        }}
        onClick={() => {
          void runCommandForResult("settings.set", { key: NEEDS_SCOPE_KEY, value: look.next }, { quiet: true });
        }}
      >
        <Icon className="size-3 shrink-0" aria-hidden />
        {look.label}
      </button>
    </Tip>
  );
}

/**
 * Needs you's and Active's header: the footers' (SectionHeaderBar), label on the left, count and
 * chevron on the right, the whole bar collapsing the section. Both counts are always there, Needs
 * you's at 0 too (its header stays while another space has an ask, for its scope button). Needs
 * you's has the scope button just before its count, a click of its own.
 */
export function MainHeaderView({ row }: { row: MainHeaderRow }) {
  const needs = row.section === "needs";
  return (
    <div id={`row-${row.key}`} role="presentation" data-row-kind="header" data-row-key={row.key} data-section={row.section} className="flex h-full items-end select-none">
      <SectionHeaderBar
        section={row.section}
        label={row.label}
        count={row.count}
        collapsed={row.collapsed}
        onToggle={needs ? toggleNeedsCollapsed : toggleActiveCollapsed}
        aside={needs ? <NeedsScopeToggle /> : undefined}
      />
    </div>
  );
}

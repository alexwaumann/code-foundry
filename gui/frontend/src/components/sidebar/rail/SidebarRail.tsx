import { useEffect, useRef } from "react";
import { Folders, GitPullRequest, Plus, Search, type LucideIcon } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { CommandButton } from "@/components/command/CommandButton";
import { EmberLine, EmberRowMenu } from "@/components/ember/EmberRow";
import { useEmberSelected } from "@/components/ember/useEmberSelected";
import { EmberPlace } from "@/components/ember/place/EmberPlace";
import { DaemonStatus } from "@/components/status/DaemonStatus";
import { UpdateTile } from "@/components/update/UpdateIndicator";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Tip } from "@/components/ui/tooltip";
import { startCommandNamed } from "@/keys/bindings";
import { formatChord } from "@/keys/chord";
import type { ShellRow } from "@/lib/shellSections";
import { searchRow } from "@/lib/searchActivity";
import type { HeaderRow, FooterSection, Row } from "@/lib/tree";
import { cn } from "@/lib/utils";
import { holdEmberBoard, useFlameState, useShownEmberThreadId } from "@/stores/ember";
import { EMBER_ROW_KEY, openEmber } from "@/stores/emberPanel";
import { useCommandChord } from "@/stores/commands";
import { useSearchActivityStore } from "@/stores/searchActivity";
import { isProjectsView, useUiStore } from "@/stores/ui";
import { MENU_HOVER, MENU_PRESS } from "../menuLook";
import { PaletteButton, SettingsButton, UsageButton } from "../SidebarStatus";
import { useSidebarDashboard } from "../useLinkedPrs";
import { pullRequestsTip, useNeedsReviewCount } from "../useNeedsReviewCount";
import { useShellListRows } from "../shell/listRows";
import { useJumpDigits } from "../jumpHints";
import { ThreadListbox } from "../shell/ThreadListbox";
import { RailGroup, type RailScrollTo } from "./RailGroup";
import { RAIL_NEEDS_MAX, RAIL_WIDTH, railSeparatorsBefore, railTileClass, type RailGroupName } from "./railLook";
import { RailArchived, RailSnoozed, RailWorking } from "./RailSections";

/**
 * The collapsed sidebar: a 40px rail of icons that keeps the sidebar's whole feature set
 * (docs/notes/sidebar-rail.md). Top to bottom: New thread, Pull Requests, Projects and search in a small pane, Ember's
 * flame, Needs you (at most four icons tall, then it scrolls), Active (the height left, scrolls),
 * then pinned to the bottom Working, Snoozed and Archived (each a card of its rows on hover), a
 * pending update's tile, and the footer's palette, usage and settings buttons and the daemon's dot.
 * A hairline separates two groups only when both show (railSeparatorsBefore). Each row's icon
 * behaves as its expanded row does; no section headers, no scope toggle (the rail lists by the
 * scope in force), no resize handle.
 */
export function SidebarRail() {
  useSidebarDashboard();
  return (
    <aside className="relative flex shrink-0 flex-col bg-cf-sidebar" style={{ width: RAIL_WIDTH }} data-testid="sidebar-rail">
      <div className="flex min-h-0 flex-1 flex-col items-center pl-shell" data-testid="sidebar-rail-body">
        <RailMenu />
        <RailEmber />
        <RailList />
      </div>
    </aside>
  );
}

/** A 16px wide hairline in the divider colour between two of the rail's groups. */
function RailSeparator() {
  return <div className="my-1.5 h-px w-4 shrink-0 bg-cf-divider" role="separator" data-testid="rail-separator" />;
}

/** The footer's buttons on the rail: the 26px target around their own 14px glyph (the expanded footer's, as the sketch has them). */
const RAIL_BUTTON = "h-[26px] w-7 rounded-md";

/**
 * The menu pane's buttons, the expanded pane's look (surface, divider border, pane radius): New
 * thread, Pull Requests, Projects, then search, the expanded rows' order. Each answers the pointer
 * as the expanded rows do (menuLook: selected-strength hover, the muted glyph brightening, a
 * stronger press), and its tooltip names it and, in plain text after the name, the key its
 * command is bound to (docs/notes/sidebar-new-thread-hover.md). The page buttons carry no count
 * (no icon on the rail does); Pull Requests' tooltip says it (docs/notes/sidebar-page-rows.md).
 */
function RailMenu() {
  const composing = useUiStore((s) => s.selection.kind === "compose");
  const onPrs = useUiStore((s) => s.selection.kind === "view" && s.selection.name === "pullrequests");
  const onProjects = useUiStore((s) => isProjectsView(s.selection));
  const toReview = useNeedsReviewCount();
  return (
    <div className="mb-1.5 flex w-7 shrink-0 flex-col items-center rounded-pane border border-cf-divider bg-cf-surface p-px [--wails-draggable:no-drag]" data-testid="rail-menu">
      {/* New thread: the expanded row's command (thread.new), selected while the new-thread composer shows. */}
      <RailCommand command="thread.new" icon={Plus} current={composing} testId="rail-new-thread" />
      <RailCommand command="view.pullrequests" icon={GitPullRequest} tooltip={pullRequestsTip(toReview)} current={onPrs} testId="rail-pullrequests" />
      <RailCommand command="view.projects" icon={Folders} tooltip="Projects" current={onProjects} testId="rail-projects" />
      <RailSearch />
    </div>
  );
}

/** One of the menu pane's command buttons: icon only, so its tooltip names it (the command's title unless `tooltip`), then its bound key. */
function RailCommand({ command, icon, tooltip, current, testId }: { command: string; icon: LucideIcon; tooltip?: string; current: boolean; testId: string }) {
  return (
    <CommandButton
      command={command}
      icon={icon}
      tooltip={tooltip}
      withKey
      tooltipSide="right"
      whenUnavailable="disable"
      current={current}
      className={cn("h-7 w-full rounded-lg hover:text-cf-sidebar-foreground [&_svg]:size-4", current ? "bg-cf-sidebar-row-selected text-cf-sidebar-foreground" : "text-cf-icon-muted", MENU_HOVER, MENU_PRESS)}
      data-testid={testId}
    />
  );
}

/**
 * Search: the normal thread find (search.open). While an agent search has something to say (the
 * expanded menu's search row, SearchNav), a dot marks it, the tooltip says what the row says (no
 * key: it names that search, not the command), and a click opens that search.
 */
function RailSearch() {
  const dialogOpen = useUiStore((s) => s.palette.open && s.palette.page === "search");
  const row = useSearchActivityStore(useShallow((s) => searchRow(s.activity)));
  const active = dialogOpen ? null : row;
  const label = active ? active.label : "Search Threads";
  const chord = useCommandChord("search.open");
  return (
    <Tip label={!active && chord ? `${label} ${formatChord(chord)}` : label} side="right">
      <button
        type="button"
        tabIndex={-1}
        aria-label={label}
        className={cn("relative flex h-7 w-full items-center justify-center rounded-lg text-cf-icon-muted outline-none hover:text-cf-sidebar-foreground", MENU_HOVER, MENU_PRESS)}
        data-testid="rail-search"
        data-state={active?.kind}
        onMouseDown={(e) => {
          e.preventDefault();
        }}
        onClick={() => {
          startCommandNamed("search.open", active ? { id: active.id } : undefined);
        }}
      >
        <Search className="size-4 shrink-0" aria-hidden />
        {active && <span className={cn("absolute top-1 right-1 size-1.5 rounded-full", active.kind === "failed" ? "bg-cf-error" : active.count > 0 ? "bg-cf-warning" : "bg-cf-info")} aria-hidden data-testid="rail-search-mark" />}
      </button>
    </Tip>
  );
}

/** Ember's flame alone, while Ember's row would show: the row's click and menu; its name and line in the tooltip. Its separator is the list's (RailList). */
function RailEmber() {
  const threadId = useShownEmberThreadId();
  if (!threadId) return null;
  return <RailEmberShown threadId={threadId} />;
}

function RailEmberShown({ threadId }: { threadId: string }) {
  useEffect(() => holdEmberBoard(), []);
  const flame = useFlameState(threadId);
  const selected = useEmberSelected(threadId);
  const cursor = useUiStore((s) => s.cursorKey === EMBER_ROW_KEY);
  return (
    <ContextMenu modal={false}>
      <Tip
        side="right"
        label={
          <span className="flex flex-col">
            <span className="font-semibold">Ember</span>
            <EmberLine threadId={threadId} />
          </span>
        }
      >
        <ContextMenuTrigger asChild>
          <div
            id={`row-${EMBER_ROW_KEY}`}
            role="option"
            aria-selected={selected}
            aria-label="Ember"
            data-testid="rail-ember"
            data-cursor={cursor || undefined}
            data-flame={flame}
            className={cn(
              railTileClass(selected, false),
              "[--wails-draggable:no-drag]",
              // The keyboard cursor while the rail's list has focus (its arrows reach this icon).
              cursor && "[[data-testid=sidebar-rail-body]:has([data-testid=rail-list]:focus)_&]:ring-1 [[data-testid=sidebar-rail-body]:has([data-testid=rail-list]:focus)_&]:ring-cf-focus [[data-testid=sidebar-rail-body]:has([data-testid=rail-list]:focus)_&]:ring-inset",
            )}
            onClick={() => {
              useUiStore.getState().setCursor(null);
              openEmber(threadId);
            }}
          >
            <EmberPlace name="rail" size="rail" state={flame} />
          </div>
        </ContextMenuTrigger>
      </Tip>
      <EmberRowMenu threadId={threadId} />
    </ContextMenu>
  );
}

/** Needs you's rows and Active's (drafts and threads), as the expanded list orders them. */
function splitMain(main: readonly ShellRow[]): { needs: ShellRow[]; active: ShellRow[] } {
  const needs: ShellRow[] = [];
  const active: ShellRow[] = [];
  for (const r of main) {
    if (r.kind === "header") continue;
    if (r.section === "needs") needs.push(r);
    else active.push(r);
  }
  return { needs, active };
}

/**
 * The rail's list and footer: Needs you and Active in the expanded list's listbox behaviour
 * (ThreadListbox: keys, cursor, click, context menu), each group scrolling on its own; then the
 * bottom of the rail. It places every separator under the menu pane, the one after Ember's flame
 * too, since only it knows which groups show.
 */
function RailList() {
  const { rows, main, headers, footers } = useShellListRows({ expandAll: true });
  const { needs, active } = splitMain(main);
  // While cmd is held: the number cmd+1..9 selects, on the icons they reach (the rail's order).
  const jumps = useJumpDigits(rows, true);
  const ember = useShownEmberThreadId() !== "";
  const separators = railSeparatorsBefore({
    ember,
    needs: needs.length > 0,
    active: active.length > 0,
    sections: headers.working !== null || headers.snoozed !== null || headers.archived !== null,
    bottom: true,
  });
  const keyRows = [...needs, ...active];
  const scrollNeeds = useRef<RailScrollTo>(null);
  const scrollActive = useRef<RailScrollTo>(null);
  const scrollToRow = (row: ShellRow) => {
    const inNeeds = needs.indexOf(row);
    if (inNeeds >= 0) scrollNeeds.current?.(inNeeds);
    else scrollActive.current?.(active.indexOf(row));
  };
  return (
    <>
      <ThreadListbox rows={keyRows} scrollToRow={scrollToRow} testId="rail-list" className="w-full items-center">
        {({ selectedKey, cursorKey, activate }) => (
          <>
            {needs.length > 0 && (
              <>
                {separators.needs && <RailSeparator />}
                <RailGroup rows={needs} selectedKey={selectedKey} cursorKey={cursorKey} jumps={jumps} onActivate={activate} scrollTo={scrollNeeds} maxIcons={RAIL_NEEDS_MAX} testId="rail-needs" />
              </>
            )}
            {active.length > 0 && (
              <>
                {separators.active && <RailSeparator />}
                <RailGroup rows={active} selectedKey={selectedKey} cursorKey={cursorKey} jumps={jumps} onActivate={activate} scrollTo={scrollActive} testId="rail-active" />
              </>
            )}
          </>
        )}
      </ThreadListbox>
      <RailFooter headers={headers} footers={footers} separators={separators} />
    </>
  );
}

/**
 * Working, Snoozed and Archived (each while the expanded sidebar shows it), then a pending update's
 * tile, the footer's buttons and the daemon's dot; a separator before either where the list says.
 */
function RailFooter({ headers, footers, separators }: { headers: Readonly<Record<FooterSection, HeaderRow | null>>; footers: Readonly<Record<FooterSection, Row[]>>; separators: Readonly<Record<RailGroupName, boolean>> }) {
  const { working, snoozed, archived } = headers;
  return (
    <div className="flex w-full shrink-0 flex-col items-center pb-2" data-testid="rail-footer">
      {(working || snoozed || archived) && (
        <>
          {separators.sections && <RailSeparator />}
          {working && <RailWorking header={working} rows={footers.working} />}
          {snoozed && <RailSnoozed header={snoozed} rows={footers.snoozed} />}
          {archived && <RailArchived header={archived} rows={footers.archived} />}
        </>
      )}
      {separators.bottom && <RailSeparator />}
      <UpdateTile />
      <PaletteButton className={RAIL_BUTTON} tooltipSide="right" />
      <UsageButton className={RAIL_BUTTON} tooltipSide="right" />
      <SettingsButton className={RAIL_BUTTON} tooltipSide="right" />
      <span className="flex h-[18px] w-7 shrink-0 items-center justify-center text-caption-sm">
        <DaemonStatus dotOnly />
      </span>
    </div>
  );
}

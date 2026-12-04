import type { ReactNode } from "react";
import { Folders, GitPullRequest, Plus, type LucideIcon } from "lucide-react";
import { CommandButton } from "@/components/command/CommandButton";
import { SearchNav } from "@/components/search/SearchNav";
import { formatChord } from "@/keys/chord";
import { cn } from "@/lib/utils";
import { useCommandChord } from "@/stores/commands";
import { isProjectsView, useUiStore } from "@/stores/ui";
import { MENU_HOVER, MENU_PRESS } from "./menuLook";
import { toReview, useNeedsReviewCount } from "./useNeedsReviewCount";

/**
 * One row of the sidebar's menu: a command's button drawn as a row, a muted 16px glyph, the row's
 * text role, and the selected colour while its page shows (`current`, also aria-current="page").
 * It answers the pointer as a button (menuLook: hover at the selected strength, the glyph
 * brightening, a stronger press) and names its key at the right end in plain text, the command's
 * own binding, so a rebind follows and an unbound command shows none. `count`, when above zero,
 * sits at the right end too, after the key, muted with tabular numbers. A click runs exactly what
 * the palette runs. docs/notes/sidebar-new-thread-row.md, docs/notes/sidebar-new-thread-hover.md,
 * docs/notes/sidebar-page-rows.md.
 */
function MenuRow({ command, icon: Icon, label, current, count = 0, countLabel, spaced = false, testId }: { command: string; icon: LucideIcon; label: string; current: boolean; count?: number; countLabel?: (n: number) => string; spaced?: boolean; testId: string }) {
  const chord = useCommandChord(command);
  return (
    <CommandButton
      command={command}
      variant="ghost"
      whenUnavailable="disable"
      current={current}
      className={cn(
        "group/row h-7 w-full shrink-0 justify-start gap-2 px-2 text-body-sm font-normal text-cf-sidebar-foreground hover:text-cf-sidebar-foreground has-[>svg]:px-2 [--wails-draggable:no-drag]",
        // The rows under the first are 2px apart, as the search row is.
        spaced && "mt-0.5",
        current ? "bg-cf-sidebar-row-selected" : "",
        MENU_HOVER,
        MENU_PRESS,
      )}
      data-testid={testId}
    >
      <Icon aria-hidden className={cn("size-4 shrink-0 group-hover/row:text-cf-sidebar-foreground", current ? "text-cf-sidebar-foreground" : "text-cf-icon-muted")} />
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      {chord && <RowEnd testId={`${testId}-key`}>{formatChord(chord)}</RowEnd>}
      {count > 0 && (
        <>
          <RowEnd testId={`${testId}-count`} className="tabular-nums">
            {count}
          </RowEnd>
          {/* The bare number is for the eye; a screen reader hears what it counts ("Pull Requests, 3 to review"; a leading space would be trimmed from the name). */}
          {countLabel && <span className="sr-only">{`, ${countLabel(count)}`}</span>}
        </>
      )}
    </CommandButton>
  );
}

/** Plain muted text at a row's right end (its key, a count): never a chip or a pill. */
function RowEnd({ testId, className, children }: { testId: string; className?: string; children: ReactNode }) {
  return (
    <span aria-hidden className={cn("shrink-0 text-caption-sm text-cf-sidebar-muted-foreground/70 group-hover/row:text-cf-sidebar-muted-foreground", className)} data-testid={testId}>
      {children}
    </span>
  );
}

/** New thread (thread.new), current while the new-thread composer shows. Runs the project picker, as the palette does. */
export function SidebarNewThread() {
  const current = useUiStore((s) => s.selection.kind === "compose");
  return <MenuRow command="thread.new" icon={Plus} label="New thread" current={current} testId="sidebar-new-thread" />;
}

/** Pull Requests (view.pullrequests), current while the focused tab is the page; the count of pull requests that need the viewer's review. */
export function SidebarPullRequests() {
  const current = useUiStore((s) => s.selection.kind === "view" && s.selection.name === "pullrequests");
  const count = useNeedsReviewCount();
  return <MenuRow command="view.pullrequests" icon={GitPullRequest} label="Pull Requests" current={current} count={count} countLabel={toReview} spaced testId="nav-pullrequests" />;
}

/** Projects (view.projects), current while the focused tab is one of its pages (the index, a project's, a workspace's). */
export function SidebarProjects() {
  const current = useUiStore((s) => isProjectsView(s.selection));
  return <MenuRow command="view.projects" icon={Folders} label="Projects" current={current} spaced testId="nav-projects" />;
}

/**
 * The menu pane at the top of the sidebar: New thread, Pull Requests, Projects and, while an agent
 * search has something to say, its row. Pull Requests and Projects are tabs; their rows run the
 * same commands as the palette and a pane's "+", which focus the page's tab in the current space or
 * open it where the command places it (docs/notes/sidebar-page-rows.md). The pane is drawn like
 * the content pane beside it (surface fill, divider border, pane radius), so the app's pages read
 * apart from the thread list below. It runs from the body's left gutter to the sidebar's edge, a
 * shell gap from the window and from the content pane. The rows keep rounded-md: 4px inside a 12px
 * corner wants 8, which the radius scale does not have. 8px below it (mb-2) comes Ember's row when
 * it shows, then the thread list, whose 4px paddingStart sits above its first row.
 * docs/notes/sidebar-menu-pane.md.
 */
export function SidebarMenu() {
  return (
    <div className="mb-2 flex shrink-0 flex-col rounded-pane border border-cf-divider bg-cf-surface p-1 [--wails-draggable:no-drag]" data-testid="sidebar-menu">
      <SidebarNewThread />
      <nav className="flex shrink-0 flex-col" aria-label="Pages">
        <SidebarPullRequests />
        <SidebarProjects />
        <SearchNav />
      </nav>
    </div>
  );
}

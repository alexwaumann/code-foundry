# Sidebar: Pull Requests and Projects rows

> Since the shell rework the Pull Requests and Projects pages were tabs reachable only from
> the command palette and a pane's "+" (`shell-16-sidebar.md` removed their rows). A user
> wanted labelled entry points back. Agreed with the user: two rows in the sidebar's menu
> pane and two icons on the rail, running the pages' existing commands. GUI only; no daemon,
> proto or command change.

## What it is

* **Expanded** (`components/sidebar/SidebarMenu.tsx`): New thread, Pull Requests, Projects,
  then the agent search row when it shows. The three rows are one component (`MenuRow`):
  a `CommandButton` drawn as a 28px row, `text-body-sm`, a muted 16px glyph that brightens
  on hover, `menuLook`'s hover and press, the selected fill and `aria-current="page"` while
  its page is the focused tab. Icons are the pane "+" menu's: `GitPullRequest`, `Folders`.
  The page rows sit 2px under the row above (`mt-0.5`), as the search row does.
* **Rail** (`components/sidebar/rail/SidebarRail.tsx`, `RailMenu`): the same four in the same
  order. The command buttons share `RailCommand`. Icon only, so each has a tooltip with its
  name ("Pull Requests", "Projects", not the commands' "Show ..." titles) and a bound key.
* **Click** runs `view.pullrequests` / `view.projects` with no args through
  `startCommandNamed`, exactly as the palette does. The daemon focuses the page's tab when
  the current space has one, else opens it by the page-tab placement rules. No new rules.
* **Current**: Pull Requests while `selection` is `{ kind: "view", name: "pullrequests" }`,
  Projects for any Projects page (`isProjectsView`: the index, a project's, a workspace's).
  The selection mirrors the focused tab (`stores/selectionBridge.ts`), so the row follows
  focus.

## Where the tab opens, per "Threads open as"

The daemon's existing rules (`threads-open-as-1-rules.md`, "A model or the '+' opening a
linked surface", and `tabs.open`), checked on a dev daemon from the GUI:

* **Any setting, the page already open in this space**: its tab is focused where it is. A
  second click does nothing more.
* **Tabs**: a new tab in the focused pane (smart placement).
* **Panes** and **Single**: thread panes take only threads and composers, so the page goes to
  the pane of other tabs used most recently, else a new pane on the right of the layout. Pull
  Requests then Projects end up as two tabs of one pane beside the thread.

## Decisions

* **The count is the page's "Needs your review" count** (`needsReviewCount` in
  `components/prs/reviewQueue.ts`, `useNeedsReviewCount` in
  `components/sidebar/useNeedsReviewCount.ts`): pull requests a review is requested on (by
  name or via a team), plus ones the viewer reviewed whose review went stale (new commits,
  dismissed). That is the number at the top of the page the row opens, so the two never
  disagree. The old row's pill counted the same thing. It is read from the dashboard the
  sidebar already watches (`useSidebarDashboard`); no new read and no polling.
* **The count is plain text** in the key's slot: `text-caption-sm`, the sidebar's muted
  foreground at 70% (full muted on hover), `tabular-nums`. No pill, no warning colour. Hidden
  at 0 and before the dashboard loads.
* **A screen reader hears the count**: the number is `aria-hidden` and a `sr-only` ", 3 to
  review" follows the label. A leading space in that span would be trimmed from the
  accessible name ("Pull Requests· 3"), hence the comma.
* **On the rail, no number** (rail icons carry no counts, `sidebar-rail.md`). The tooltip says
  it: "Pull Requests · 3 to review"; the icon's `aria-label` is the same text.
* **Keys**: neither command has a default chord. A row shows its command's own first binding
  when the user binds one (as New thread does); with a count too, the key comes first and the
  count ends the row. The rail tooltip puts the key after the name (and after the count).
* **New thread now uses the same `MenuRow`**, so the three cannot drift. Its look and test ids
  are unchanged (`group/new` became `group/row`).

## Gotchas

* The rail test "a selected thread in none" focused a Pull Requests tab to have no thread
  selected; the Pull Requests icon is now the one selected thing there, and the test says so.
* The rail is two icons taller (56px). Needs you keeps its four-icon cap; Active takes what is
  left, as before.

## Verification

* vitest: `SidebarMenu.test.tsx` (order, the command each row runs, current per page and live,
  count shown, hidden, following the dashboard, keys) and `rail/SidebarRail.test.tsx` (order,
  tooltips with and without a count, a bound key, the command, current).
* SHOTS-only e2e `e2e/sidebar-page-rows.spec.ts` for the PR's screenshots.
* Live: `make drive DAEMON=dev` (a real dev daemon), the rows clicked in the browser and the
  layout read with `layout show` under each setting, from a space holding one composer pane:
  Tabs put Pull Requests then Projects as tabs in the composer's pane, and a second click on
  Pull Requests focused its tab; Panes and Single opened a new pane on the right for Pull
  Requests and put Projects in it. Switching the setting to Panes with both pages open in the
  composer's pane moved them into their own pane (the conversion), and the rows then focused
  them there. The row and the rail icon showed as current each time.
* Before and after shots: the same spec on the base commit (it skips what needs the rows).

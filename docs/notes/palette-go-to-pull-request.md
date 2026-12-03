# Go to Pull Request (pr.goto) and the cmd+K number jump

The second page agreed with a user from the interactive sketch (Go to Thread / Go to Pull
Request / cmd+K then a number), on the shell Go to Thread built
(`docs/notes/palette-go-to-thread.md`), over the one list of known pull requests
(`docs/notes/known-pull-requests.md`).

## What landed

| Path | What |
|---|---|
| `internal/command/commands_view_pr_goto.go` | `pr.goto`, "Go to Pull Request", View, no chord, always available, left out of the agents' index (`NoIndex`); a ShowView intent (`ViewPullRequestGoto`) |
| `gui/frontend/src/lib/gotoPullRequest.ts` | pure: `prGotoQuery`, `gotoPullRequests` (filter and order), `prRowStatus` (the row's status words), `repoLabels`, `rankShape` |
| `gui/frontend/src/stores/gotoPullRequest.ts` | `presentGotoPullRequest`, `openGotoPullRequest` (Enter), `jumpsToPullRequests` (the cmd+K rule), `usePrStatusViewer` |
| `gui/frontend/src/stores/ui.ts` | `PalettePage` "pullrequests", `openPullRequestsPalette`, `jumpToPullRequests`, `backToCommands`, `palette.fromCommands` |
| `gui/frontend/src/components/palette/GotoPullRequest.tsx` | the page |
| `gui/frontend/src/components/palette/GotoList.tsx` | the shell gains `lead` (a chip in place of the search icon), `back` (Backspace on the empty field, and its footer hint), `onScreen` (the rows on screen) and the caret after an initial query |
| `gui/frontend/src/components/palette/CommandPalette.tsx` | the page, and the jump from the command list |

## Decisions

- **Rows.** Every pull request `useKnownPullRequests(true)` lists while the page is open (it
  holds the dashboard watch and the project-wide lease itself). No second list. A row is
  `PrStateIcon` (prStateLook, the Pull Requests page's), `#N` muted, the title with the
  match emphasized (the accent run, `nameMatch` as Go to Thread), and on the right the
  repository then the status.
- **Status words** come from the Pull Requests page: a merged one "Merged 2h ago" (PR_AGE),
  a closed one "Closed"; an open one the viewer wrote gets `authoredStatus` ("Ready to
  merge", "CI failing", "Changes requested", "Draft", "Awaiting review · 2", ...); one in the
  dashboard's review-requested list "Review requested"; anyone else's `otherStatus`
  ("Approved", "Mergeable", "Draft", ...). Unread or partial rows, and an unknown state, show
  the repository alone: the poll's fingerprint has no checks, reviews or merge state.
  Differences from the sketch's words: "CI failing" not "Checks failing" (the page's word),
  and "Review requested" is the page's "Needs your review" / "Requested" said in two words,
  as the sketch did, because a lone "Requested" means nothing outside that section.
- **Repository** is its name (`repoName`, the page's narrow column), or the whole slug when
  two listed repositories share a name.
- **Order.** Nothing typed: open (latest update first), merged (latest merge first), then
  closed and unknown. Typed: `prScore` (number exact 6, number prefix 5, title prefix 4,
  word 3, inside 2), then open first, then latest update; ties the higher number, then the
  repository. A leading `#` is ignored. An untitled row matches by number only.
- **Re-ranking.** The list is ranked again only when `rankShape` changes: a pull request
  comes or goes, gains its title or changes state. Never on an update time alone, which
  every poll moves. Rows read their pull request live (title, icon, status), so a merge
  shows at once; it also re-ranks then, which is rare enough not to fight the arrow keys.
- **Untitled rows.** `useReadUntitled` runs over the rows on screen only: `GotoList`'s
  `onScreen` hands the page the virtualizer's visible range (no overscan), and the page
  renders a null component calling the hook with those rows. The hook's effect is keyed on
  the untitled keys, so as reads land (2 at a time, 8 a minute) the next ones go.
- **Enter / click**: `closeQuietly` then `openPullRequestInPanel({ slug, number })`, as a
  row of the Pull Requests page opens one; the tab takes the keyboard.

## The cmd+K jump

- In the command list (not an argument prompt), a change from the empty field whose text
  starts with `#`, or with a digit that `rankCommands` matches to no command, calls
  `jumpToPullRequests(text)`: the palette's page becomes "pullrequests" with that query and
  `fromCommands`, keeping `returnTo` and the context. No command's title, name or category
  holds a digit today; the check runs anyway, so a plugin command "Focus Pane 9" keeps the
  commands. While the command list is still loading nothing matches, so a digit jumps.
- Jumped, the field shows a "Go to Pull Request" chip (the argument prompt's chip style) in
  place of the search icon, and the footer adds "⌫ back to commands". Backspace on the empty
  field calls `backToCommands` (the command list, empty, with the same context). Opened by
  `pr.goto` there is no chip and no way back.
- **Keystrokes and caret.** The field is a new element after the switch (the command list's
  is cmdk's). The switch is a discrete-event update React commits before the next key
  arrives, and the new field is autofocused, so nothing is lost (the e2e test types `#14`
  with no delay). A layout effect puts the caret after the initial query, so the next key
  adds to it whatever selection the engine gives a focused input.
- **Input methods.** While composing, the field is never swapped: a change during a
  composition does not jump; `compositionend` checks the committed text if the composition
  began on the empty field. Full-width digits from an IME are not `\d` and do not jump.
- The command list's placeholder stays "Type a command…". It briefly said "Type a
  command, or a pull request number…" (the sketch's); a user asked for the plain one back.

## Gotchas

- Listed in the agents' command index, `pr.goto` put the guide 14 bytes over its budget
  (`internal/skills` TestBudgets). It is a GUI picker like `thread.move.open`: `NoIndex`,
  with its reason in `index_test.go`. `code-foundry pr goto` and `help` still have it.

- cmdk scrolls its highlight into view; the component test stubs `scrollIntoView`.
- The component test's virtualizer mock returns `range` so the on-screen rule can be tested;
  a linked pull request added before the dashboard loads is row 0, on screen, and read.
- An e2e step that presses Escape then cmd+K and types at once can lose the keys to the
  closing dialog; wait for the field to have the keyboard first (not this page's doing).

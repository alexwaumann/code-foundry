# Composer keys and pickers (fuzz pass, group I)

Four findings from a fuzz pass of the composer's keyboard and pickers, fixed in one PR.

## I4: Tab from the thread composer skipped its controls

WebKit on macOS skips buttons on Tab unless "Keyboard navigation" is on, so Tab from a
thread's prompt left the composer entirely. The New thread composer already worked around it
with `cycleStops` (then private to `components/compose/Composer.tsx`); the thread composer
never wired it. Now `cycleStops` lives in its own module (`components/compose/cycleStops.ts`:
lint's only-export-components forbids exporting a function from Composer.tsx, which would
break its fast refresh) and is set on the thread composer's card, and Attach, Cancel
(setup), Interrupt, Send and the mic carry `data-compose-stop` (the pickers, the Compact chip
and the editor already did). `cycleStops` also skips an `aria-disabled="true"` stop: the
editor is read-only while a send is out or the transcript is gone, and must not hold Tab.

Gotcha: jsdom has no `isContentEditable`, so ThreadComposer's capture handler (which reads it)
never runs in a unit test unless the test defines it on the editor.

## I1: a digit in the empty editor answered a docked permission

Typing "1. run the tests" into the empty editor while a force-push permission was docked
allowed it on the first keystroke. Decision: the editor's digits no longer answer a
**permission**; a question still takes the empty editor's digits and Enter (a digit there only
moves the pick, Enter is a second deliberate key). `promptKey` returns null for
`from: "editor"` on a permission. The permission still registers `keysRef` while it is the
oldest, so an editor digit cannot fall through to a question docked behind it.

Each docked prompt's root is now a composer Tab stop: Shift+Tab from the editor lands on the
nearest prompt (its amber focus edge shows it), where 1/2/3 answer and Escape returns. The
Needs you popup is unchanged (it focuses the prompt, so one key still answers there), and so
is the one-line AskStrip (it never took editor keys). No time guard (it would not stop the
repro) and no change to the key hints.

## I3: the `#` card's hints said Enter inserts while Enter sent

The rule stays ("Enter on the `#` card picks only on intent",
docs/notes/composer-thread-pr-tags.md); only the hints were wrong. `Completion.enterRow` is
the row Enter inserts, from the same helper (`enterRowOf`) that `onKey`'s Enter branch uses,
so the hint and the key cannot drift. The highlighted row shows ⏎ when it is that row and ⇥
otherwise; the footer drops ⏎ when Enter inserts nothing. `/` and `@` look as before.

## I2: `@` + Enter picked a thread that merely contained the query

The Threads group always led, so `@read` + Enter inserted "Write thread docs" over README.md.
`mentionGroups` (`lib/tagCandidates.ts`) now puts the files first when the best thread only
contains the query (`threadScore` < `THREAD_STRONG_MATCH`, 3: a word start). Threads still
lead for an empty query, with no file rows, or for a word-start match (`@res` → "Fix resize
race" above resize.md, the recorded design). `threadScore` itself is unchanged (Go to Thread
uses it).

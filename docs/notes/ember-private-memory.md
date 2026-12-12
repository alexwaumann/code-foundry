# Ember's private memory

Ember is one resident across projects and epochs. The project on a memory is a
label for that resident. The daemon never adds these entries to app memory or to a
worker's prompt. Ember still sees shared preferences the user has set. Its own
rules handle remembering, including preferences, and require an explicit request
before changing shared memory. Normal threads keep their previous prompts.

## Commands

```sh
code-foundry ember memory list --json
code-foundry ember memory add 'Keep updates short' --kind personal --source 'You asked in chat'
code-foundry ember memory add 'Use Bun' --kind project --project Foundry
code-foundry ember memory edit <id> 'Use pnpm' --kind project --project Foundry
code-foundry ember memory forget <id>
```

`list` returns `{"entries":[...]}` in file order. Each write returns the entry,
including the removed one for `forget`. An entry has an opaque id, kind (personal,
project, working, historical), text, optional project, source and local date
(YYYY-MM-DD when known). Edit replaces kind, text and project. Omitting project
clears it. It retains the date and original source unless that attribution repeats
the replaced fact, in which case the source becomes "Edited in Ember".
The source on an add defaults
to who saved it. A supplied quote is an attribution from the caller. Text, project
and source are single lines of at most 4000, 250 and 1000 bytes respectively.

These commands and the existing `ember remember` accept the window, the user's
CLI and the resident's own CLI. They refuse other threads, pages and plugins.
As with user-only settings this uses the caller context the client reports.
It does not isolate local processes that have access to the user's files.

## One file, two kinds of authorship

Listing reads existing bullets in `residents/ember/MEMORY.md` without writing.
The stock introduction, headings and free prose stay as Markdown. Untagged
bullets include dated `ember remember` notes and consolidated facts. Their source
is the file and section. Familiar headings supply a kind, otherwise historical.
Ids follow the section and bullet content, including indented continuations.
Duplicate copies have separate ids. A rewrite can invalidate an id, so refresh
the list on a missing entry.

A new fact or the first edit of an ordinary bullet gives it a persistent id and
a Markdown comment containing its metadata. Use the returned id after an edit.
Text remains visible. An edit or deletion commits with one private, atomic file
replacement. No startup conversion or new database schema is needed.

Consolidation receives the ordinary Markdown, tasks and visible conversation.
The store puts saved bullets back from the latest file, including additions made
while the model ran, and preserves concurrent dated notes as before. An edit or
forget during the call invalidates its answer. The epoch still advances with the
corrected file, and the next attempt uses the last good consolidation cutoff.

Saved facts have their own 32 KiB allowance beside the 32 KiB summary. The seed
includes kind, project, date and text. Source quotes and ids stay out of this
block. A fresh session refreshes the prepared seed before its first message so
a change made while it waited takes effect. A running session can query the live
list. Edits and forgetting now screen automatic summaries and clear generated
consolidation logs. Original chat and already delivered context remain. See
[Ember recall](ember-recall.md) for matching limits and deliberate re-teaching.

## Verification

Go tests cover command permissions and JSON, legacy and saved entries, concurrent
changes during a paused consolidation, seed budgets and first-message delivery.
The mock exercises the registry in Vitest. A scratch daemon with the repository's
fake Claude exercised CLI changes, the actual first messages of two epochs, shared
memory isolation and restart with the same resident.

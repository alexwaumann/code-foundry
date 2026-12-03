# One list of known pull requests

Status: branch `fix/composer-pr-picker-shared-list`. A user typed `#` and a pull request
number in the composer and got nothing for a pull request the app plainly showed
elsewhere: as a thread's linked PR tag, or on the Pull Requests page. The `#` picker read
a narrower set than those views. Decisions agreed with the user, 2026-12-03.

## Why the picker missed pull requests

The picker (`usePrPool`, `prPool`, `docs/notes/composer-thread-pr-tags.md`) read:

* only the draft's own projects' repositories; a composer without a project had no `#`;
* only the viewer's four dashboard lists and branch lists already cached, not the
  project-wide lists (`projectOpen`, `projectMerged`) the Pull Requests page shows;
* no linked pull requests at all: a thread stores only slug, number and url, and the
  sidebar tag takes title and state from the detail cache and the summaries, which the
  picker never read. A linked PR that was closed, merged more than 7 days ago or not the
  viewer's showed as a tag but not under `#`;
* no `partial` rows.

## What landed

| Path | What |
|---|---|
| `gui/frontend/src/lib/knownPrs.ts` | pure: `prKey`, `betterRead` (complete over partial, then later `updatedAtMs`, a tie keeps the first), `bestRead`, `knownPullRequests` (each PR once, linked ones marked, a linked one nothing read kept with `pr: null`), `KnownPr` |
| `gui/frontend/src/stores/knownPrs.ts` | `useKnownPullRequests(watch)` → `{ list, loaded }`; `useKnownPullRequest(slug, number)` for one PR; `useReadUntitled(rows)` |
| `gui/frontend/src/lib/tagCandidates.ts` | `prCandidates(pool, query, own)` over `KnownPr`, own repositories first among equal matches; `prItems(rows, query)` names the repository when the rows span more than one |
| `gui/frontend/src/components/compose/useRefSources.ts` | `usePrSource` reads the shared list; `usePrPool` is gone |
| `gui/frontend/src/components/compose/useTagInfo.ts` | the tag's tooltip reads `useKnownPullRequest` |
| `Composer.tsx`, `thread/ThreadComposer.tsx` | `#` is a trigger without a project too |
| `gui/frontend/src/stores/prPrefetch.ts` | `prefetchPullRequest(key)`: the hover prefetch's read without the dwell, same caps |

## Decisions

* **One list, one hook, outside the composer.** `useKnownPullRequests` lives in
  `stores/`, so the Go to Pull Request page (next PR) imports it as the `#` card does. Its
  sources: the four dashboard lists, the project-wide lists, every cached branch list (not
  only watched ones: freshest-wins keeps a stale one from winning over a newer read), every
  cached detail, and every thread's linked pull requests (owned threads included). A pull
  request appears once; the freshest read wins. It returns `loaded` (the dashboard's first
  read settled, data or error) so a picker shows nothing until then.
* **Cheap when not watching.** With `watch` false every selector returns a constant and the
  hook returns an empty list: no watch, no lease, no work on store changes. The `#` source
  watches only while a `#` trigger is live. The thread links are selected as primitive
  strings, so a thread update that leaves its links alone re-renders nothing.
* **Project-wide lists: hold the lease while watching.** Watching takes `watchProjects()`
  (as the Pull Requests page does while mounted) before the dashboard watch, so the read the
  watch starts already renews the lease and there is one read, not two. The daemon's poll
  cadence is unchanged: the lease is the existing 10-minute one, renewed every 5 minutes
  while the window is visible. Typing `#` may start one `PollProjects` when the daemon's
  copy is older than the poll interval, exactly as opening the page does.
* **Frozen project lists when the lease is not held.** `useKnownPullRequest` (a tag's
  tooltip) does not take the lease (a sent bubble's chip would otherwise keep PollProjects
  alive with nobody looking) and counts the project lists only while some view holds it
  (`isProjectsWatched()`), the rule `useSeedRow` and `useLinkedPrs` follow: a list frozen at
  an earlier visit could name a merged pull request open. The picker always holds the lease,
  so for it the question does not arise. Right after the lease is taken, the first read
  returns the daemon's cached project lists, which may be a poll old until `PollProjects`
  lands; freshest-wins lets any newer read of the same PR win meanwhile.
* **Linked pull requests with no read.** They are listed (by number only: there is no title
  to match) with their repository: as the hint across repositories, else as the row's
  detail. While listed, `useReadUntitled` reads each one's detail once through
  `prefetchPullRequest`: the hover prefetch's budget (2 at a time, 8 a minute, a 60 s
  backoff after a failure, nothing while the poll is failing) and `readOnce`, so it is not
  kept alive and nothing is polled. The daemon answers from its copy when it has one; with
  none it fetches the pull request once. The row then gains its title and state from the
  detail cache, which is one of the list's sources, and keeps them for the session. Rows not
  listed are never read. A detail read is what the thread info card and the PR tag click
  already do for these pull requests; reading only the five listed rows keeps it small.
* **Partial rows are offered** when no complete read of the pull request exists: the poll's
  fingerprint carries number, repository, state and url, which is enough to tag it, and it
  matches by number. A complete read always wins over a partial one, even an older one,
  because the title is what the row shows. `useReadUntitled` reads a listed partial one's
  detail too. The sidebar tag (`findLinkedPr`) still ignores partial rows.
* **Scope and ranking.** Every repository. Matching is unchanged (number exact 6, prefix 5;
  title prefix 4, word 3, substring 2); among equal matches the draft's own repositories
  first, then open, then most recently updated, then the higher number. The repository is
  the row's hint when the listed rows span more than one repository (it used to follow the
  draft's project count). A composer with no project, new or a thread's, gets `#`.
* **Kept as they were:** `quietEmpty`, `prEnterPicks`, five rows, no card until loaded, the
  tag token and its projection.

## Gotchas

* `useShallow` over `Object.values(entries).flatMap(...)` compares the stores' own arrays and
  objects, so it is stable; a selector that maps thread links to new objects would not be.
* The new-thread composer's draft text survives a reload, so a drive that types `#10` after
  a reload may end up with `#10#10` (no trigger); clear the prompt first.
* In the mock, `thread-info?scenario=ws9` adds the acme projects, which sort before
  code-foundry in the project picker: `composeProject(page)` then opens `api`.

## Verified

* Vitest: `lib/knownPrs.test.ts` (dedupe, freshest wins, partial only without a complete
  read, linked-only rows), `lib/tagCandidates.test.ts` (own repositories first, linked rows
  by number, the hint across repositories, title-less rows),
  `components/compose/usePrSource.test.tsx` (the hook's sources: dashboard, project lists
  under the lease and its release, branch lists, details, linked PRs with their detail read
  once; the no-project composer; no card until loaded; not watching selects nothing).
* e2e `composer-prs.spec.ts`: the expected rows now include the project-wide lists, and one
  test types `#10` with a thread linking `acme/web#1088`: `#10` (ghostty-playground) and
  `#1088` (acme/web, its title read through the mock's detail) each name their repository.
* Drive (`make drive`, mock): a No project composer, `#10` listed `#10
  alexwaumann/ghostty-playground build: zig 0.16` and `#1088 acme/web Use refresh tokens`;
  `isProjectsWatched()` true while the card was open and false after; the detail store held
  only `acme/web#1088`; picking #1088 gave an open chip whose tooltip read "Use refresh
  tokens / acme/web#1088".

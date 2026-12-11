# GitHub notifications

The daemon posts to the bell from the GitHub data the gh store already polls, and withdraws each
card as soon as its condition is known to be gone. Built on the notification store
(`notifications-1-store.md`) and the PRs inbox's dashboard (`prs-inbox-1-daemon.md`,
`prs-inbox-2-gui.md`). No new request to GitHub, no migration, no new command (Open PR runs
`view.open.pr`; the review buttons run the pull request page's `pr.task review-request`).

## What landed

| File | Holds |
| --- | --- |
| `internal/daemon/github_notifications_rules.go` | the pure rules: dashboard + viewer + linked threads + review threads + projects → the cards to post, and `ghPlan.Withdraw(key)` for every other active card |
| `internal/daemon/github_notifications_review.go` | the review threads (`reviewThreads`), whether one took the push, and the review cards' buttons |
| `internal/store/thread/prlink_review_push.go` | a delivered `head_pushed` wake records the pushed head on the subscriber's review link |
| `internal/command/commands_prtask_noclone.go` | `pr.task --no-clone`: a review-request of a repository no project is a clone of starts a thread with no project |
| `internal/daemon/github_notifications.go` | the glue: gathers the input from the stores, evaluates on events, reconciles the notification store |
| `internal/daemon/plugin_notifications.go` | `github` in `hostSources`: no plugin may be named so, and the plugin sweep never takes its cards |
| `internal/store/gh` | `Dashboard.ReviewedListed`: how many the reviewed search returned before the requested ones were dropped |
| `gui/frontend/src/lib/notifications.ts` | `sourceLabel` shows "GitHub" for source `github` (a small registry of the app's own sources) |
| `gui/frontend/mock/notifications.ts` | `POST /__mock/notifications/github`: the four cards as the daemon words them (gp#14's review card names s-2, its review thread) |

## The four cards

Source `github`. Key `pr/<owner>/<name>#<number>/<kind>` (the repository lower case), so a change
updates the card in place. One card per pull request and kind.

| Kind (key suffix) | Posts when | Level | Time-sensitive |
| --- | --- | --- | --- |
| Review requested (`review-requested`) | the PR is in the viewer's review-requested list, open, not a draft | info | yes |
| Review again (`review-again`) | the PR is in the reviewed list and not the requested one, open, not a draft, and the viewer's latest review is not on the head (an empty commit counts) or was dismissed | info | yes |
| Changes requested on your PR (`changes-requested`) | the PR is in the authored list, open, and another reviewer's latest review is CHANGES_REQUESTED on the head commit | warning | no |
| Merge conflict on your PR (`conflict`) | the PR is in the authored list, open, and `mergeable` is CONFLICTING | warning | no |

"Review requested" and "Review again" are the inbox's rule (`reviewQueue.ts`) in Go
(`reviewAgain`): requested wins over reviewed; no review of the viewer's reads as "commented",
not stale; an unknown head never makes a review stale. The rule lived only in the frontend; it is
duplicated in Go, and the tables in `github_notifications_rules_test.go` pin the inbox's cases.
A PR is in exactly one of the two at a time: the one not posted is withdrawn.

### Review threads

A **review thread** of a PR is a thread that is not archived (a snoozed one counts) with a link to
the PR whose role is review (`pr.task review-request` made it, PR #1055). With several,
the one with the latest hand-off (`ReviewedAt`) is "the" review thread. A review thread **took the
push** when its recorded head (`ReviewHeadSHA`) is the PR's head now, case aside; an unknown head
on either side is not taken. Both review cards follow them:

| Review threads | Card | Buttons |
| --- | --- | --- |
| none | posted | Open PR, Review in new thread |
| some, none took the push | posted, names the latest (the thread link) | Open PR, Re-review in same thread |
| any took the push | not posted; an active one is withdrawn | |
| any took the push, and the card is "Review again" because the viewer's review was dismissed | posted, names the latest that took it | Open PR |

A review thread takes a push two ways: it is handed the review again (the card's button, the PR
page, `pr.task`), which records the head; or it subscribed itself to the PR's pushes
(`thread subscribe --pr … --until head_pushed`) and a wake about one was delivered: the wake
records the new head on its review link (`prlink_review_push.go`; a wake the limit dropped
records nothing). Nothing subscribes a review thread on its own, so there is no automatic
re-review: a push to a reviewed PR brings the card back as Re-review in same thread.

Changes requested needs the review on the head commit: a push moves the head past it, an approval
or a dismissal replaces the reviewer's latest review. The viewer's own reviews never count.

## When a card goes (only positive knowledge withdraws)

A card that the evaluation does not post is withdrawn only when its condition is known to be gone:

- the PR is in recently merged, or any list has it in a state other than open (the fingerprint's
  state is live; GitHub's search index trails a merge);
- review requested: the PR is now in the reviewed or authored list, or it is a draft now, or it is
  missing from a **whole** requested list;
- review again: the PR is in the requested list (the other kind takes over), or the viewer
  reviewed the head (a known detail), or it is missing from a **whole** reviewed list;
- either review card: a review thread took the push (the PR's head as the requested or reviewed
  list has it; above), unless the card is posted as the dismissed exception;
- changes requested / conflict: a known detail says so (`mergeable` MERGEABLE for the conflict),
  or the PR is missing from a **whole** authored list;
- the source is off (below), or the key is not one this version posts.

Kept as they are (neither posted nor withdrawn):

- **Placeholders** (`Partial`: the fingerprint only, the detail fetch pending or failed).
- **Mergeable UNKNOWN** (or empty) for the conflict card.
- **Reviews without commits** (`ReviewCommits` false: a cache from before PR 1's heal) for review
  again and changes requested; the next poll heals it. The inbox counts such a review as stale for
  that one poll; the bell does not post on it, to avoid a burst of wrong cards on an upgrade.
- **A list cut at its page size.** A list is whole when it holds everything its search matched:
  `len(list) >= total` for requested and authored, `ReviewedListed >= ReviewedTotal` for reviewed
  (its list has the requested ones removed, so its own length cannot say). A cache written before
  `ReviewedListed` existed reads 0, i.e. not whole, until the next poll.
- **A failed poll.** The gh store keeps each section's last good list when its search fails, and
  the whole dashboard on a failed poll, so the evaluation sees what it saw before: nothing new.
- **Signed out.** The store's lists are the last known but nothing is current: the input has no
  viewer, so nothing is posted or withdrawn until it signs in again.

## Turned off, signed out, never polled

- `github.dashboards_enabled` off (read from the settings at once, and the poll's
  `Dashboard.Disabled`): every card is withdrawn and none posted. The user turned the source off.
- Signed out: frozen (above). Signing out of `gh` is not turning the app's GitHub off, and may be
  passing (a locked keychain).
- Never polled (no viewer, `Dashboard.FetchedAt` zero): nothing.

## Content and dismissal

Content is what the store hashes (title, body, level, time-sensitive, thread, actions). A
dismissed card comes back only when its content changes, so the content is chosen per kind:

- **Review again** carries the head commit in its body ("changed since your review, now at
  abc1234"): each push is new content, so a dismissed card comes back with the next push
  (`TestGitHubNotificationsDismissal`, `TestGitHubNotificationsReviewDismissalAcrossPushes`).
  Until the review buttons became `pr.task` command actions the head was in the start action's
  prompt; a command action's args have no honest place for it, so it moved to the body, where
  the user sees it too.
- **Review requested** carries nothing that moves with pushes or comments: a dismissed card stays
  gone while the request stands. A new title or author, or the request changing from a team to
  the viewer by name, is new content and brings it back.
- **A review card's thread** (the thread it names, and Re-review's `--thread`) is content: a review
  thread appearing, a newer one taking over, or the named one archived is new content and brings
  a dismissed card back, once. The card names the thread with the thread link only (icon and
  current name); its name is never in the text, so renaming the thread does not.
- **Changes requested** carries the head commit in its thread action: a new round of changes
  requested after a push comes back. Who requested is in the body.
- **Merge conflict** carries the head commit, not the base: a push that does not fix it, or a
  new conflict after a fix (which takes a push), comes back; the base moving does not.
- Comment counts are left out of every card (the sketch had "3 comments"): each comment would be
  new content and bring a dismissed card back.
- Actions count as content (the store's rule, unchanged). So the upgrade that made Open PR a
  `command` action changed every card's content once: a card dismissed before that upgrade comes
  back once, if its condition still holds, and stays dismissed after that. The same holds for the
  upgrade that made the review buttons `pr.task` (2026-12-10): every review card dismissed before
  it comes back once.

## Buttons

Up to two, "Open PR" first (the primary):

- **Open PR**: a `command` action, `view.open.pr --repo-slug <owner/name> --number <n> --focus`
  (source `github` is in `verbSources`, `internal/command/commands_notification_act.go`, so the
  action names the registry verb itself). It opens the pull request's tab in the app, a tab of no
  thread in the user's current space, focused, as the Pull Requests page's rows open one; pressed
  again it focuses the same tab. It never resolves the card (`Resolves` false): the card goes when
  its condition does. The repository is spelled as GitHub spells it (the PR's URL). The tab links
  out to GitHub (its header's open-in-browser button), so the way to the browser stays one click
  further. A PR the gh store cannot read at press time fails the act with the "Open PR failed"
  toast. Until 2026-11-17 this was an `open` action with the PR's URL, because `view.open.pr`
  needed a thread (`view-open-pr-without-thread.md`).
- **Review in new thread** (both review kinds, no review thread): a `command` action,
  `pr.task <owner/name> <n> review-request --no-clone`, the PR page's "Review" task: the thread
  starts in the worktree on the PR's head branch (reused or created; a fork's reads off the
  head in the main worktree), focused, and gets the PR linked as a review of its head. From the
  bell a repository that no project is a clone of is never cloned: `--no-clone` starts the
  thread with no project (it reads the PR through `gh`), still linked as a review. The PR page's
  button keeps cloning. It never resolves the card: the card goes when the thread's link shows
  the push taken. Until 2026-12-10 this was "Review in a thread", a `start` action with a
  read-only prompt in the tracking project.
- **Re-review in same thread** (both review kinds, a review thread that has not taken the push):
  `pr.task <owner/name> <n> review-request --thread <id>`, the re-review of what changed since
  the head it reviewed (scoped to `<old>..<new>`), sent into the named thread without moving the
  window. Never resolves the card.
- A failed press toasts "<label> failed" with the command's error, as Open PR does.
- **Send to thread** (changes requested, conflict) when a thread links the PR: the card names the
  thread (row mark, thread link) and the action sends it a short instruction. The thread: not
  archived, not linked as a review (a review thread reviews the PR, it does not fix it), its own
  link (Claude's, a branch's, by hand) before a copy from a thread it created, then the newest
  link. With none, **Fix in a thread**: a `start` action in the tracking project.

The buttons only open a tab, start a thread or message one; the agent does the work.

## When it evaluates

At start and after every `gh.DashboardUpdated`, `gh.ViewerUpdated`, thread event, project event
and `settings.Changed`, debounced 300 ms. The first evaluation waits for the projects' first
reconcile after a start (every git project has a default branch or an error; at most a minute):
until then their GitHub slugs are empty, a start action's project would flip and a dismissed card
would come back. The first evaluation reconciles: it posts what holds and withdraws the source's
cards whose condition is gone, including cards for PRs no longer in any whole list.

ErrFull (100 active per source): the posts past it are refused; one warning per run of full
evaluations, not one per post.

## Differences from the brief and the sketch

- **Drafts**: the brief says no review cards for drafts, and to match the inbox. The inbox
  (`reviewQueue.ts`) does not filter drafts: a requested draft is in "Needs your review". The bell
  follows the brief's rule; this is the one case where the bell and the inbox differ. Making the
  inbox drop drafts too is a one-line change in `reviewQueue` if wanted.
- **"Review again: 2 new commits"**: the poll does not fetch commit counts (a count since the
  review needs a compare per PR), so the title is "Review again" always.
- **"3 comments"** is left out of the changes-requested body (dismissal, above).
- **Review requested body**: "by <author>, requested from you" when the requests name the viewer,
  "requested from your team" when they name others (a team), "your review is requested" when they
  are not known.

## Tests

- `github_notifications_rules_test.go`: every post rule and every withdraw path (table), keys,
  card text and buttons, linked threads, content across pushes.
- `github_notifications_review_test.go`: each review card × review threads (none, older head, this
  head, another case, no recorded head, archived, snoozed, two, another PR's, a plain link, unknown
  head), the author cards skipping review threads, dismissal across pushes with a review thread,
  a taken push withdrawing and the next push bringing the re-review.
  `prlink_review_push_test.go` (thread store): a delivered head_pushed wake records the head, a
  dropped one does not. `commands_prtask_test.go`: `--no-clone`.
- `github_notifications_test.go`: the glue over `ghtest` and the real store (`notificationtest`):
  post → update in place → withdraw for each kind; dismissal; a failed poll, cut lists,
  placeholders, unknown mergeable and signed out keep cards; merged withdraws; the start
  reconcile; off; a linked thread and its archive; ErrFull logged once; the loop waiting for the
  projects then evaluating on events. `TestPickLinkedThreads`, `TestProjectsSettled`.
- `plugin_notifications_test.go`: a plugin named `github` is refused; `github` is not a plugin
  source. `poll_test.go`: `ReviewedListed` counts the requested ones.
- vitest `lib/notifications.test.ts`: the label.

## End to end (2026-11-17, `make drive DAEMON=dev`, scratch home under /tmp)

- The owner's account: five authored PRs on scratch repositories, all mergeable, no reviews, no
  requests: the bell stayed empty, as it should.
- `CODE_FOUNDRY_GH_SEARCH_AS=mitchellh` (a busy public account; read only, nothing changed on
  GitHub): the first poll posted 50 "Review requested" (the whole requested list, no drafts) and
  one "Merge conflict" (ghostty-org/ghostty #12938, the one conflicting authored PR), agreeing
  with `GetDashboard`. The GUI's bell showed them with "GitHub", Open PR and Review in a thread.
  A dismissed card stayed dismissed across the next poll. Setting `dashboards_enabled = false`
  in the scratch settings file withdrew all 50 within a second (the dismissed one stayed
  dismissed); setting it back brought them back after the next poll, the dismissed one still
  dismissed. With the search override the viewer is still the token's account, so no review is
  "the viewer's": no review-again cards, and team wording on requests that name other people
  (the inbox shows the same, `prs-inbox-2-gui.md`).

## Gotchas

- `notification.Snapshot` holds active cards only; a dismissed card is never touched by the
  reconcile, so its content decides whether it comes back (above).
- A known PR whose detail fetch failed keeps its old detail with the fingerprint's head
  (`resolveFingerprints`): for one poll, a review on the new head may look stale. The next poll
  fixes it.
- A source's notifications are posted by the daemon, never by a plugin: a future host source goes
  in `hostSources` too.

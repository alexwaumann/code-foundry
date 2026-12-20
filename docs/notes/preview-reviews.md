# Reviews in Pull Requests Preview

Version 0.2 of [the bundled plugin](../../plugins/bundled/pull-requests-preview)
starts [step 7](../PLUGIN-ROADMAP.md#replacement-evidence). The package
remains opt-in. A 0.1 installation needs a new permission review. In the
meantime, existing host tabs use the original PR view. An editable copy
can use the same public reads and writes.

## Posting feedback

**Comment** posts to the conversation. **Review** offers approval, changes
requested or a formal review comment. The plugin watches the viewer and
the PR through `pr.viewer` and `pr.detail`. It offers reviews on open PRs
(including drafts) to writers and individually requested reviewers. A team
request alone does not establish membership. Authors can only comment on
their own work. An unsent verdict takes precedence over a prior review.

Each editor supports a Markdown preview, Cancel or Escape to keep a
draft, explicit discard and ⌘Enter to submit. A failed submission leaves
the editor open. Each draft belongs to the tab and stays in memory, over a
restart of the plugin or the daemon too ([plugin-page-restarts.md](plugin-page-restarts.md)).
Closing the tab or restarting the app ends that draft. A successful
submission clears only the matching draft. A stale or partial PR, a
refresh or a missing viewer blocks submission. A changed account or an
observed new review head needs acknowledgment. As in the original view,
GitHub receives no expected SHA for reviews. A push after the latest
snapshot can still race with submission.

The 8 KiB action argument budget now excludes just the body of
`pr.comment` and `pr.review`. The daemon validates the trimmed body with
the same 65,536-character limit as GitHub. The transport allows up to
392 KiB of JSON for those actions, including 384 KiB for the worst case
of six bytes per character. Only those actions and in-memory drafts
need larger frames in WebKit. An 800 KiB draft allows both editors to
hold a full body plus tab controls. Persistent preferences and backend
requests still have their own 8 KiB limits.

## Review requests

Writers can manage reviewers on an open pull request. The picker reads
`pr.reviewers` on open and after two characters and a 250 ms pause.
Changing the search cancels the previous read. The host searches users
and includes pending requests. Enter a specific team as `org/slug` in
the repository's organization. GitHub decides whether it can be requested.
The picker sends the explicit kind and desired state via
`pr.review.request`. A successful toggle updates its row in place.
The detail view remains subscribed to host updates. Both providers use the same eight recent reviewers for each repository.
Only a successful request moves someone to the front. Withdrawing leaves
the history alone. Forgetting a person or team updates other open views.
The comment and review editors insert approved text from the host's
dictation composer at the selection. Recording stays in the host.

## Verification

Run `bash scripts/bundled-plugins.sh --write` after editing the package.
Its tests cover decision rules, Unicode length, people, teams and recents.
The SDK and host tests exercise the message budgets and draft restoration.
The daemon tests record the typed requests and reject malformed actions.

Use an isolated macOS home and a recording GitHub service for write
tests. Enable 0.1, select its review view and upgrade. Check fallback,
then grant the new permissions. Switch tabs with an unfinished review,
preview it, simulate rejection and retry. Verify the exact event and
Markdown for each verdict. Check a conversation comment with 65,536
non-BMP characters after a tab switch. Check requests and withdrawals
for both users and teams, including the target and kind. Inspect dark
and light themes and both 320 and 840 pixel captures. This is workflow
verification. The comparative benchmark and replacement decision are
still ahead.

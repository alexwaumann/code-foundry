# Pull Requests

Code Foundry's own Pull Requests page and pull request tab are this plugin.
It is a standalone page plugin that uses only the public page SDK: the app
supplies GitHub data, the theme, React, icons and Markdown, and the packaged
UI runs without a build step. It comes with the app and is always on.

The tab is named by the pull request's number, and in a pane the next one
opens in the same document, as files and diffs do. While a pull request
loads, the tab shows what the app already knows of it. Right-click the tab
for Refresh, Copy link and Open on GitHub on a pull request, or the filter
actions on the list.

Select the search icon or press `/` to filter by repository, author,
title, branch, status or number. Navigate with the arrow keys or J and K, Home and End,
then press Enter to open. ⌘Enter and ⌘click open a PR on GitHub.
Arrow down from search to focus the first match. ⌘F finds rows that are
scrolled out of view too. **Needs action** combines
review requests with blocked authored pull requests. Select a summary
to narrow the list. Select it again or press Escape to go back.
Move across either chart with the pointer or arrow keys for both counts.

When GitHub caps a list, the unfiltered summary includes results beyond the cap.
A text, repository or action filter counts only the rows you can inspect.

The **⋯** menu at the top right contains **Refresh**, **Comment**, thread
actions, links, and branch copy. **Plugins** lists the actions other
plugins offer for the pull request, as the app's own menu does. Refresh fetches the latest details for
the open PR. Use **Review** next to the merge status for a formal review:
it opens the app's review dialog, the one the palette's Review opens, for
the commit this tab shows. That dialog keeps your unsent review for each
pull request. You can also tick tasks in the description. **Comment**
opens the app's comment dialog, the one the palette's Comment on opens:
write, preview the Markdown, and post with ⌘Enter. It keeps your unsent
comment for each pull request too, so Escape loses nothing. Use the
microphone to dictate at the caret in a dialog.

Use **+** under **Reviewers** to open the app's Request a Review dialog
(`pr.request-review` with `ask`): find people by name, a team as
`org/team`, and ask several at once. The **×** beside a pending request,
shown on hover and on keyboard focus, withdraws it at once; the toast that
says so has **Undo** (`notification.post` with `action`), which asks them
again.

Overview lists check results and merge requirements. Expand **All checks**
for individual runs. Use **⋯** to convert to draft or close. Depending on your access and the current state,
you can mark ready, reopen, merge, set or cancel auto-merge, or create
a revert PR. **Merge…** and **Merge when ready…** open the app's merge
dialog, the one the palette's Merge opens, for the commit this tab shows:
it asks how to merge and whether the branch goes, and merges now or once
GitHub's requirements pass, as the pull request allows by then. Close and
Revert act at once, without a question (`yes`: each is its own clear step),
and the toast that says so has the way back: **Reopen**, or **Open** for the
revert's new pull request, which the line under the header keeps linked;
Merge when ready's has **Turn off**. The tab stays on the pull request you
reverted.

Under **⋯**, choose a thread action. Ask a question, get an explanation,
fix findings, or link the pull request to a thread open in this space: **Link to thread**
lists them, "Linked" beside those linked already. The palette's **Link #142 to a
Thread** lists every thread instead. Explain and Fix findings start a thread
at once; Ask takes your question in this page's own dialog (`src/ask.tsx`,
opened with the SDK's `openDialog`), which keeps it until a thread starts with it, and stays
open with it when the start fails. The status rows offer
an agent task for a specific issue or a read-only review: the button hands
it over at once, and the arrow beside it picks another thread. A toast says
where the task went, with Open. For a repository that is not a project yet,
Add Project opens first, and the task goes on once you have added it.

**Diff** opens the changes in the app's diff tab. Select a review location
to open its file there, with its line marked unless the thread is outdated.

**Comments** in Overview has the full review threads, with a sort
direction of its own. Activity shows when the PR opened,
commits, reviews, comments and the closing or merge event. Use Home
and End to jump in long conversations. Press ⇧⌘C to copy the PR link
or use the copy button next to the head branch for its name.

An ordinary PR link opens a tab. ⌘click a Markdown link to use the browser. Code
Foundry checks the link against the PR and asks before opening other
sites. The host loads referenced GitHub images and reviewer avatars.
For large, private or unsupported images use **Open on GitHub**.

## Make it yours

Choose **Create editable copy** in the plugin menu. The new folder
contains TypeScript, the running JavaScript, styling and the public SDK
declarations. The copy starts off; turn it on in Settings, then choose it
under **Default views**. Until you do, and whenever the copy is off or
fails, this one draws the views. A copy also has a tab of its own: its
show command opens it, a row of its list opens its own Review tab, and
**Open in app** goes to the pull request's usual tab.

- Edit `ui/style.css` for visual changes and `src/model.ts` for ranking.
- Edit `src/queue.tsx` and `src/review.tsx` for the two views.
- Edit `src/discussion.tsx` for the conversation and activity views.
- Edit `src/reviewers.tsx` for review requests. Reviews and comments are the app's dialogs (`pr.review` and `pr.comment` with `ask`).
- Edit `src/readiness.ts` for status rules and `src/lifecycle.tsx` for actions.
- In your editable copy run `bun install`, then `bun run tsc` to check and
  emit JavaScript into `ui/lib`. Run `bun test` for the queue, timeline, review and lifecycle rules.
  Restart the copy from Settings after rebuilding.

In a Code Foundry checkout run `bash scripts/bundled-plugins.sh --write`
from the repository root after editing TypeScript. This keeps dependencies
outside the embedded source directory.

# Pull Requests Preview

This is a standalone page plugin. It uses only the public page SDK.
The app supplies GitHub data, the theme, React, icons and Markdown.
You can run the packaged UI without a build step.

Enable the plugin in Settings → Plugins. Open **Show Pull Requests Preview**
from the command palette to try it separately. The tab is named after the
open pull request, and in a pane the next one opens in the same document,
as files and diffs do. In a standalone queue, a
row opens this package's own Review tab. Choose **Open in app** to go to
the usual PR tab. When you choose the dashboard under **Default views**,
rows respect the separate preference for individual PRs. Right-click the tab and
choose **Switch to Original** to return to the built-in view. The same
menu offers Refresh, Copy link and Open on GitHub on PRs, or filter
actions on the queue.

Select the search icon or press `/` to filter by repository, author,
title, branch, status or number. Navigate with the arrow keys or J and K, Home and End,
then press Enter to open. ⌘Enter and ⌘click open a PR on GitHub.
Arrow down from search to focus the first match. **Needs action** combines
review requests with blocked authored pull requests. Select a summary
to narrow the list. Select it again or press Escape to go back.
Move across either chart with the pointer or arrow keys for both counts.

When GitHub caps a list, the unfiltered summary includes results beyond the cap.
A text, repository or action filter counts only the rows you can inspect.

The **⋯** menu at the top right contains **Refresh**, **Comment**, thread
actions, links, and branch copy. **Plugins** lists the actions other
plugins offer for the pull request, as the app's own menu does. Refresh fetches the latest details for
the open PR. Use **Review** next to the merge status for a formal review.
You can also tick tasks in the description. The Comment verdict inside Review submits a
formal review. Preview Markdown, submit with ⌘Enter, or press Escape to
keep your draft in this tab. Closing the tab discards both drafts.
Review, Comment and merge options open across the window. If an account
or commit changes, check the context before resuming a draft. Use the
microphone to dictate at the caret in a composer. A failed start keeps the question
available for retry while the dialog remains open.

Use **+** under **Reviewers** to search by name, request a team
by entering `org/team`, withdraw a pending request or ask again. The
picker keeps the eight most recent reviewers per repository.

Overview lists check results and merge requirements. Expand **All checks**
for individual runs. Use **⋯** to convert to draft or close. Depending on your access and the current state,
you can mark ready, reopen, merge, set or cancel auto-merge, or create
a revert PR. Choosing a method makes it this plugin's default for the repository.
As in Original, **Delete remote branch** starts checked when eligible.
Uncheck it to keep the branch. Code Foundry confirms the target and
action. The host PR tab follows a successful revert. A standalone view
offers **Open #…**.

Under **⋯**, choose a thread action. Ask a question, get an explanation,
fix findings or link an open thread in this space. The status rows can
also offer an agent task for a specific issue or a read-only review.
Code Foundry collects questions and destinations and checks the request
when you confirm.

Version 0.5 adds **Files**. Filter changed files, select a path and
switch between unified and split views. The bars between the changes show
the lines they stand for. **Show context** shows all of them, read from the
file at the PR head. **Open diff** goes to the selected file in the app's full viewer.
**Diff** resumes the previous file. Select a review location to jump to
the commented line in Files. Outdated or unpositioned threads open the
file in the host diff.

Version 0.7 adds **Comments** to Overview, with the full review threads
and an independent sort direction. Activity shows when the PR opened,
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
declarations. The copy starts off; turn it on in Settings.

- Edit `ui/style.css` for visual changes and `src/model.ts` for ranking.
- Edit `src/queue.tsx` and `src/review.tsx` for the two views.
- Edit `src/discussion.tsx` for the conversation and activity views.
- Edit `src/compose.tsx` for feedback and `src/reviewers.tsx` for requests.
- Edit `src/files.tsx` for the changed files. `Diff` and `usePullRequestDiff` of `@cf/view` draw them.
- Edit `src/readiness.ts` for status rules and `src/lifecycle.tsx` for actions.
- In your editable copy run `bun install`, then `bun run tsc` to check and
  emit JavaScript into `ui/lib`. Run `bun test` for the queue, timeline, review and lifecycle rules.
  Restart the copy from Settings after rebuilding. Select it under
  **Default views** when ready.

In a Code Foundry checkout run `bash scripts/bundled-plugins.sh --write`
from the repository root after editing TypeScript. This keeps dependencies
outside the embedded source directory.

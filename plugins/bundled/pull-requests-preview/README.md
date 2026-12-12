# Pull Requests Preview

This is a standalone UI 2 plugin. It uses only the public page SDK.
The app supplies GitHub data, the theme, React, icons and Markdown.
You can run the packaged UI without a build step.

Enable the plugin in Settings → Plugins. Open **Show Pull Requests Preview**
from the command palette to try it separately. In a standalone queue, a
row opens this package's own Review tab. Choose **Open in app** to go to
the usual PR tab. When you choose the dashboard under **Default views**,
rows respect the separate preference for individual PRs. **Original**
switches the current host tab back to Code Foundry.

Filter by repository, author, title, branch, status or number. Press
`/` for search. Navigate with the arrow keys or J and K, Home and End,
then press Enter to open. **Needs action** combines review requests
with blocked authored pull requests. The activity bars cover the months
available from GitHub, up to six.

Reading and following a PR uses the host cache. Refresh requests fresh
details. The only GitHub write is ticking or clearing a description task.
Diff opens the host's diff tab. Use the original PR page for submission,
merge and other review operations. Markdown renders images as alternative
text and links as text. Use **Open on GitHub** for those destinations.

## Make it yours

Choose **Create editable copy** in the plugin menu. The new folder
contains TypeScript, the running JavaScript, styling and the public SDK
declarations. Enabling the copy requires its own permission review.

- Edit `ui/style.css` for visual changes and `src/model.ts` for ranking.
- Edit `src/queue.tsx` and `src/review.tsx` for the two views.
- In your editable copy run `bun install`, then `bun run tsc` to check and
  emit JavaScript into `ui/lib`. Run `bun test` for the queue and timeline.
  Restart the copy from Settings after rebuilding. Select it under
  **Default views** when ready.

In a Code Foundry checkout run `bash scripts/bundled-plugins.sh --write`
from the repository root after editing TypeScript. This keeps dependencies
outside the embedded source directory.

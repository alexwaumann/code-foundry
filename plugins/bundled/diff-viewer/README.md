# Diff Viewer

This is a standalone page plugin that shows what the app's Diff tabs show: the changes of a
checkout, and the diff of a pull request. It uses only the public page SDK, as any plugin can.
The app supplies Git's answers, the theme, React, icons and the diff view. You can run the
packaged UI without a build step.

Enable the plugin in Settings → Plugins, then choose it under **Default views** as the Diff
viewer: one choice for the diff of a checkout and of a pull request. Right-click a Diff tab and choose **Switch to Original**
for the app's own viewer.

**A checkout's changes.** Any two of the working tree, what is staged, the merge base, a branch, a
tag and a commit. The files are beside the diff in a wide tab and above it in a narrow one, with a
filter once there are many. The commits of the comparison are under them: one that you pick is
compared with its parent, and **All changes** goes back. The list and the open file follow the
checkout while it changes.

**A pull request's diff.** GitHub's patch, with the lines it leaves out read when you ask for them,
and your review in the app's dialog.

Select lines by their numbers or their text to quote them: **Add to message** puts the place and the
lines in the composer of the tab's thread and sends nothing. A tab without a thread does not have it.

⌘F finds in all of the open file, also in the lines that the diff leaves out. Of a pull request's
patch it finds in what GitHub's patch has.

The app keeps the two sides, the file and the commit that you are at with the tab, also when you
change viewers. The layout and line wrap are kept for all Diff tabs, of a checkout and of a pull
request alike. The app names the tabs.

## Make it yours

Choose **Create editable copy** in the plugin menu. The new folder contains TypeScript, the
running JavaScript, styling and the public SDK declarations. The copy starts off. Turn it on
in Settings.

- `src/app.tsx` tells a checkout from a pull request by what the page is of, and
  `src/checkout.tsx` and `src/pullRequest.tsx` draw each. Each gets its files from the SDK,
  from `useComparison` and from `usePullRequestDiff`, and hands them to the parts below.
- Edit `src/fileList.tsx` for the list of files, `src/fileView.tsx` for what is said and can be done
  about one of them, and `src/compareBar.tsx` for how the two sides are chosen.
- Edit `src/quote.tsx` and `src/quoteText.ts` for what goes to the message.
- Edit `ui/style.css` for the layout. Colours come from the app's theme.
- In your copy run `bun install`, then `bun run tsc` to check and emit JavaScript into
  `ui/lib`, and `bun test`. Restart the copy from Settings after rebuilding.

The tab, and not the page, has the two sides, the file and the commit. `src/useLocation.ts` reads them from the
snapshot and asks the app to change them, so a page draws what it is told, also when the app opens
the tab at another file. Keep what else should outlive a page in `usePreference` for one tab and in
`useSharedPreference` for all.

In a Code Foundry checkout run `bash scripts/bundled-plugins.sh --write` from the repository
root after editing TypeScript. The files that `shared.txt` names are the File Viewer's: edit them
there, and the script brings them here.

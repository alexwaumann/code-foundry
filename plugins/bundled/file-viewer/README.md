# File Viewer

This is a standalone page plugin that shows what a File tab shows. It uses only the public
page SDK, as any plugin can. The app supplies the files, the theme, React, icons, Markdown
and the code view. You can run the packaged UI without a build step.

Enable the plugin in Settings → Plugins, then choose it for files under **Default views**.
Right-click a File tab and choose **Switch to Original** for the app's own viewer.

| Kind | Files | Shown as |
| --- | --- | --- |
| Code and text | every text that is no other kind | Colours, line numbers, wrap, the lines it was opened at |
| Markdown | `.md`, `.markdown`, `.mdx` | Rendered, with local images, links and Mermaid diagrams, or source |
| Mermaid | `.mmd`, `.mermaid` | The diagram, with its type and a flowchart's nodes, or source. One that cannot be drawn shows the parser's message |
| Images | what the app knows as an image | Fitted to the tab. An SVG also as source |
| PDF | `.pdf` | Its pages, drawn as you reach them |
| Video and audio | what the app knows as such | The system's player |
| Logs | `.log`, `.out`, `.ansi` | The last 1 MiB with terminal colours. Stays at the end while you are there, and comes back where you left it |
| Tables | `.csv`, `.tsv` | A grid, or source. Cells beyond the header get a column of their own |
| JSON | `.json` | A tree, or source. Every key and digit as the file has them. Comments are fine where tools allow them, as in `tsconfig.json` |

HTML pages, folders and files being edited stay with the app's own viewer.

A text opens with its first 4 MiB. **Show more** adds as much again. Select lines by their
numbers or their text to comment on them: **Add to message** puts the place, the lines and
your words in the composer of the tab's thread and sends nothing. **Edit** opens the app's
editor in the same tab, for text of up to 1 MiB. Wrap and the choice of source are kept for
all files, your place in each file for its tab.

⌘F finds in all of the file that was read, drawn or not: a long file's lines, a log, every row
of a table, and what is closed in a JSON tree, which opens for a match. It does not find in a PDF.

## Make it yours

Choose **Create editable copy** in the plugin menu. The new folder contains TypeScript, the
running JavaScript, styling and the public SDK declarations. The copy starts off. Turn it on
in Settings.

- To show another kind of file, add a module beside `src/kinds/image.tsx` and name it in
  `src/kinds/index.ts`. The first kind that shows a file gets it. `src/kinds/kind.ts` says what a
  kind is and what it is given.
- Edit `src/viewer.tsx` for what a tab holds and `src/header.tsx` for its buttons.
- Edit `src/comment.tsx` and `src/quote.ts` for what goes to the message.
- Edit `ui/style.css` for the layout. Colours come from the app's theme.
- In your copy run `bun install`, then `bun run tsc` to check and emit JavaScript into
  `ui/lib`, and `bun test`. Restart the copy from Settings after rebuilding.

The app may give a page another file while it is up. `src/app.tsx` draws the viewer anew for
each one, by the instance it belongs to. Keep what should outlive that in `useDraft` for one
file and in `useSharedPreference` for all.

PDFs are drawn with [PDF.js](https://mozilla.github.io/pdf.js/) in `ui/vendor`, under the
Apache License 2.0. A page has no workers, so it runs beside the viewer's own code.

In a Code Foundry checkout run `bash scripts/bundled-plugins.sh --write` from the repository
root after editing TypeScript. It also copies what `vendor.txt` names.

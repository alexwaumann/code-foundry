# File Viewer

Code Foundry's own File tabs and Gallery tabs are this plugin. It is a standalone page plugin
that uses only the public page SDK, as any plugin can: the app supplies the files, the theme,
React, icons, Markdown and the code view, and the packaged UI runs without a build step. It
comes with the app and is always on.

While the app still has its original viewer, right-click a File or Gallery tab and choose
**Switch to Original** to see that tab in it, and **Switch to Built-in** to come back. To change
this viewer, copy it (Create editable copy in Settings → Plugins) and choose the copy for files
under **Default views**.

| Kind | Files | Shown as |
| --- | --- | --- |
| Code and text | every text that is no other kind | Colours, line numbers, wrap, the lines it was opened at. A line too long to wrap leaves wrap off, and its button says why |
| Markdown | `.md`, `.markdown`, `.mdx` | Rendered, with local images, links and Mermaid diagrams, or source |
| Mermaid | `.mmd`, `.mermaid` | The diagram, with its type and a flowchart's nodes, or source. One that cannot be drawn shows the parser's message |
| Images | what the app knows as an image | Fitted to the tab. An SVG also as source |
| PDF | `.pdf` | Its pages, drawn as you reach them |
| Video and audio | what the app knows as such | Its own player: speed, volume and mute shared by every tab, the keys while it has the keyboard, full screen where the frame allows it, and a clear state for a format WebKit cannot play |
| Logs | `.log` | The last 1 MiB, each line's time, level and fields in columns, with terminal colours. Show one level's lines alone. Stays at the end while you are there, and comes back where you left it |
| Terminal output | `.out`, `.ansi`, and a `.txt` or a file without an extension that has terminal colours in it | As a log, with nothing in its text read as more |
| Tables | `.csv`, `.tsv` | A grid, or source. A column's name sorts by it. Copy contents copies the rows in the order shown, separated by tabs. Cells beyond the header get a column of their own |
| JSON | `.json` | A tree, or source. Every key and digit as the file has them. Comments are fine where tools allow them, as in `tsconfig.json` |
| JSON Lines | `.jsonl`, `.ndjson` | A row for each record and a column for each key, sorted as a table is. A row opens into its tree, and a line that is no JSON says why |
| Patches | `.patch`, `.diff` | As the app draws a diff, unified or split, or source |

Folders stay with the app's own viewer, and so does an HTML page shown Rendered: this viewer
shows its source, and **Rendered** in its switch shows the page again in the tab.

A text opens with its first 4 MiB. **Show more** adds as much again. Select lines by their
numbers or their text to comment on them: **Add to message** puts the place, the lines and
your words in the composer of the tab's thread and sends nothing. Wrap and the choice of source
are kept for all files, your place in each file for its tab.

**Edit** turns the text into the app's editor in place, for text of up to 1 MiB. ⌘S, or the
chord you gave Save File, saves. What
is not saved gives the tab its dot and is asked about before the tab closes. Code Foundry holds
it in memory only, never on disk: the window reloading or the page crashing loses nothing but
the last moment's typing. A change on disk under it offers **Reload** or **Overwrite**, and only
**Overwrite** when the file became one the editor does not take, such as a binary file. When a thread asks you to edit a
file, or to make one, its note shows above the text, after what you should know before you save:
where a link really leads, and who else can read the file. **Save and tell thread** saves and lets
the thread know, or says why it could not, and **Dismiss** puts the request away.

⌘F finds in all of the file that was read, drawn or not: a long file's lines, a log, every row
of a table, and what is closed in a JSON tree, which opens for a match. It does not find in a PDF.

## Make it yours

Choose **Create editable copy** in the plugin menu. The new folder contains TypeScript, the
running JavaScript, styling and the public SDK declarations. The copy starts off. Turn it on
in Settings.

- To show another kind of file, add a module beside `src/kinds/image.tsx` and name it in
  `src/kinds/index.ts`. The first kind that shows a file gets it, by its name or, for a text that
  no kind takes, by what is in it. `src/kinds/kind.ts` says what a kind is and what it is given.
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

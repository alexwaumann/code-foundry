# Leftovers of the fuzz round: viewers

* **A wide table's row numbers.** In the bundled File Viewer the number cell is `position: sticky`
  with a background of its own, in the header row too, as in the app's grid (`cf-grid-gutter`).
  Of its other kinds none has a gutter in the document's own scroll: code has the library's, a
  JSONL file is code, a log has no numbers.
* **A match under them.** ⌘F scrolls sideways only when a match is not in view, and took one
  under the numbers for visible. The page says how wide its fixed column is with
  `scroll-padding-left`, as CSS has it for any scrolling, and `internal/preview/find.js` reads it
  of each box that it scrolls. Every page can use that. At the top the search looks for itself
  what covers a match.
* **A file's mode.** `git diff --raw` prints both modes, also for `-R`, a rename and a type
  change, so nothing new is run. They are given (`CompareFile.base_mode`, `head_mode`;
  `baseMode`, `headMode` of `git.compare` and of `DiffFile`) only when both sides have the file
  and the modes differ, so a page needs to compare nothing. A file that is new, deleted or
  untracked has none. Neither has one that was taken out of the index and is still on disk: git
  lists it as deleted and untracked, and prints no mode of the one on disk.
* **Where it is said.** Once for each file: in place of the diff when nothing else changed, else
  on a line above it, in the app's diffs of a checkout, of a pull request and in Ember's review,
  and in the Diff Viewer. `Diff` of `@cf/view` has it on the file's row. A patch's files get the
  same two fields (`patchFiles`), so the Diff Viewer no longer reads them out of the text.
* **A `chmod` alone does not move an open diff.** The watcher takes an attribute-only event for
  nothing (`classify`, `fsevents-watcher.md`), so the mode shows with the next read: another write
  in the checkout, Refresh, or the window coming back. Reading the status after each such event
  would do so for extended attributes and Finder's flags too, in every checkout. Left as it is.
* **"Something else about the file changed"** stays for what git lists as modified with the same
  mode and text, such as a submodule with changes of its own. It no longer guesses permissions.
* **Versions that Ember saved before** have no modes in them and say nothing of one. Nothing on
  disk is rewritten.
* **Stop Waiting in Ember's chat** is not in the palette: in a window `canStopWaiting` asks the
  daemon's own snapshot for the thread, as `thread.run-in` does. The CLI has no view and still
  gets the refusal, which says what to do instead.

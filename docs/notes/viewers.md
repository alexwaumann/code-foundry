# File and diff viewer fixes

From four exploratory passes over the bundled viewers and the app's own.

## The reader's place

- WebKit scrolls on with the text when something above it grows. So a Markdown page that went back to
  its place before its images had loaded drifted down by their height, and that was saved. The page
  client (`pageClient.js`) now holds a place that it found while an image or a part of the SDK
  (`data-cf-loading`) is still to come: when the document's height changed, a scroll is the browser's
  and is undone, not saved. Any wheel, touch or key ends it, as does a scroll without a change of
  height, a new location, or 5 seconds.
- The scroll event of putting the document there comes a frame later, with the same height. It must
  not count as the reader's, or the hold ends before the first image is there. That failed only when an
  image took longer than a frame.
- A local image that has no address yet renders a hidden `data-cf-loading` mark, or nothing would say
  that it is to come.
- A log keeps in its draft whether the reader was at its end. Without that it always went there.
- Leaving the app's editor puts the line it was at into the page's draft, under the documented
  `cf.code`. The document is a new one then, also when the old one is still in the pool.

## What a file says

- `JSON.parse` rounds numbers, keeps the last of a repeated key and puts keys that look like numbers
  first. The tree has a parser of its own (`src/json.ts`), which keeps the text. It takes comments and
  trailing commas only in the files whose tools do: `tsconfig*.json`, `jsconfig*.json`, `.vscode/*` and
  `devcontainer.json`. Strings are scanned in a loop: a regular expression over a whole string
  runs into the engine's limit at some million escapes.
- Rows of a table that are longer than its header widen it: "column 4".
- A wide table or log made a header with `position: sticky` leave with its parent, so `main` is now as
  wide as what it holds. Rows of a long log are positioned and have no width to give, so an unseen copy
  of its longest line does.

## Diffs

- A checkout without a remote has no `status.baseRef`. Git's comparison then falls back to the
  project's default branch, and the names in the bar and the tab now say so. On the default
  branch itself, or without a commit, it is HEAD.
- The original pull request diff takes its tab's name back, which a plugin's page may have set.
- A file can be modified with the same contents. GitHub's patch has both modes, so a pull request's
  diff names them. `ComparedFile` has no mode (the daemon reads it and drops it), and a new field is a
  change to the public contract, so a checkout's diff only says that something else changed, such as
  its permissions.

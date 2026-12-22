# What a record leaves out, and what it names

What pages, plugins and `--json` read, after a review of every operation's result.

* **Not set is left out.** Texts that were `""` for "none" (a placeholder pull request's `title`, a
  bundled plugin's `dir`, an update's versions, a worktree that has no reason to stay) and the day
  `"unknown"` of a usage bucket are absent. A text that somebody wrote can be `""`; its doc says so
  with the words `can be ""`.
* **What finds the next one:** `publicrecord.RefuseUnset`. `Encode` then refuses a text that is `""`
  and whose doc does not have those words. The tests of `internal/api` and `internal/daemon/daemontest`
  turn it on, as they read the records of a whole daemon. It is off in the app, where one forgotten
  field must not cost a page the rest of its record, and in the tests of single packages, whose
  fixtures are not whole records.
* **`report.data` is JSON.** The database keeps the text; one that does not parse is given as a JSON
  string. A tool's `input` and `result` and a message's `wake` stay texts, since they are cut at a size.
* **Names:** `createdByThreadId` for `createdBy`, `plugin: "x"` for `owner: "plugin:x"`. The filter
  argument `createdBy` stays (it also takes `user`), and so does the key in a theme's file.
* **`thread.open` answers `{existing, focused}`**, as every other navigation. The window waits for the
  layout to hold the change, so it takes the revision from `InvokeCommandResponse.layout_revision`,
  which no page and no `--json` has. A script finds the tab with `tab list --thread <id>`.
* **Kept, though they look internal:** `epoch` and `reseedPending` are the words of `thread reseed`, and
  a page needs `pluginEnvStale` and `pluginEnvChange` to say, as the app does, that a thread has to be
  restarted.
* **An operation's id is `op-<run>-<n>`**, with a random part for each start of the daemon. `op-7` of
  yesterday was another operation today. Nothing reads an order from the id.

Gotchas: a `json.RawMessage` in `pageapi` is `unknown` in the page's types and `json` for the mock; it is
a `[]byte` to reflection, so whatever walks result types has to look for it before slices. Only the
bundled pages' compiler finds a field that has become optional: a template literal prints `undefined`
without a word, so look for `${` around it too.

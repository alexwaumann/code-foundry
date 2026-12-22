# One result for every page call

The last breaking changes of the page SDK before 1.0. A page (a plugin's, a self-contained one or an
HTML page) gets `{ok: true, data, message?}` or `{ok: false, code, error}` from everything it waits
for, and no call rejects for what can happen while the page runs. What changed for a page that
calls the old forms is a table in the pages skill's `earlier-pages.md`.

## Decisions

* **`act`, `remember`, `rememberDraft`, `rememberShared`, `dictate`, `credentials`, the dialogs and
  `cf.storage`'s writes** all give that result. `act` goes the way of the other calls
  (`cf:view:response`) and takes one of their eight places. The app no longer shows a toast for a
  refused `act` while the page is there to say it; it does once the page has gone, and for the
  buttons in Details.
* **The page hears of a value that is too large** (`too-large`), and so does the user, since nobody
  may look at the result. The page checks before it sends: a message over the frame's limit would
  end the document. A full page storage and a full preference file are `too-large` too: the daemon answers
  `ResourceExhausted` (`pagestorage.ErrFull`), which was one `InvalidArgument` with a bad key.
* **`remember` and `rememberDraft` merge**, as `rememberShared` did. null removes a member and
  `remember(null)` all. So a page that keeps one more value no longer loses the place that `Code` and
  `Diff` keep (`cf.code`, `cf.diff`) in the same draft.
  * `usePreference` and `useDraft` go past the merge: null is a value there, since a page may
    well keep "none chosen". `useSharedPreference` with null goes back to its initial value, as the shared
    values are a patch on the wire.
  * State that an earlier version kept loads as it is, also a list or a string. The first
    change puts an object in its place. A change that is no object is `invalid`.
  * After `too-large` and `invalid` the page has what it had. After another failure it keeps the
    value, and the next change saves it. Shared values go back, because other pages show them.
  * A write is answered also when its document has been given another target meanwhile
    (`tellKept`): a change of target does not end a write.
* **`cf.storage` before the hello**: the writes wait for it, `get` and `keys` still throw. An empty
  answer would be taken for an empty storage and written over. A page at the old `/cf/bridge.js`
  has the rejections it was written for.
* **`useResource(name, args, {select})`** as `read` and `watch`. A bare list as the third
  argument is refused with what to write.
* **`cfView.open` and the actions `open-thread` and `open-terminal` are gone.** `thread.open` was an
  operation already and `terminal.new` is one now, with a `thread` or a `cwd`. A page types nothing into
  the shell. A frontend-only plugin has no action that a backend could run, and the daemon says so.
* **`credentials`** has one setup call, `configure(key, {origin?, signal?})`, and `fetch` answers as
  `cfView.fetch` does. Its `headers` are an allow-list (`serviceHeaders` in
  `internal/proxyfetch/service.go`): a deny-list would show the next service's own token header.
  A value that holds the token is left out as well.
* **What is not for pages is not on `cfView`.** The page library reaches the client's inside
  through `Symbol.for("cf.sdk")`. `sdk.d.ts` declares `@cf/ui`, `@cf/icons` and `@cf/view` and nothing
  else, and `scripts/pluginTypes.ts` checks it as an author's editor does. A test id prop is `@internal`.
* **`@cf/icons` has 2117 names in place of 6361**: each of lucide's icons once, in PascalCase, and
  lucide's older plain names (`AlertCircle`), which `icons.md` and a manifest's `icon` take too. The
  type is `IconComponent`.

## Gotchas

* **`if (await act(key))` is always true and nothing says so**: TypeScript takes an object in a
  condition, and the page runs. `TestNoOldPageCalls` (`internal/skills/page_results_test.go`) looks
  for it in this repository's plugins, skills, docs, mock and e2e pages, and for the calls that
  are gone. `page.check` names the latter in a user's page (`commands_page_earlier.go`), and not the
  former.
* An action that opens a tab covers its own page, and a covered page's calls end with `cancelled`.
  `terminal.new` is of those that go on, as navigations do (`opensTab` in `pageAction.ts`): seen in the
  real window, where the page showed "cancelled" beside the new terminal.
* A flattened `sdk.d.ts` loses an import that a module only passes on (`toast` of `@cf/ui`): the
  script writes those as an export of their own.
* `onChange` before the hello is not in the list of listeners until it came: the hello announces what is
  stored as a change, and the listener would hear it twice.
* The report said that `useComparison`'s doc speaks of 16 watches. It does not any more.

# What only the app needs is not public

A public operation is a promise for all of 1.x. Before the first stable release the ones that only
one dialog or one row of the app wanted went, and what stayed is enough to build any view of the app
again: the coverage list (`internal/pageop/coverage_list_test.go`) has the resource for each rpc,
topic and read-only command, or the reason why there is none. `noView` is the new reason.

## Gone

- `pr.github.open`, `pr.search.open`, `pr.link.open`: `url.open` with the address, which every pull
  request record has as `url`. `pr.link.copy`, `pr.branch.copy`: `copyText` of `@cf/view`, or
  `cf.copyText` in an HTML page. With them went what only they used: a daemon call that a window
  carried out after the answer (`Handover`).
- `ember.reset.review`: only the user resets Ember, in Settings. `search.activity`: the sidebar's row,
  a sum of what `search.recent` has. `thread.pull-request-owner`: what `pr task --thread` looks up.

## Kept, though the app has only one place for it

- `editor.list` and `editor.icon`: a menu "Open in…" of a page. `editor.open` got `app` for it.
- `ember.archive.list` and `ember.archive.read`: old chats belong to a view of Ember. Only the
  window's commands of these names are internal.
- `project.publish-owners`, `file.ignored`, `backdrop.list`, `backdrop.read`, `action.last` and
  `recentPlugins` of `thread.snooze.events`: each fills the choices of something a page can set or run.

## url.open asks nothing

`pr.link.open` asked before it went to another site than GitHub. `url.open` never did, so a page that
wanted no question had one word to change: the question protected nobody. The app's own links ask
nothing either. What is left is what does protect: a click or a key press is needed, only http and
https are opened, and the address is given to the browser in the form that shows a look-alike domain
(punycode). A page shows where a link leads, and its docs say so.

## Copying, tried in the real window (`make gui-drive`)

- A trusted or untrusted HTML page is in a frame that is no secure context: there is no
  `navigator.clipboard`. The copy command works, but WebKit answers false for it there, so
  `copyText` goes by the copy event and not by the answer.
- A plugin's page has the clipboard after a click or a key press in it. A pick in the tab's menu is a
  click in the app's window, and by the time the page hears of it nobody may copy any more, neither
  the page nor the app. So a menu item brings its text (`copy` of `setTabMenu`), and the app
  copies it in the click.
- A headless Playwright browser does not write the Mac's clipboard, so a test there may copy.

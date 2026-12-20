# HTML pages: five findings from the live test

What was wrong in `window.cf` pages, what was decided, and what to know before changing it again.

## One failure, many watches

When the daemon goes away, `PageWatches.fail` gave every watch the same result object, and
`bridge.js` `tellFeeds` wrote the watch's last data into the result it was given. So all of a
page's watches showed the first one's data. Both ends now make their own object. `pageClient.js`
(cfView) already copied.

## What a page stores as it goes

`pagehide` is where a page saves what it must not lose, and it fires when React has already taken
the iframe out: the message arrives after the host was disposed. `HtmlFrame` now goes on hearing
the frame it showed for two seconds (`files/lastWrites.ts`), and a disposed host takes `cf:store`
and nothing else. Origin and nonce are checked as before, and the daemon still decides about trust,
so a sandboxed document's last write is refused also while the user is trusting the page.

In the native window a trusted page in a tab is a WKWebView, and nothing that a page posts as its view
closes arrived. `leavePage:` hides the view at once, has the page's isolated world dispatch `pagehide`, waits
until what the page posted has come through, and then closes it, or after 500 ms if the page is busy.

Not kept: a write made as the app quits or its whole window reloads, as what would hear it goes too.
The guide says to save as the user types.

## The native relay had an old list

`pageHost.js` lets only named messages out of a native page. Its list was older than `cf.read`,
`cf.watch` and `cf.invoke`, so in the native window those calls of a trusted HTML page in a tab were
never answered, and the old-page notice (`cf:gone`) never came. No browser test can see it, as the dev
browser uses iframes. `directPlugin.test.ts` now passes every message type that `bridge.js` and
`frame.js` post through the relay: a new one that is missing from the list fails there.

Checked with a small offscreen program that links the real `pageview_darwin.m` and `pageHost.js`: before,
only `cf:hello` arrived, and nothing after the close; after, the reads and watches arrive, and then
`cf:bye` and three writes, one of 100 kB, with the view gone within 150 ms; a page busy in a loop is
closed at 500 ms. It was not run in the app's own window.

## An untrusted page's storage

`cf.storage()` threw at once in an untrusted page, which took the page's script down with it. It now
gives an empty store, and each write is put back and rejects `untrusted`. Calling it before
`cf.ready` still throws: that is a mistake in the page, not a refusal.

## Pages written for v0.29

There `cf.run` rejected and `cf.fetch` gave `ok` for a 2xx. An old page reads any resolved call as
success, so at `/cf/bridge.js` both reject when they fail, with the same `code` and message, before and
after Dismiss. An HTTP error status rejects too: its `ok` would otherwise be true by the new meaning.
What works keeps the new shape (`data`, not `json`): translating it would be the compatibility layer
that section 13 of the architecture rules out. `cf.read`, `cf.watch` and `cf.invoke` came after v0.29 and always give results.

## Names in error texts

The "unknown action" texts named `code-foundry capabilities`, which does not exist. No command lists the
actions, so they name the plugin skill's reference; reads are in `data.list`. `src/api/wrongNames.test.ts`
checks that each command named exists and that the reference has every action.

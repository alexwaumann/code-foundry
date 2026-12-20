# Plugin pages over a restart, a sleep and a long GitHub queue

## A page stays while its stream retries

A page used to be taken down as soon as its WatchSurface stream failed, and a tab whose
view a plugin provides showed the app's own view meanwhile. After a sleep or a daemon
restart every open page was a new document: what was typed in it was gone.

`SurfaceEntry.away` (`gui/frontend/src/stores/pluginSurfaces.ts`) says that the stream broke
off under a live page. The page stays mounted while it is set:

- It is set only by a failure on the way to the daemon (`isTransportError`, an abort, a clean
  end). An answer of the daemon, such as a surface that is not there, shows its notice as before.
- It holds through the states a plugin passes while it starts with the daemon: opening, and down
  while `starting`. Every other state ends it and shows its notice: crashed, failed, stopped,
  disabled, not responding, incompatible.
- A provider that is `starting` keeps its tab as long as it has a page there (`selectedProvider`).
- Meanwhile a call of the page is refused with the stream's error, since nothing can run it.

The first page after that can be of another run of the plugin: another binding, another package
session, and a version that begins again. If its files are the same, the document goes on with it.
The entry keeps the assets and the package session that the document was opened with, and
`opened` keeps the version and the binding that key its mount. The new version and binding go to
the page in a snapshot, as a new model does. Saved preferences are not read again, since the
document has them, with any later edits. With other files it is a new document.

A page that failed while the plugin was away gets another try once it is back.

A plugin that restarts under a working stream still opens a new document.

## Its watches keep still for five seconds

The page stayed, but for the two seconds of a daemon restart each of its watches said
"Code Foundry's daemon is not reachable.", and then "the page changed before this action reached
it": the stream opens again before the page has its new binding. The author guide tells a page to
show a watch's `error`, so every page printed both over data that was still right.

`PageWatches` now keeps such a failure for `quietWait` (5 s). The stream that is open by then brings
the values, and the page never heard of it. A longer outage is told as before, and each later
failure at once, until something is read again. It is in `PageWatches` and not in the page SDK, so
it holds for plugin pages, self-contained pages and pages with `bridge.js` alike, whichever SDK they
were built with. A call still fails at once: the user has just asked for it.

## What a tab remembers outlives the plugin's run

Drafts, dialog drafts and the scroll place were kept by tab, instance, page key and
`preferencesId`. The last is new for each run, so a restart of the daemon or the plugin lost
an unsent review. They are now kept by the first three. The saved preferences still go through
the binding, which the daemon checks.

A new version of a plugin can therefore meet a draft of the old one. The author reference says to
rename a `useDraft` key whose shape changes.

## The wait in the GitHub queue is not the read's

Reads of GitHub pass one line in `internal/store/gh`. A page that watches `pr.checks` for 35 rows
fills it, and the last reads used up their 15 s in the line and said "it took too long".
`slowread.WithLimit` is a time limit that stands still while `slowread.InLine` says that the read
waits for its turn. The limit of a watched or ordinary read (`maxReadTime`) is one now, and the
GitHub store marks a job's callers as in line from when it is queued until it is taken.

The 16 s that a page gives a one-shot `cf.read` and the 15 s of its RPC are unchanged. They are the
only thing that ends a call to a daemon that does not answer, which a page cannot tell from a queue.
A watch has no such limit. In the app, 35 `pr.checks` watches opened at once gave 18 timeouts before,
and none after, with the last answer at 38 s.

## Gotchas

- `runStream` watches for silence only once a stream has brought a heartbeat, which comes after
  5 s of quiet. A test that stops the daemon (`SIGSTOP`) sooner sees nothing happen.
- `PluginService.WatchSurface` sends the files of an executable's page with the first view of each
  stream, so two streams give equal files in different objects. Compare what is in them.

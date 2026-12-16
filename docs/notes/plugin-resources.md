# Live data for plugin pages

A frontend-only plugin can build a pull request queue without a background
process. See the [author guide](../../internal/skills/files/code-foundry-plugin/reference/reads.md#watching-pull-request-data)
for JavaScript, React and CLI examples. The built-in PR views are unchanged.

## Public contract

Five exact read grants cover the viewer, dashboard, branch, detail and
reviewer search. The dashboard includes its own viewer, activity and
tracked repositories. Explicit targets can be outside the linked thread.
A page needs neither a general GitHub event feed nor a credential. The shell
binds requests to the current page. The daemon checks installation, page
binding, live revision, grant and arguments before attaching a consumer,
even when the query already has a cached result.

Both one-shot and live reads use the same GitHub service projections and
refresh behavior as the app. The SDK receives plain JSON. Repeated fields
include empty lists, absent messages can be missing, timestamps are strings
and enums use their full names. `make gen` regenerates types from the five
selected response schemas. Review additions to these schemas as changes
to what each grant discloses. A drift test checks the generated declarations.

## Lifetime and limits

Subscriptions share one producer per normalized, viewer-wide query. The
key must include every input affecting the result. A resource whose data
depends on a page, space or installation would need a different key.
Subscribe to invalidations before the first read to catch changes during
a cold load. Keep current detail, branch and optional project interests
alive through the store's normal lease. GitHub still owns network polling.
A slow listener receives the latest complete snapshot. Equal successful
snapshots are suppressed. A success after an error is always sent again.
Dashboard watches also follow poll completions, including an empty first
poll and changes to timestamps alone. [Dashboard hints](preview-dashboard.md)
can warm details for a row while a live watch includes it.

Switching tabs can [retain a frontend document](preview-webview-cache.md).
Existing resource and event subscriptions can run for another 15 seconds.
The shell then stops those streams and resubscribes on return with the same
document IDs. Render each initial snapshot as a replacement. One-shot
reads do not rerun automatically and events during the pause can be missed.

Unsubscribing, closing a document or stopping a plugin releases its
subscriptions. Removing the last listener cancels the producer and drops
the shared value. The shell reconnects live streams. Design checks take
one read per subscription so captures can settle. Reads can be cancelled
individually. A page can have 16 watches and eight concurrent calls. Opening
a watch counts against the existing 32 calls per second per plugin.
Arguments are capped at 8 KiB and each result at 2 MiB. An oversized value
fails explicitly. [Diff and file reads](preview-files.md) are separate, bounded one-shot
operations. Large queues still need evaluation.

## Verification

In an isolated macOS app, grant viewer, dashboard, detail and reviewer
reads to a standalone page. Subscribe on load, display a real PR and
compare the checks with the CLI read of the same target. Cancel a search
and check that a branch read without its own grant fails. Run the design
check at both widths and in both themes. The store tests also cover shared
subscriptions, a change racing initial load, stale pages, limits and cleanup.

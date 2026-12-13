# Direct rendering for generated HTML

On macOS, open a generated page in a file tab, a page tab or an expanded
thread card to run it as the top document in its own WebKit view. The
inline card stays embedded. The file tab, card and expanded page use the
same per-file `cf.storage` when the bridge has access. WebKit's data store
is temporary and private to this view. Use the bridge for durable state.

## Which document runs

* An ordinary [verified generation](artifact-identity.md) of up to 16 MiB
  uses its existing preview URL. Relative scripts, images, styles, the
  page library and network resources work as before. The file tab says
  **Trusted** alongside the current Code Foundry access decision.
* A verified entry that opts in with `<!-- cf:artifact -->` uses the
  [self-contained SDK renderer](artifact-requests.md). It can request
  capabilities. Ordinary pages have no SDK connection.
* Other ordinary files, including unverified edits, larger entries and
  previews from a daemon without `direct_preview`, use the existing
  sandbox. Opening or showing a file in a thread never selects direct
  rendering. The user can [trust a file](trust-this-page.md) explicitly.

Rendering and legacy bridge access are independent. Verified generated
pages keep the thread ownership and per-file Allow rules. Untrusted
previews cannot borrow these grants, and a manually trusted ordinary page
needs a separate bridge approval. Only the entry document is verified.
Scripts that it loads from a local file or the network run with the page's
access. Keep sensitive SDK features in the self-contained renderer.

## Loading and navigation

The daemon advertises `direct_preview` when it can serve the verified
entry. WebKit sends the document ID as `X-Code-Foundry-Document` on the
initial request. The preview server applies its usual grant and path
checks and [rechecks the document](artifact-document.md). It injects the
theme and frame helper into the captured bytes without reopening the file.
The response echoes the ID. The ID is public and grants no access.

A new native view accepts only the expected main URL, HTTP 200, HTML
type and matching document ID. A failed check stops the load. Refresh to
obtain a new grant. The isolated host script accepts only the main window's
preview messages and has no plugin SDK port. Reloading a watched asset
repeats verification. A link to another local document within the grant
opens a fresh sandbox without the original bridge or permission controls.
**Back to original** rechecks the entry.

## Native verification

Use a scratch home with an ordinary generated page, a relative script
and a link to a second HTML file. Display whether the window is top-level
and save a counter through `cf.storage`. Check the counter in the file tab,
inline card and expanded card. Switch themes, edit the script, follow the
link and go back. Edit the entry outside Code Foundry. The trusted label
should disappear and the document should be embedded again.

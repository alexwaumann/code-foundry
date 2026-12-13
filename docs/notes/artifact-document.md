# Loading the verified HTML document

The host needs to know which document it delivered before it can associate
an SDK request with [saved permissions](artifact-permissions.md). A preview
URL can serve different bytes between a metadata lookup and navigation.

| Field | What it identifies | When it changes |
| --- | --- | --- |
| `artifact_id` | The artifact that owns the decisions | A new creation |
| `document_id` | A verified edition of the HTML entry | A new creation or a verified change to the file or its bytes |
| `revision` | The review the user saw | A change to the document or a saved answer |

A verified edit keeps the artifact ID and its decisions. Editing A to B and
then back to A produces a third document ID, so an old view stays stale.
Records written before document IDs derive a stable value on read without
a migration. Opening an arbitrary file does not create a record.

## Reading the entry

1. Read `PageAccess` for the canonical path and both IDs. The metadata call
   omits the body. The permission review includes the same document ID.
2. Request `PageService.GetPage` with that path and `document_id`. The daemon
   captures the bytes as it hashes the open file and rechecks the file and
   generation. A mismatched document fails. The 16 MiB ceiling matches the
   preview server's limit for modifying HTML. Larger files can still preview.
3. Check the path, both IDs and presence of `artifact_html`. Empty HTML is
   valid. An older daemon that omits the body cannot serve a verified entry.
   Never substitute a second read from the preview URL.

The Permissions panel closes on a new edition and discards late reviews.
Changing an answer keeps the same edition and refreshes the panel in place.

## Scope

This read covers only the entry. It grants no capabilities and vouches for
no sibling scripts, frames, redirects or later navigations. The host uses
the delivered entry for [SDK permission requests](artifact-requests.md)
and retires the channel on replacement. The legacy bridge is unchanged.
Protected operations will also require checks on each call and cancellation
of revoked subscriptions.

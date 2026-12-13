# Recognizing generated HTML

A thread can open a report it found on disk. That links the report to the
conversation but proves nothing about its creator. The old ownership ledger
also records edits as writes, and showing the page again can replace the
record of a write. Neither the ledger nor the old bridge approval can
establish an [artifact identity](artifact-capabilities.md).

## Creation and continuation

- The live thread observes a Write tool call and its successful structured
  creation result. The absolute HTML path must match the tool input. The
  store resolves it through the existing page guards and verifies the bytes
  against the result before assigning a random ID. The daemon can also
  identify its own newly placed welcome page from the embedded source.
- A live Write update, Edit or MultiEdit can continue that identity across
  an atomic save. The host must have identified the file when the call
  began, the reported original must match the stored digest, and the
  resulting file must match the expected output. Ambiguous changes are
  left unverified. The live result is processed before the transcript's
  256 KiB cap. A replay has no authority to register a page.
- Older files, HTML produced through unobserved shell commands, and pages
  merely found in a thread directory remain unverified. No history is
  backfilled. A user can [trust an external file](trust-this-page.md) separately.

## Lifetime and limits

The daemon stores an opaque ID, a file identifier (device, inode and
birth time), byte count and SHA-256 digest in an atomic host record beside
the file's existing storage. Page scripts can edit only their own storage
object. Removing a thread removes its ownership and leaves the identity
of a surviving file intact. The existing cleanup for missing files also
cleans up these records.

The record is keyed by the canonical path. A copy, a move to another
path, a replacement inode or unverified changed bytes fails the match.
A symlink to the same file resolves to the same identity. Matching covers
the HTML entry only. It cannot attest to other scripts or assets loaded
by the document.

Use `code-foundry page get <absolute-path> --json` to see `artifact_id`
when the current revision matches. The field is also available through
PageAccess. It grants nothing. A manually trusted document has the same
kind of ID and reports `trust_state: manual`. Only a verified creation
can continue its identity through a live tool edit.

[Direct rendering](trusted-html-rendering.md) rechecks the document and
serves the bytes captured during that check. [SDK requests](artifact-requests.md)
use the host's live binding to the active document. A cached ID, a path
or a script sending an ID cannot establish trust.

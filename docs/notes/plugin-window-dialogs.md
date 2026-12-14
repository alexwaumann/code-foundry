# Window dialogs and Pull Requests Preview 0.10

An installed document can register named confirmations and composers through
`view.dialogs`. See the [authoring guide](../../internal/skills/files/code-foundry-plugin/reference/pages.md).
The registration lives in its document. Opening it sends a bounded snapshot
through the existing page port. The shell validates the caller, live binding,
revision, input gesture and fields. It owns the overlay, attribution, keyboard
handling, microphone and fixed readable light and dark colors. Arbitrary
plugin markup stays in WebKit. Custom local controls and anchored pickers
can still use portals within the pane.

One prompt can own the window. The confirmation queue waits for it.
Hiding, replacing, cancelling or detaching the document closes the prompt.
Cancel never returns the text. A composer with a draft context keeps up to
eight named drafts in that tab's in-memory state. Context changes require
acknowledgement. After a confirmed submission, a package is responsible for
saving a retry copy until its operation succeeds. A dialog result can initiate
one immediate action on the same visible document. This grants no new
capability and cannot sign off a host confirmation or credential operation.

## Preview

The bundled queue and detail use React and public controls. The actions
menu, compact navigation and metadata share components with Original.
Refresh stays in the menu and shows freshness or progress. Reviewer search
is attached to the plus button. Review, Comment, Merge and Auto-merge use
the window API. The merge action retains the reviewed head, checks current
eligibility and proceeds to the separate host confirmation. The preview
keeps Files and Markdown preview. The window names the requesting plugin.
Images still use only the existing image service, with initials as a fallback.
Original remains the default.

## Verification

In a scratch app, serve a synthetic PR through both the previous plugin
and the new one, leaving the real page bridge and shared components intact.
Check Overview, the open menu and the reviewer picker at 320 and 840 pixels
in both schemes. Check keyboard focus on review and merge, blank approvals,
Unicode and Markdown, cancellation and restoring the verdict and draft.
Use a stub for GitHub writes. Exercise a host command independently with
the page bridge tests, including denied, stale and replayed requests.

For the cold comparison, launch each fixture through its show command,
wait for the title, metadata and Markdown, and mark the second animation
frame. Close each tab before the next launch. Alternate order, discard a
warm-up pair, then compare sixteen pairs. At each opening sample RSS of
the single newly observed WebKit content process over 60 MiB shortly after
paint. This is an estimate of per-document resident memory. It does not
measure whole-app physical footprint, network time or warm switches.

Compared with 0.9.1 on the same host, shared controls cost about one frame
on a cold open and about 14 MiB of WebContent RSS. A separate offscreen PNG
comparison obscured the small time difference. Evaluate the live workflow
before changing defaults.

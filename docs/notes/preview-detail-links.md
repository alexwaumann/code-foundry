# PR conversations, activity and verified links

Pull Requests Preview 0.7 stays optional. The bundled frontend and editable
copies share the same [public commands](../../internal/skills/files/code-foundry-plugin/reference/navigation.md#pr-detail-links)
and permission review. Both new commands also require a detail read grant.

## Destinations

`pr.branch.copy` accepts a PR and its expected full head SHA. The daemon
checks the head in the current detail and supplies the branch name. The
page never supplies clipboard text. The existing `pr.link.copy` shortcut
is ⇧⌘C, including in a standalone plugin tab.

`pr.link.open` accepts an HTTP(S) candidate. The daemon resolves the PR
through its normal detail service. A check, comment permalink, commit
page or Markdown link must match. Markdown is parsed as GFM. Text in
code blocks, raw HTML and image sources do not qualify as destinations.
If the server parser and the renderer disagree about a link, opening
fails. Use **Open on GitHub** for the original.

The host window handles the launch. Anything outside the HTTPS GitHub
origin requires a guarded question showing the destination and caller.
The question expires after 90 seconds and closes on disposal. Approval
rechecks the destination and grant before launch. A successful gesture
returns null to the document.

Ordinary PR links open tabs. A standalone preview opens its own Review
surface. A hosted preview respects the selected PR provider. A link into
the PR already on screen or a modified Markdown click keeps the original
URL in the browser. The SDK's optional relative base and modified-click
handler leave existing renderers unchanged.

## Presentation differences and verification

Overview has independently collapsible Description and Comments. The
conversation orders threads by their first reply and keeps replies
together. Activity shows the opening, commits, comments, reviews and final
state. Each view retains its own sort direction. The list mounts the last
entry on End so WebKit can reveal it before measuring every preceding row.

The plugin shows a timeline rail, reviewer and comment avatars and inline
images. The host verifies each image against the PR. Unsupported sources
fall back to initials or alternate text. Narrow panes place checks,
reviewers and labels above the conversation. Current thread locations
jump to the correct side of the patch in Files. Outdated or unpositioned
threads open the host diff at the file.

Compare the two views using the same isolated macOS app and synthetic PR.
Test a linked PR, cancellation of a browser prompt, opening a review thread
in the diff, independent ordering and the merged event. With 700 comments,
test Home and End on both the conversation and activity. Check 320 and
840 CSS pixels in both themes. Exercise clipboard and browser completion
with recording test doubles. Functional checks leave the matched timing,
memory and usability comparison to the evaluation step.

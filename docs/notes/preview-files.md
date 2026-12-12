# Files in Pull Requests Preview

Version 0.5 adds file inspection to [step 7](../PLUGIN-ROADMAP.md#replacement-evidence).
The plugin remains optional. Review the two new permissions when upgrading.

## Workflow

Choose **Files** in the review page to load the patch for this head.
Filter by either side of a rename. Select a file to see its changed lines,
switch between **Unified** and **Split**, or use **Show context** to fill
in unchanged regions. A changed head or base unmounts the old patch and
cancels outstanding reads. The filter and selected path are tab drafts.
The split preference belongs to this PR.

**Open diff** goes straight to the selected path in the full viewer.
The top-level **Diff** resumes the file already open. A new diff tab
prefers the PR's pane when the layout allows it. An explicit target pane
still wins. The existing tab keeps its thread link and space.

## Public reads

The [author guide](../../internal/skills/files/code-foundry-plugin/reference/pages.md#reading-patches-and-files)
covers the SDK. Each operation is a cancellable one-shot read. Watching
the detail supplies a new head when needed. A read uses the signed-in
account's existing PR data and the host's local Git and GitHub caches.

| Grant | Scope |
| --- | --- |
| `pr.diff` | Unified patch for an explicit PR and full head SHA. Up to 4 MiB, possibly truncated at a whole line. |
| `pr.file` | Any repository-relative path at an explicit PR head, including unchanged files. Up to 1 MiB. The host gets the fork repository from the PR. |

The first diff read verifies the head against the host detail. Each part
checks the head in the diff cache. A SHA-256 revision covers the target,
base, head, truncation flag and exact patch bytes. A changed revision
invalidates continuations, even when the head stays the same. Up to four
1 MiB parts fit the normal 2 MiB result budget individually after base64
encoding. One streaming decoder handles a UTF-8 character across parts.
A file needs only one result. Empty, missing, binary and truncated files
are distinct outcomes.

The optional SDK parser loads on demand. It uses the same parser as the
app and returns plain file, hunk and line data. No renderer state crosses
the bridge. The plugin checks every hunk against the head copy before
adding context. Unchanged lines on both sides come from that verified
copy. The base branch tip can differ from the merge base used by GitHub.

For a pinned PR page watching its own detail with permission to open
the diff tab, the host uses its normal delayed diff warmup. It waits for
a fresh detail, respects the prefetch backoff and releases interest on
completion, unwatch or disposal. A list, another PR or an offscreen
capture cannot trigger this optimization. The plugin gets no source
bytes until it requests them separately.

## Differences to evaluate

The original has a dedicated diff tab. Preview also offers an inline
reader. It wraps long lines and uses plain text, full context on demand,
virtual rows and 2,000-row pages. The separate host viewer retains its
syntax highlighting, incremental context expansion, rail and review
dialog. The two viewers have independent presentation preferences.
The new grants are broader than navigation alone. Authors who only
want to open the viewer can keep just the navigation grant.

## Verification

Use a scratch app and a synthetic GitHub service. Check filtering by old
and new paths, binary and truncated results, a pure rename, a missing
head file, a changed head, expansion, split and unified views and reuse
of the selected path after a round trip through the original viewer.
Test the four-part read in WebKit and both themes at 320 and 840 CSS
pixels. Include large patches and the dedicated diff tab in the matched
benchmark. Functional verification alone cannot establish performance.

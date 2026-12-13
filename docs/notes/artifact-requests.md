# Asking for permissions from an HTML artifact

A verified, self-contained HTML artifact can request a batch of permissions
on startup. Try this in a new HTML file created by a [live Write
tool](artifact-identity.md). Put the marker first, before the doctype.
Open it in a tab or expand it inside the conversation on the Mac.

```html
<!-- cf:artifact -->
<!doctype html>
<title>Review queue</title>
<p id="status">Open this page in Code Foundry to review access.</p>
<script type="module">
  const access = window.cfView?.permissions
  if (access) {
    const status = document.querySelector("#status")
    const groups = ["pr.read", "projects.read"]
    function show(answers) {
      status.textContent = groups.every(group => answers[group] === "allow")
        ? "Access approved"
        : "Access is limited. Review this artifact’s Permissions."
    }
    const result = await access.request(groups)
    if (result.ok) {
      show(result.data)
      access.subscribe(show)
    } else {
      status.textContent = result.error
    }
  }
</script>
```

The SDK returns a decision for every requested group. A successful request
can include denials. Check each value. The optional subscription receives
the current decisions for groups requested by this document. An empty
object clears earlier decisions if verification fails. Call the function
returned by `subscribe` to stop listening.

An approved `pr.read` lets the artifact [read and watch PR resources](artifact-resources.md).
Artifacts can also [read thread summaries, project and workspace lists,
and PR checks](artifact-reads.md), [subscribe to live events](artifact-events.md),
[act on threads and pull requests](artifact-actions.md) and
[open PR tabs and task dialogs](artifact-navigation.md). The daemon
checks each operation independently. A full tab can also request
[Keep active while open](active-artifact-tabs.md) for ongoing reads
and subscriptions.

## How the prompt works

- The host reviews the whole batch against its catalog. Only unanswered
  groups appear. Allow or Deny saves all displayed choices together.
  Previously saved answers stay in place, even when the user answers
  differently for the new groups. Use [Permissions](artifact-permissions-panel.md)
  to change individual decisions.
- Dismissing the prompt cancels without recording a denial. That document
  cannot prompt again until reloaded. Only one request per document can
  be pending. Split panes take turns and read the latest answers when
  their turn starts.
- A page event refreshes an open request. The host discards stale clicks
  and never resubmits a rejected write. Closing or replacing a document
  cancels its outstanding review. A click already submitted can still save.

## Rendering and compatibility

The marker selects the renderer for a verified creation or edit. Adding
it to an external file grants nothing. The host reads the [verified
entry](artifact-document.md), checks the marker again and mounts the HTML
through the same [direct WebKit renderer](direct-plugin-webkit.md) and
private MessagePort as plugins. The host supplies the path and both IDs.
No plugin instance, backend, package assets or legacy bridge are attached.
The SDK loads before author scripts. Use inline CSS and JavaScript, data
images and optional host SDK imports. The document cannot load adjacent
files or arbitrary network scripts. A failed load offers Retry.

[Unmarked verified pages](trusted-html-rendering.md) load directly at
their preview URLs with relative assets and their existing bridge
behavior. Inline cards still use their normal renderer. Include
an inline fallback as in the example. Installed plugins continue to
declare their permissions in the manifest.

## Verification

Use a scratch daemon with the same dashboard open in a tab and expanded
in a thread. Change one group from the CLI while the prompt is open,
accept the remaining groups and check the result in both views. Change
a saved decision in Permissions. Both subscribers must update without
reloading either document. A replacement file loses the original identity.

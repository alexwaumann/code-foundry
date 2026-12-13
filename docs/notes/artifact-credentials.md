# Private credentials for HTML artifacts

A [verified SDK artifact](artifact-requests.md) can ask the user to save
a credential in the macOS login Keychain. Its [plugin counterpart](page-credentials.md)
uses the same two methods. Both are standard. Neither requires a permission
request. A file opened in a thread does not acquire this API just by opening.

## Authoring

Wait for the first `cfView` snapshot. Use a non-sensitive name such as
`tracker-token` with 1–128 ASCII letters, digits, dots, underscores or
hyphens. Up to 64 names belong to one artifact. Each native submission
accepts 1–1,800 UTF-8 bytes.

```js
const { credentials } = window.cfView
const status = await credentials.status("tracker-token")
if (status.ok) button.textContent = status.data.saved ? "Replace key" : "Save key"
button.onclick = async () => {
  const result = await credentials.configure("tracker-token")
  if (result.ok) button.textContent = "Replace key"
  else if (result.reason !== "cancelled") notice.textContent = result.error
}
```

Call `configure` directly from a click or key press. The host names the
file and key in a secure sheet. Replacement starts with an empty field.
Both methods accept an optional second argument of type `AbortSignal`.
They require a visible page even with **Keep active while open**.
Hiding or closing a page cancels pending input.

Setup returns a saved flag. Status can also include a connected origin. JavaScript cannot
list, read or delete credentials. Users can review names and remove keys
in **Permissions**. The host's index can outlive a manual deletion in
Keychain Access. Replace or remove the entry in Code Foundry to reconcile
it. Use [authenticated requests](credential-services.md) to read a JSON API
with a token entered for that service. Artifact keys remain private.

## Ownership and cleanup

The daemon checks the canonical file, artifact identity and exact
document before accepting the editor's revision. A verified edit keeps
the keys. An edit that drops the SDK still allows removal in Permissions.
An unrelated replacement at the same path has no access, even with
identical HTML. Tabs, WebKit processes and thread ownership have no
effect on ownership.

The host uses a distinct Keychain service for artifacts in each config
home. The host records the key name, opaque reference and any approved origin.
Each write creates a fresh item and commits the reference only if the
review still matches. A stale writer discards its own item. The old item
is retired after a successful replacement or removal.

A marker in host storage lets startup retry interrupted cleanup without
reading values. If Keychain deletion fails, the user sees a warning on
removal and the retired key is already unavailable to the artifact.
Missing files follow the existing page storage grace period of 30 days
from the last storage write. Verified creation of a new artifact at the
same path retires the prior owner's keys immediately.

# Credential entry from a plugin page

UI 2 plugin pages can ask Code Foundry to store a named credential in
the login Keychain. Every page in the installation shares the same keys.
Use a stable, non-sensitive name such as `tracker-token`. Key names can
appear in logs, Settings and the CLI. Use 1–128 ASCII letters, numbers,
dots, underscores or hyphens.

After the first `cfView` snapshot, call `credentials.status(key)` to check
for an entry. Call `credentials.configure(key)` directly from a click or
key press. Both accept an optional `AbortSignal`. A successful result
contains `{ ok: true, data: { saved: boolean } }`. Status also returns
`data.origin` for a connected service. Cancellation returns
`ok: false` and leaves the existing entry alone.

The native sheet names the plugin and key. For a replacement the field
starts empty. Save accepts 1–1,800 UTF-8 bytes. The credential travels
from AppKit to the daemon over the local socket. The page and the shell's
JavaScript receive no value. The host ignores any page-supplied owner and
checks the live binding and saved revision before writing. Hiding or
closing the document cancels pending input. Offscreen captures cannot
use this API.

## Access and removal

The editor is standard for UI 2. A Go executable needs its existing
`permissions.secrets` grant to read a value via `h.Secrets().Get`. When
it has that access the sheet tells the user. See the [ownership and
failure rules](private-credentials.md). A frontend-only plugin can use
[authenticated JSON requests](credential-services.md). When the user [shares a plugin key](credential-sharing.md),
the native editor discloses the additional access before replacement.
There is no raw read method in the page SDK.

**Settings → Plugins → Secrets** lists keys and lets the user delete
them. The CLI equivalents are `plugin secrets list NAME` and
`plugin secrets delete NAME KEY`. A status check reads the host's index.
It cannot detect a value removed directly in macOS Keychain Access.
Replace the key in the editor or delete its entry in Settings.

[Verified HTML artifacts](artifact-credentials.md) use the same API with
separate ownership and a removal control in the Permissions panel.

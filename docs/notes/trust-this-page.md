# Trust this page

An external HTML file opens as **Untrusted · Sandboxed**. It can run
scripts, load relative assets within the preview grant and use the
network. It has no Code Foundry bridge or SDK. Showing it in a thread,
opening it in a file tab and an old per-path Allow answer leave it
untrusted.

## Review an external file

Choose **Trust this page** in the tab footer or the shield on an expanded
thread card. Check the resolved path and the source of any scripts it
loads. Cancel keeps the preview sandboxed. **Trust page** opens the
reviewed entry directly in its own WebKit view. The same decision applies
to other tabs, restarts and aliases of that file.

* Ordinary HTML keeps its preview origin, relative assets and network
  access. A page loading the legacy bridge asks separately. Allow gives
  it the app-wide bridge without an acting thread, including per-file
  storage, commands and network requests through the app. Manage that
  decision under **Permissions**. Scripts loaded by the entry share its
  access. Only the HTML entry is verified.
* [Self-contained SDK pages](artifact-requests.md) use the same renderer
  and grouped permissions as generated artifacts. Adding the marker to a
  file does not grant trust or satisfy a permission request.
* Inline cards and offscreen page checks of external files stay embedded
  without either connection. Expand a card to use approved access.
  [Generated pages](artifact-identity.md) retain their existing behavior.

**Permissions → Stop trusting → Return to sandbox** drops the bridge
approval, retires the active document and suspends its SDK access,
including subscriptions. Saved SDK decisions and Keychain references stay
dormant. Trusting that exact version again discloses their restoration.
To remove individual permissions or keys, use Permissions before you
withdraw trust.

## What is remembered

The host checks a regular HTML file under the existing page guards, up
to 16 MiB. The review covers its canonical path, device, inode, birth
time, content digest and prior decision revision. The daemon checks the
file again on approval and verifies the entry on delivery. A stale click
cannot approve a different revision or replay a previous answer.

An external edit or replacement returns the preview to the sandbox.
Restoring identical bytes on the original file restores its match unless
the user withdrew trust. A different inode, a move or a copy needs its
own review. Manually trusted files never count as observed generations.
Trusting a changed file creates a new identity and retires the previous
identity's credentials and permissions after an explicit warning. Legacy
`cf.storage` remains per path. External files need separate bridge
approval to access it.

The host and a CLI outside a thread can run `page.trust.set`. Inspect
`code-foundry page get <path> --json` first. Use the current
`trust_revision` for `--revision` and choose `--action trust`,
`untrust`, `allow-bridge` or `deny-bridge`. Check `trust_history`
before trusting. The value `restore` reactivates saved access and
`replace` removes the old version's saved access and keys. The older
owner and consent fields describe the legacy ledger. The preview checks
`trust_state` before using that ledger. Older daemons without this field
keep their previous behavior.

## Verification

With a scratch home, show an external file in a thread and open it in a
tab. Verify that its script cannot access storage. Trust it, allow its
bridge, then edit the file externally. Check that the next preview has
lost the bridge. Repeat with an SDK dashboard, approve several groups,
stop trusting it and review restoration on the same version. Replace the
file while the review is open and verify the previous click cannot apply.

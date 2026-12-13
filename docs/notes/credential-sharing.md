# Sharing a plugin credential

A plugin backend with `permissions.secrets` can request access to one
existing key owned by another enabled plugin. The owner can be frontend-only.
The new host capability is `secrets.share.v1`. The existing protocol version
and the behavior of private Get, Set, Delete and List stay the same.

## User review

**Settings → Plugins → Credential sharing** appears when a request exists.
Pending requests expand on first review. Each row names both plugins,
the key and one operation. Choose **Deny**, **Allow reading** or
**Allow replacement**. Revoke an allowed operation directly or review a
denied one to change your mind. Requests are asynchronous. A plugin can
direct the user here during setup without blocking startup or interrupting
the user with repeated dialogs.

- Reading gives a backend the raw value. Revocation cannot erase copies.
- Replacement lets a backend overwrite an indexed key without reading
  the previous value. It gives no ability to delete or list another
  plugin's credentials.
- Both operations need separate decisions. Approving one does not
  implicitly approve the other. Decisions apply to the key through rotation.
  The [native editor](page-credentials.md) describes additional access
  before a user replaces the value. Any change to those grants invalidates
  a submission from the old sheet.
- Disabling either participant suspends access. Same-source upgrades,
  restarts and re-enabling preserve the decision. Deleting a key, uninstalling
  either plugin even without purge, or changing its source through takeover
  clears the applicable requests and decisions. Reinstalling starts fresh.

## Host contract

The backend calls `h.Secrets().RequestAccess(ctx, owner, key, operation)`.
It returns `SecretPending`, `SecretAllowed` or `SecretDenied`. Check again
when the user retries the operation. Use `GetShared` with `SecretRead`
and `ReplaceShared` with `SecretReplace`. Each call checks current access.
The host accepts up to 64 distinct decisions or requests per recipient.
The SDK test harness supports synthetic values and revocation through
`plugintest.SharedSecret` and `SetSharedSecret`.

The host stores only decision metadata in `plugin-data/.credential-shares.json`
outside all per-plugin data directories. It writes atomically with private
permissions. Both install origins, both names, the key and the operation
must match. Settings acts on a single-use review ID. Requests originate
from the connected backend. A Settings window can deny or revoke while
a plugin is stopped. Changes invalidate other open reviews.

Credential operations lock both installations in name order and check
the live actor and current grant after waiting. Revocation waits for an
already accepted operation to finish. Deletion clears access first, so a
failed Keychain deletion can leave a private key with no shares. A new
key cannot inherit the previous key's grants.

These checks govern the public host API. As with [private
credentials](private-credentials.md), native executables run with the
user's OS privileges. Only grant read access to backends you trust.
HTML artifacts and page JavaScript have no shared-value API. Authenticating
a request to a specific service without giving the caller raw access is
a separate capability under development.

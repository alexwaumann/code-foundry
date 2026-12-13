# Private plugin credentials

A plugin's name and install source identify the owner in a Code Foundry
home. The Keychain holds the value. SQLite records the plugin, key and
update time. The existing [install rules](plugins-8-secrets-hardening.md)
keep this data on a same-source update and require a purge for a different
source to take over a name with retained data.

## Running installation

The host serializes credential operations for each plugin name, including
form submissions, user deletions and the entire list-and-delete pass during
a purge. A takeover stops the old backend before purging. An accepted
write can finish and the purge will see its result. A waiting backend
must still be the current enabled instance when its turn comes. This
also works during initialization. A form must still belong to the live
connection that validated the action. A queued user deletion fails if
the loaded plugin's source changes while it waits.

The manager releases its registry lock before Keychain I/O. Other plugins
can continue. A waiting call can be canceled. Never wait for the manager's
lifecycle lock inside a backend call because shutdown can hold that lock
while waiting for the backend.

## Failure handling

After a successful Keychain change the host gives SQLite up to ten seconds
to finish even if the caller disconnected. If the first insert fails, the
host tries to remove the unrecorded item. If an existing key's timestamp
update fails, the host reports an error and leaves the new value in place.
Delete errors report the exit code and omit the command's output.

A crash can still interrupt a change between the two stores. A read requires
both an index entry and a Keychain value. A user can delete a known key
even if the index row is missing. Bulk purge can only enumerate recorded keys.

## Public SDK boundary

An executable with `permissions.secrets` can still read its own raw values.
The checks here govern the host API. An installed native executable runs
with the user's OS privileges.

[UI 2 plugin pages](page-credentials.md) can check for saved keys and open
the native editor. [Verified HTML artifacts](artifact-credentials.md) use
the same interface with a separate Keychain service.
For sharing, bind each revocable grant to a specific owner, key and recipient.
Keep permission to authenticate a request to an approved service separate
from permission to read or replace a credential. Sharing and authenticated
requests are planned.

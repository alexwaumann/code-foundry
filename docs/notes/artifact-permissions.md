# Reviewing artifact permissions

The daemon can remember capability decisions for a
[verified HTML artifact](artifact-identity.md). These commands power the
[Permissions panel](artifact-permissions-panel.md).
Recording an answer does not enable any new page APIs. The existing page
bridge and its own consent rules are unchanged.

## Review and change

From a CLI outside a thread, review the groups a dashboard needs together.

```sh
code-foundry page permissions get "$page" --request pr.read --request background.active --json
```

The result has an `artifact_id`, a [document ID](artifact-document.md),
a `revision` and a list of groups with
host-provided descriptions. Every prior decision appears as `allow` or
`deny`. Only requested groups without an answer appear as `ask`. Omit
`--request` to see just the saved answers. Reading never records a request.

After reviewing, use the returned ID and revision to answer in one write.

```sh
code-foundry page permissions set "$page" --artifact "$id" --revision "$revision" \
  --allow pr.read --deny background.active --json
```

Repeat either flag for more groups. To revoke, use the latest revision
and pass the group to `--deny`. Unlisted decisions stay in place. The host
accepts the approved subset of the plugin catalog. Terminal ownership
requires an installation. Duplicate groups, unknown names, individual
operations and plugin-only groups fail the whole batch.

## Lifetime and enforcement

The host writes decisions beside the creation evidence in the same atomic
record, outside page storage. Verified edits keep decisions. New creations
get a fresh identity and no decisions. Missing or externally changed files
cannot use the record. The existing page storage sweep cleans up missing
files after its retention period.

A changed answer or verified edit rotates the revision. Two windows can
review at once. After one changes a decision the other must review again.
A change publishes the existing page event for the canonical path. An
unchanged answer leaves the revision and subscribers alone.

The commands accept the app's own controls and a CLI outside a thread.
They reject a page, plugin, unknown caller or thread CLI even with
confirmation. As with [user-only settings](settings-user-only.md), caller
context is a routing check. A process running as the user can change its
own environment.

When connecting the SDK, the host must bind the active document to the
verified bytes it served, authorize each operation and stop affected live
subscriptions on revocation. The review snapshot and IDs confer no authority.

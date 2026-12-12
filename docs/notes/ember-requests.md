# Ember requests across epochs

A request groups work in Ember's one resident chat. Its id is the original
delivered user item's id. Chat stays ungrouped until Ember or the user names
that item explicitly. Wakes, other senders, nested work, streaming items,
queued messages, failed deliveries and cancellations cannot anchor requests.
A steer becomes eligible when read. An attachment without text counts too.

## Find and resume work

Use the private commands as the user or from the resident CLI.

```sh
code-foundry ember request messages redesign --from 2026-10-20 --to 2026-10-20
code-foundry ember request add <item> "Search redesign"
code-foundry ember task add "Search results" --request <item>
code-foundry ember request link <item> --task <existing-task>
code-foundry ember request link <item> --item <later-message> --decision
code-foundry ember request list redesign --from 2026-10-20 --to 2026-10-20
code-foundry ember request show <item> --json
```

Both searches use inclusive local calendar dates. Messages use the send date.
Requests use the original ask's date even if work continued later. Both default
to 20 matches and take `--limit 0` for all. The request search includes linked
messages, task ids and descriptions, branches, outcomes, workers and reports.
The detail includes the full user text and each current task with its worker.
Use `--json` for full reports. A seed lists recent groups and delivered user
item ids. The live CLI can reach older, closed work beyond the seed's limits.

New top-level tasks accept `--request` on `task add` and `task start`. Link
existing tasks before `task start --task`. Linking any piece links its whole
parent group, including future pieces. Conflicting links fail. A worker still
uses the task id as its thread creation key. Existing `cf-task://` links keep
working and never create associations.

An exact first line of `Continue request [<id>]` or `Review request [<id>]`
followed by a newline and a body links a delivered message to that request.
Reviews are decisions. `Review task [<id>]` addresses the named task, visible
through `request messages <id>` even for ungrouped work. It follows the task
when the group is linked. Approval grants no permission to merge or publish.

## Storage and updates

Ember writes titles, timestamps and explicit links atomically to its private
`residents/ember/requests.json` (0600). No migration or copied transcripts.
Marker links live in the chat itself. The original and later text come from
the resident thread and the work from the task board. An unreadable file
disables request edits and lookups, leaving tasks usable. A new root's link is
reserved before its SQLite insert. If interrupted, the unused id is dropped
on load. No task is assigned by proximity, matching text or worker activity.

WatchBoard sends summaries with root task ids and linked follow-up and decision
item ids. The resident chat supplies their text. Last touch includes linked
messages, group edits, each task's update, and live worker activity and reports.
Marked message deliveries refresh the board, with a fresh read on a dropped
event, daemon start and private CLI lookup. The mock demo links the release
notes and Wails tasks to `ember-release-020` and the user's decision to
`ember-release-links`.

Verified in a scratch daemon with the real CLI, fake Claude and a stub
consolidation. A parent and child, an outcome, a plain decision, a continuation
and a review stayed together through reseeding and restarting the daemon.

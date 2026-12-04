# A draft's picks survive a restart

A user set up a draft (model, effort, permission, Work in, project set) and restarted the app
for an update: the text and quotes came back, the picks fell back to the defaults, and the
draft would have sent another way than it was set up.

## What is kept

- The stored document (`code-foundry.shellDrafts`, shell/composerDrafts.ts) gains `records`:
  `{ texts | threads | spaces: { [id]: DraftRecord } }`, the same kinds and ids as the text maps.
  A `DraftRecord` is an object (`{ picks }` today), so the next thing a draft keeps (its
  attachments) is one more field of it, with no other format change.
- `v` stays 1. The field is additive: a document written before it reads as "no picks", and an
  older window reading a newer document ignores it (its next write drops the records, which only
  costs the picks).
- Only picks the user made are stored: a field that is `null` (or the default permission, which
  is a constant, not a setting) is left out and comes back `null`, so it keeps following the
  settings. Freezing today's default into a stored draft would stop it following a later change
  of the setting.
- Picks are kept for every kept text whose draft has any: new-thread drafts and a space's No
  project text. A thread's own composer has none: its model, effort and permission pickers read
  and set the thread itself (`setThreadModel` and friends), never its compose store draft, so a
  thread's record is always empty and is not written.
- When a draft is kept did not change: text, not just picks. Picks on an empty composer are not
  a draft and are not stored.

## Picks that no longer exist

- One set of rules, in lib/setupDraft.ts, shared with the setup's Edit: `keptPlace` (projects,
  workspace, worktree on disk, primary; moved out of stores/setupActions.ts placeOf unchanged),
  `keptModel` (a model no longer offered) and `keptBranches` (Branch from and a Work in branch
  against the set's git projects' branches). Edit still uses only `keptPlace`, as before.
- Each check waits for its list: the place picks for the projects and workspaces `loaded`, the
  model for the settings schema's model list, the branches for ListRefs of the set's git projects
  (asked for only when a base or branch pick came back, and only after the projects are in, since
  which projects are git is not known before). Until then the pick stays as stored: a project not
  loaded yet is not a project removed.
- A list that could not be read (ListRefs failing) drops nothing. A pick the user changed after
  the restore and before its check is theirs and is left alone (compared with what was put back).
- Branch checks apply only to a draft whose target is a project or a workspace (from its listed
  params); a like draft's and No project's composers make no worktrees.

## Gotchas

- The restored entries are keyed by compose store key and must follow the text when it moves:
  a space's text moves between `space:<id>` and `home:` as the window changes space, and a text
  copied into a new draft moves to `draft:<id>` (moveEntry and start call followRestored).
- The settle runs from the compose store's own subscription and itself updates drafts: a guard
  stops it re-entering; the nested change needs no second pass.

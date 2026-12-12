# Returning to Ember

The resident keeps the same chat, board and identity across visits. Its header opens
a private memory drawer. A delivered user message also offers a bookmark beside Copy.
The bookmark opens an editable draft. It writes nothing until the user saves it.
The shared bubble has an optional action slot, empty in ordinary conversations.

## What changed while away

- The selected conversation waits for both the board and a synced thread log.
  On departure, window blur or page hide, it records the last turn end and a map
  of task ids to progress markers in local storage for this resident. The markers
  contain no questions, reports, prompts, answers or memory text.
- On return, compare once. Count completed replies from the existing timeline
  turn and reply rules, ignoring quiet wakes and streaming text. An absent
  checkpoint gives no recap. A missing turn anchor avoids counting the whole
  conversation as new. Repeated live progress stays in the conversation.
- A worker report can change a task without closing it. Only Ember closing a
  task counts as a finish. A recap link asks the board to focus that card, even
  beyond the ten-card cap or across midnight. Subtasks resolve to their parent.
- The amber strip shows one decision at a time. A resident prompt, including a
  question passed up from a worker, already has its own controls and takes
  priority. A live worker request opens the shared request dialog over Ember.
  If only worker status has arrived, Review opens the worker. For a team member
  outside the board snapshot's named descendants, it opens the task on the board.
  Viewing never answers a request. There is no background watch per worker.

## Memory

The drawer loads on open. A saved prompt source references its chat item id,
resolved with the same plain text as Copy prompt. A missing message stays
unavailable. The editor can also start with a blank note or search earlier user
messages. Wakes, other senders, unsent messages and unread queued text are
excluded. Editing a note leaves the original transcript alone.

All mutations use commands. Undo re-adds a forgotten fact with its category,
project and source. The only path in this drawer to shared memory is an explicit
copy of a personal preference, with confirmation. It sends the preference text
alone. That copy lives independently under Settings → Memory.

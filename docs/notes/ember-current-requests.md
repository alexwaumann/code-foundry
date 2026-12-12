# One conversation, several requests

The centered flame belongs to the whole Ember pane. It starts on the empty composer and flies to a measured landing above both chat and preview. The landing shares the existing animation state and finish signal with the sidebar. In a short pane the header shrinks and the requests start collapsed.

## What stays in view

The strip appears with two or more current requests. It uses only the resident's explicit board links. A request owns its top-level results, subtasks and worker questions. Unlinked work stays on the Board and retains its input alert. Conversation order keeps a request in place when its worker posts an update. With more than four, Focus, an open quick look and questions have priority. The overflow lists the others.

Completed results stay for 24 hours or until a delivered approval for that version. A current Focus stays pinned. A later revision is eligible again. Older work remains in Requests and the conversation. The strip is a view over the board and review messages, with no extra database.

## Interaction

- A click opens a quick look. It keeps the composer and conversation in place. Choose a top-level result in a multi-result request, then choose Focus or Switch focus to target a request explicitly. The handler rechecks the resident and request link on the current board before switching.
- Show in chat navigates to the original prompt. Back to main chat restores the main draft and leaves the preview available.
- A quick look with a live worker question temporarily shares that worker’s watch and the standard request panel. Responses use the worker’s request ID. The status line alone can only link to the worker or Board. Collapsing the strip brings back the dock alert.
- On return, a dismissible row links to known requests that finished in the background while the user was focused elsewhere. A session can span several switches. An already completed result or a visited request is excluded. Decisions-only mode suppresses this recap. It sends no message.

The WebKit cases use the mock daemon's board commands, worker requests and resident stream. They cover keyboard return, switching drafts, a worker answer during Focus, a background completion and narrow layouts.

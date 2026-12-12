# Returning to a request and reviewing a result

Requests is a history of work, alongside the board of current tasks and Ember’s
private memory. It reads the resident’s board and chat. Search covers the original
message and local date, linked decisions and follow-ups, and the titles, IDs,
branches and outcomes of tasks and their subtasks. The board supplies message IDs
so a decision typed in chat can appear alongside a review. Selecting either
returns to the original words in the conversation. Only loaded messages supply text.
“Last Tuesday” means the most recent Tuesday before today in the local calendar.

A task family with an explicit request anchor gets one result at that prompt’s
reply, even if no reply links the task. A live prompt or steer can carry the
result directly before the turn has a footer. When the anchor is unavailable,
the first standalone task link still works. Repeated references scroll back.

Continue puts a removable reference on the existing draft. The next successful
send clears it. The resident receives the request ID through the continuation
convention. The bubble shows the title with the original message, including any
attachment and citation chips. There’s no second composer history or worker chat.

## Review

Approve, Request changes and Feedback send an ordinary user message to
Ember with the task ID and the board result’s update timestamp. For a subtask,
its parent supplies the request ID. A legacy result can be reviewed by task ID
alone. Approval accepts the reported result. It grants no permission to publish,
merge or deploy, and never responds to a tool permission prompt.

The visible receipt comes from the resident conversation. An unread steer stays
queued, a dropped message contributes no decision, and a comment preserves an
existing verdict. A changed board result needs another review. Each decision applies to
the saved task snapshot. Unreported edits to a live worktree do not change it.
The controls send feedback through chat and leave GitHub reviews untouched.

# Follow-ups in Ember

Ember keeps one conversation. A scheduled check belongs to a request, even if
that request never spawned a worker. The board stream supplies agreements,
reviewable proposals, results and errors. The journal, agenda and current
request strip all read that stream. The UI never starts a timer to do work.

See [the store](ember-followup-store.md) for persistence and recovery, and
[the commands](ember-followup-commands.md) for caller restrictions and batch
selection. The resident skill teaches the model how to propose changes in
response to a message. An example is “Move tomorrow afternoon’s checks to
Thursday except release checks.” The model interprets those words. Review
shows the concrete selection, instructions, projects and local times. The
daemon checks the whole proposal at approval, even if another view edited
one of the checks while the card was open.

## Following an agreement

- The journal shows the proposal under the message that requested it.
  Approve or decline there or in Follow-ups. Each approved change keeps
  its scheduling message. The compact row opens the current details and
  the activity list preserves the earlier times.
- The header shows one clock with the nearest scheduled time and count,
  or an outstanding review. Requests always has a Follow-ups entry.
  Group by date or by project. Pin the agenda beside chat when there is
  room. Narrowing the pane keeps the same agenda open over the conversation.
  The pin preference lasts for the mounted pane.
- Only active, unresolved and recently delivered checks enter the request
  strip. Multiple checks and worker results on one request share a slot.
  A check that could not run offers Run now, Change time and Cancel.
  An unanswered decision survives until the user answers or cancels.
- One launch produces one journal group. Each member retains its own
  outcome and actions. A later answer starts a new check, leaving the
  earlier question in place. Successful deliveries leave the strip at
  24 hours on the shared minute clock and remain accessible in History.
- Continue in chat uses the same request-specific Focus draft as the
  original work. Back to main chat restores the main draft. A chat message
  about a question does not implicitly accept a choice. Use the answer
  controls to resume.

## Journal projection

The journal adds local rows to the virtual list without adding artificial
chat messages or changing Activity. An explicit scheduling item ID anchors
a review. A wake carries the exact follow-up IDs and launch revisions.
The launch time groups concurrent checks. A miss or a quiet wake with no
visible reply uses its place in time. No text matching assigns ownership.
A jump can only reach a message in the loaded conversation. The saved
activity and result remain available when the source is unavailable.

## Exercising the UI

Use the mock control `POST /__mock/ember?enabled=true&followups=upcoming`
for six checks on four projects. Other fixtures are `proposal` for a batch
move, `results` for a delivery, question and missed check, and `history`
for the same outcomes after 26 hours. The fixtures use synthetic messages.
The mock serves board updates and command responses. Actual dispatch,
restart recovery and wake limits are exercised against the Go implementation.

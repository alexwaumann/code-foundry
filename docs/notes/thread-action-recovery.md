# Thread removal, message cancellation and Undo

The GUI now checks the entire creator tree before removing a thread. The guard uses
the same depth and cycle limits as the daemon's ArchiveCascade, including archived
children and creators outside sidebar order. A fork is independent. Overlapping bulk
roots share one set of dirty files, including files put away with their tabs. Keep
editing or a failed save stops the entire command before the daemon sees it.

A successful thread.message.cancel removes the bubble. Its handler keeps the message
and loaded files through any other send on the same draft, even when the bubble
unmounts. It waits for the compose store to become idle and appends synchronously.
If the later send failed, its text, files and error stay. A temporary attachment read
failure offers Retry on a persistent notice. Retry only repeats the local restore.
A permanently missing file still produces the existing reattach notice. Pending
restores live in this window until accepted or the recovery notice is dismissed.

The daemon can answer Invoke successfully with a nonzero exit and a ThreadsResult.
For archive, snooze, remove, mark unread and move to space, the command runner reads
done and failed together. A partial put-away reports both counts on the Undo toast.
Other partial results and total refusals show a warning or error with the first
reason. The bulk menu and drops deselect only completed rows. Space moves still
wait for the last committed revision. Only successes contribute names, workers,
pins, drafts and tabs to Undo. A partial unarchive also limits follow-up work.

Undo uses the thread and layout snapshots from before Invoke because a stream update
can arrive first. It groups identical previous reminders and replays thread.snooze
once per group. Events take precedence over savedAtMs, which they also set. Only a
thread without a previous reminder is cleared and eligible to regain focus. Replaying
a reminder asks the daemon to arm it again, so a time that has passed or an event
that is no longer available can be refused. The normal error appears and the other
groups continue. Replay neither picks a next thread nor creates another Undo.

# Ember journal and Activity

The resident thread still owns the log. The journal uses the same message keys,
Markdown, attachments, chips, prompt rail, Find and citation targets as the thread.
Board request titles mark substantial requests. A Focus envelope labels both messages
in place and links to the original prompt. A queued or unsent steer cannot redirect
the reply already in flight. Back, Preview and a completed turn leave the order alone.

The header’s Activity popover reads the existing log while open. It splits turns at
read steers and includes silent wakes, tool inputs and outputs, errors, duration,
cost and model where available. Its own scrolling list expands independently.
Questions, permissions, delivery controls and failures stay accessible in chat.
The old Show work preference and per-turn controls are gone. Normal threads keep
their own folding behavior.

A result keeps its original request anchor, worker disclosure and decision receipts.
On first view, a completed result checks the newest saved version against the task
and completion timestamp. Only complete image bytes from the new side can appear.
The image follows the controls so a late load cannot move the button under a pointer.
A bounded cache avoids repeating reads on virtual remounts. Missing captures and
text results stay compact. Opening Preview removes inline captures while the pane
owns comparison, comments and approval. Clicking the picture opens the exact
file and version it shows. Open preview resumes the previous selection instead.

After a window resize, restoring Review can mount older rows whose measurements still
reflect the narrow layout. Recheck the result position and list height before focusing
its button. Stop if the user has moved focus or the registered timeline changed.

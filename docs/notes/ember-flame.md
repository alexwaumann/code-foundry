# Ember’s flame

The chat, sidebar and rail show the same resident and read the same board.
When the chat is selected, the sidebar or rail keeps a still status icon. In
other threads the sidebar or rail takes over the motion. The active thread
count sits beside the name to leave the second line for the task. An amber
wash ties “Needs input” to the worker waiting for an answer on the board.

## First message

The welcome sits on the composer until the empty conversation starts. Its
wrapper takes no space in the dock. The hands and sparks ignore pointer
events. On the first send the departing perch and the arriving header are
measured in the same React commit. The header flame animates between them
for 575 ms, accounting for the pane’s width, zoom and draft height. Opening
an existing chat starts directly in the header. The empty board illustration
peeks out of a tray once.

## Motion

Both flame outlines use matching SVG path segments so WebKit can interpolate
the tips. Each instance owns its gradient IDs. The charcoal face keeps the
eyes readable down to the 14 px settings icon. Ember looks around when idle,
follows dots on its own turn, shows a terminal prompt while workers run and
hops twice for attention. A hover smile gives way to the status even if the
pointer stays still. The mascot keeps moving under Reduce Motion by the
[existing design decision](ember-flame-c.md).

The settings switch follows the saved value. When switched off, the eyes
close, the head dips, the colour fades and two Zs lift away. The switch can
reverse mid-transition. Sleeping and secondary icons omit the looping SVG
animations.

## Finishing work

One observer per live board stream watches for the last open tasks to move
to done. It waits for workers and Ember’s reply to settle. A report alone,
an outstanding task, a cancellation, an initial snapshot or a reconnect
doesn’t trigger it. Future timers can stay scheduled. The foreground icon
plays a star hop, twirl or heart for 1.25 seconds. A shuffled set visits all
three before refilling and avoids repeating at the boundary. Only changes
are played, so opening the chat later can’t replay a finish.

The mock’s `POST /__mock/ember?enabled=true&empty=true` starts with a fresh
chat and board. The WebKit tests exercise first send, task completion,
sleep and wake, and the moving flame curves with Reduce Motion enabled.

## Working and playing

The foreground flame also reacts on the welcome perch. The hands and
sparks still let clicks through. A nearby pointer draws Ember’s eyes for a
moment. Crossing the flame and reversing direction makes it lean into the
stroke, brighten and send up a heart. A tap gets a bounce. The flame never
captures the pointer or consumes a click, so the row still opens the chat.

Ember’s own turn and its workers share a clock while the flame is live.
A short keyboard solo alternates with a squint and head shake at irregular
intervals. A sneeze can sneak in after a minute of work. A long run ends
with a stretch once Ember is idle. Returning to the window after a minute
away earns a wave. The helper flies out or comes home when the number of
working threads rises or falls on the live board. Batch changes get one
helper. A reset or reconnect sets a new baseline.

Each gesture animates the sprite once. Its animationend restores the
ordinary status, ignoring events from the paws, sparks and eyes. Attention
interrupts work poses, and finishing the board still takes priority over a
pet. The pet heart never marks the board complete.

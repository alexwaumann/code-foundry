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

## Motion: one pose rig

Until 2026-12-22 each status and gesture was a CSS animation of its own, about fifty
keyframes and two SMIL outlines. Each started from its own first frame, so a change cut:
from working to needs input the body jumped from -1.6 degrees in mid squash to -6 at full
height in one frame, and a keyboard or a paw was gone in the next. Now everything that moves
is a spring, and a status or a gesture only says where the springs should go. Anything can
start from, and interrupt, wherever Ember is.

`components/ember/rig/`, from the inside out:

| file | what it is |
|---|---|
| `pose.ts` | the values (`REST`) and their springs |
| `statuses.ts` | where each status wants them, as a function of time |
| `gestures.ts` | the gestures, as scripts: `set`, `kick`, `toss`, and `yield` seconds |
| `motes.ts` | sparks, stars, hearts: thrown once, then on their own course |
| `plume.ts` | the outline: its flicker, its height (`heat`) and how far its tips trail (`lag`) |
| `rig.ts` | `EmberRig`: all of the above stepped by an explicit `dt`. No React, DOM or clock |
| `view.ts` | writes a rig's pose to one SVG (`FlameArt.tsx`), and only what changed |
| `stage.ts` | `attachRig(rig, svg)` and the one frame loop |

`Flame.tsx` draws a rig, `LiveFlame.tsx` decides which gesture plays, `flamePointer.ts` reads
the pointer. A gesture renders nothing in React. There are no keyframes for Ember in the
stylesheets: do not add one, add a value or a script. (The three stars around the welcome's
perch still twinkle in CSS. The first flight to the header is still a Web Animation of the
element, over a rig that knows nothing of it.)

A change of status is a bridge (`EmberRig.cross`): the eyes shut, the body dips, the status
changes behind the lids 120 ms later and Ember springs back up. A newer change that comes
while the lids are closing takes the older one's place, so quick changes end on the last.
The prompt, the smile, the swirls and the `><` all open out of the shut line. Needs input
hops twice as it arrives, then holds its lean with the mark up. It used to hop for ever.

The fire takes part: it sinks with the dip, flares as work starts, flickers faster at work,
leans its tips against a tilt, and trails when the flame is carried.

What others can tell a rig (`rig.ts` has the rest):

- `become(status)`, `play(gesture, { side, count })`, `cancel()`, `peek()`, `freeze(still)`.
- `carry({ x, y })`: how fast the whole flame moves, in its own widths per second. Set it back
  to zero on landing.
- `look({ x, y })`: a direction. `watch(() => point)`: a point on the screen, asked for before
  each frame. While Ember looks at something the eyes come out from behind the prompt.
- `hold(pose)`: values from outside, over the status and under a gesture, until `hold(null)`.
- `kick(value, speed)`, `toss(mote)`.

A rig is drawn in one place. `attachRig` takes it from the SVG it was on, draws it on the new
one at once and carries on. The release it returned earlier does nothing after that, so an old
component may unmount late.

Gotchas:

- `toss` is not undone when a gesture is cut. A star already thrown fades by itself.
- A prop (a paw, the helper) is put in place with `place` only while it cannot be seen.
- `spin` rests at any whole number. Setting it back to 0 would unwind the turn.
- WebKit has no CSS filter on a part of an SVG, so the grey of sleep is on the whole SVG.
- A script's own orders reach the stage in the middle of a frame (`ticking`).
- Vitest's fake timers drive `requestAnimationFrame`, so a component test just advances time.

### What it costs

One `requestAnimationFrame` loop steps and draws every live flame: 0.10 to 0.17 ms of script a
frame for one, in WebKit (the sketch took 0.15). It stops when no flame is live, the page is
hidden, or everything is still and at rest. A flame marked `still` (the nav icon, the archive,
the row while the chat is open) draws its status in one frame. Only sleep, waking and a peek
move it, for a second or so.

### Reduce Motion

**All of Ember's motion plays with Reduce Motion on.** The user decided it on 2026-10-21 for
the flame and on 2026-12-22 for everything of Ember's: a mascot's life is not the interface
animation that setting is about. No media query and no `matchMedia` stills it. The peek and the
reset dialog had one each until 2026-12-22. The dialog's own fade is not Ember's and keeps its.

### Asleep

The settings switch follows the saved value. Switched off, the eyes close, the head dips, the
colour fades and two Zs come up. It is a status like the others (`asleep`), so the switch can be
reversed in the middle of the nod.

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
The rig itself is tested in vitest with an explicit clock: `rig/rig.test.ts`
holds every change of status, from anywhere, to a small step per frame.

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

A gesture plays once and lets go, and the springs return to the status.
Attention interrupts work poses, and finishing the board still takes
priority over a pet. The pet heart never marks the board complete.

Five taps within a second and a half make Ember dizzy: the eyes swim, the
body reels, then the head is shaken clear. After the second tap the smile
goes. More taps don't wake it early. Needs input does, and while Ember
needs you taps only bounce it. The click still does what it did.

# Ember’s flame

The window has one Ember. It lives in its sidebar row (or on the rail), and leaps into its
chat's header when the chat opens. It leaves warm coals in the row. The row's words, counts and
amber wash stay, so it still says how Ember is. The active thread count sits beside the name to
leave the second line for the task. An amber wash ties “Needs input” to the worker waiting for
an answer on the board.

## One Ember that moves

Until 2026-12-22 a still copy stayed in the row while a second Ember appeared in the header.
Now every place draws the same rig, one at a time. `components/ember/place/`:

| file | what it is |
|---|---|
| `places.ts` | the places (`PLACES`), which of them Ember wants now (`choose`), and between which it flies |
| `roamer.ts` | `Roamer`: rest, crouch, air or away. No React, DOM or clock, so vitest holds all of it |
| `flight.ts` | one way through the air: the arc, the growing, and turning round at speed |
| `trail.ts` | the sparks a flight leaves |
| `typing.ts` | `Typing`: whether the user is writing, and in which composer |
| `meal.ts`, `morsel.ts` | `Meal`: the messages Ember eats, one after another; one of them, as a chip in the air |
| `desk.ts` | what is on the page round a composer: room for Ember, its box in the air over it, the caret |
| `ember.ts` | the window's rig and roamer, tied to the stores, the page and the frame loop |
| `EmberPlace.tsx` | a place: it keeps its room, and shows the flame, coals (row, rail) or nothing |
| `EmberAir.tsx` | the layer Ember flies on, and `EmberLife`, what it does by itself, once |

The leap is 150 ms of crouch with the eyes on the target, then 540 ms on an arc. The hop home
takes 480 ms and starts at once, since the header it stood in is gone. The first message goes
from the perch on the composer to the header: 85 ms of dip and 490 ms of flight, with a bulge to
the side, since straight up there is no room for an arc. The chat never waits for any of it.

What decides:

- After every change (a place comes or goes, the selection, Ember on or off, a pane's focus) the
  roamer looks at the places there are and picks one. Nothing is queued, so the latest wins.
  The selection is read from the stores at that moment, never kept.
- A turn in the air is a new flight from the same spot with the same speed.
- A chat that has no header yet is waited for in the crouch, for 1.2 s. Then Ember gets up and
  goes when the header does come. A window that opens on the chat waits as long before it
  shows Ember in the row.
- The same place drawn anew (the chat is keyed by its reset id) keeps Ember without a flight.
- Ember grows in (`rig.sprout`) instead of flying: row to rail and back, from or to a place out
  of sight, in a hidden window, at the start, and when it is turned on. After a reset it peeks
  out of the composer, once more as the settings close.
- With two panes on the chat the focused one has Ember. With the board focused it stays.

To add a place: a line in `PLACES` with its `rank` (0 is not now, the highest wins), whatever
`Now` has to know for that, and `<EmberPlace name="…" size="…" state={…} />` where it is drawn.

Gotchas:

- A place that unmounts is measured in its layout effect's cleanup, while it is still in the
  document. A later moment is too late.
- `useWhereabouts` changes in a frame's callback and React has drawn it before that frame is
  painted (an external store's update is synchronous). A context or `useState` would leave one
  frame with no Ember.
- The perch moves in the commit that takes it away, because the composer shrinks as it empties.
  The flight starts from where the composer's edge is now.
- The layer is z 45: over everything in the panes, under menus, popovers and dialogs (50).
- The flame in the air is 64 px wide and scaled by a transform, so a frame lays nothing out.
- A blur on part of an SVG does nothing in WebKit, so the coals' glow is a gradient.

### At the composer

While the user writes, Ember sits on the composer's top edge at the right end (the place
`composer`, 50 px wide, hands on the edge) and its eyes follow the caret. What is sent it eats.

- **Writing** begins with the first key 900 ms into a run, and is over 4 s after the last key, when
  everything is erased, or with a send (`typing.ts`). It is judged at a key, so one word and a
  pause brings nobody down. A file's chip put into the text is not writing.
- **Only the user's edits count**: `ThreadComposer`'s `onEdit`, which is the editor's own `onChange`
  (keys, paste, input methods, dictation). A draft that is restored, set or cleared doesn't call it.
  `onSent` hands over the draft as it was sent. The composer knows nothing of Ember. Both are
  optional and only `EmberPane` passes them.
- **A send while it is down** is eaten there (0.33 s in the air, a gulp, a flare: 0.84 s), then it goes up.
  Sent while it is up, Ember dives, snaps the chip out of the air over the composer and is back
  in one trip. That is the one flight that ends in no place (`Roamer.dive`). The first message goes
  along on the way up from the perch.
- **Several**: three at most, the one in its mouth among them. They hover higher one behind the other
  and are eaten in turn on the same trip. Any more are sent without a chip.
- **It stays up**, and a send is not eaten, while anything waits for the user (Ember's own question
  or a thread's, so in `attention`) and where it would cover something: `isClear` looks at every row
  docked there and at the pane's edges. It looks again 10 times a second while it is down, which
  also is how the 4 s end: `Typing` has no timer. An open slash or mention menu keeps it from
  coming. One that opens while it is there is drawn over it.
- **The composer grows** and Ember goes along, since its place hangs on the edge. When the text goes,
  the edge drops and Ember falls after it (`rig.fall`).
- **The coals** glow in the header it left (`Whereabouts.out`) and the sparks stay round them, buttons
  and all: they are how you reach a thread, and must not go because someone types. Meanwhile
  (`SparkCrew.part`) a new one grows in and one that is done runs to the coals, both without
  Ember's mouth. A celebration waits until it has landed or finished eating.
- **The mouth** is used for one thing at a time: a dive waits for a spit, a welcome or a celebration,
  0.9 s at most, and nothing is spat out or welcomed while Ember is away from the header.
- A place's id has the draft's key in it. With another draft in the composer (Focus) Ember goes up.
- Its flame takes the pointer as anywhere. The wrapper cancels `mousedown`, so a tap leaves the
  keyboard and the caret in the editor.

Gotchas:

- `ComposerRow` has an invisible copy of itself as wide as the pane, for measuring. `isClear` skips
  what has `visibility: hidden`.
- The art's feet are 65 of its 72 units down, so a box on the edge reaches a little below it.
- At rest on the composer it has a pose of its own (`HANDS`), so `rig.busy` is true there and none of
  the work solos play. The prompt face comes back 1.2 s after the last key.
- Whatever puts Ember to rest has to put the crouch away too (`stand`). A chat drawn anew in the
  crouch before a dive once left it flat.
- Drive it with the page visible. A hidden window ends the writing and drops every chip.

Other flames: the settings (nav, switch, reset dialog) keep their own, being about Ember. The
empty board's tray has coals while Ember is in the chat, and its still flame otherwise. The
archive marks Ember's lines with the journal's dot.

The welcome sits on the composer until the empty conversation starts. Its wrapper takes no space
in the dock. The hands and sparks ignore pointer events, and show only while Ember is there.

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
| `spark.ts`, `crew.ts`, `sparkView.ts` | the threads' sparks: one of them, all of Ember's, and their drawing |
| `stage.ts` | `attachRig(rig, svg)`, `attachCrew(crew, draw)`, `onFrame(step)` for what moves with them, and the one frame loop |

`Flame.tsx` draws a rig, `LiveFlame.tsx` decides which gesture plays (`LiveFlame` under the
pointer, `EmberLife` by itself), `flamePointer.ts` reads
the pointer. A gesture renders nothing in React. There are no keyframes for Ember in the
stylesheets: do not add one, add a value or a script. (The three stars around the welcome's
perch still twinkle in CSS.)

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
- `mind(pose)`: how it needs you while a spark beside it is the one that asks. It counts only in
  `attention`, and a look, a hold and a gesture all go before it.
- `hold(pose)`: values from outside, over the status and under a gesture, until `hold(null)`.
- `kick(value, speed)`, `toss(mote)`. `sprout()`: grow up from the ground.

A rig is drawn in one place. `attachRig` takes it from the SVG it was on, draws it on the new
one at once and carries on. The release it returned earlier does nothing after that, so an old
component may unmount late.

Gotchas:

- `toss` is not undone when a gesture is cut. A star already thrown fades by itself.
- A prop (a paw) is put in place with `place` only while it cannot be seen.
- `spin` rests at any whole number. Setting it back to 0 would unwind the turn.
- WebKit has no CSS filter on a part of an SVG, so the grey of sleep is on the whole SVG.
- A script's own orders reach the stage in the middle of a frame (`ticking`).
- Vitest's fake timers drive `requestAnimationFrame`, so a component test just advances time.

### What it costs

One `requestAnimationFrame` loop steps and draws every live flame: 0.10 to 0.17 ms of script a
frame for one, in WebKit (the sketch took 0.15). Four sparks beside it add 0.04 ms. It stops when no
flame is live, the page is hidden, or everything is still and at rest (a spark at work never is, one
that asks soon is). A frame of flight takes 0.31 ms. The coals glow on the
same loop.
At the composer, in the development build (median of 9 runs, before and after it could go there): a key
costs 3.07 and 3.28 ms of script, a key to the next frame 9.3 and 9.7 ms, a frame 0.22 and
0.25 ms. All of it is less than two runs of the same build differ. An edit costs `Typing` two
comparisons, and the caret is measured once a frame at most and only after it moved. A flame marked `still` (the nav icon, the empty board's) draws its status in one frame. Only sleep, waking and a peek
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

## Its sparks are the threads

Until 2026-12-22 a helper flew out and vanished when the number of working threads rose. Now
Ember spits out one spark per thread. In the chat's header it stays beside Ember, on the same
floor line, until that thread stops.

- **Who has one** is the board's own rule: `lib/emberSparks.ts` reads the same sets that
  `workingThreads` and `waitingThreads` count (`threadsWorking`, `threadsWaiting`), so sparks and
  "+N" always add up to the words. A thread that asks keeps its spark. A lead waiting on its team
  has one too, since the board counts it.
- **Places** go right, left, right, left. A spark keeps its place while it lives and while there is
  room for it. The last place that fits is kept for "+N" (threads the board only counts, and those
  without a place), so a spark never makes way for it. In a narrower header there are fewer, then
  only "+N", then nothing. The room is measured between the header's two groups of buttons, never
  taken from a breakpoint. Ten sparks at most.
- **What is news** is `sparkNews(before, now)`: null for a first snapshot, a reconnect, a reset, a
  new epoch, another resident, or a hidden page. Then the sparks are just put where they belong,
  growing in. `run` in `stores/ember` tells the first board of a stream from the ones after it: the
  store still has the last board when another view opens a new stream.
- **Glad or not**: a thread that finished hops, runs home, and Ember smiles and flares. One that
  failed, was stopped, put away or cancelled, or that has no name on the board, just runs home.
- **Asking**: three hops, then it holds the "!". While the only ones that need you are sparks with a
  place, Ember puts its own "!" away, leans to the first of them and looks at it. With a reason of
  its own (its own prompt, a due follow-up, an asker in "+N") it keeps its mark and only looks.
- **In the row** the spark flies to the thread count, and one coming home leaves from there. On the
  rail there is no count, so there is only the spit.
- **In a leap** they go with Ember. To the chat they come out of the thread count, follow it one
  behind the other (45 ms behind, then 14 ms each) and hop to their places as it lands. Home they
  leave their places the same way and go into the count. In the air they are not buttons. A thread
  that starts there grows in beside Ember, and one that is done runs to it, both without a gesture:
  Ember's body belongs to the flight. The empty chat's perch has no places, so they go into Ember.
- **At the composer** they stay in the header (see there).

`SparkCrew` decides who flies when. The window has one (`emberCrew` beside `emberRig` in
`place/ember.ts`), which `EmberLife` ties to the board (`useBoardSparks`). Its sparks are placed from
Ember's feet, wherever those are, and are drawn once, where Ember is: `EmberPlace` or `EmberAir`. So
a handover changes no number, and a spark keeps its springs through it. `lift()` is Ember taking
off, `carry(feet, width)` every frame of a flight, `ground(…)` where it landed and what places there
are, `away()` no Ember on the page. In the air a spark stays where it was on the screen and catches
up, which is what makes a train of them. React renders only when a spark, a button or "+N" comes or goes. `crew.join({ rig,
play })` gives it the live Ember. `play` may refuse (attention, a celebration): then a new spark
grows in and one that is done runs home by itself. `crew.whenHome(run)` is how the board's
celebration waits for the last spark.

The art and the buttons are apart: the art flies, and the button (24 × 28 px, 26 apart) sits at the
place, in a layer of the header's, only while Ember is in that header (`HeaderSparks`). A spark's
size is a scale of its art, so growing from the row to the header lays nothing out.

Gotchas:

- The room is measured on the frame after a resize. Seating renders, and doing that inside the
  `ResizeObserver` callback made WebKit report a loop.
- The row's count can go with its last thread, so the crew asks where it is before React renders.
- Its place there is measured as Ember takes off. In the air the row's feet are not on the page.
- Tests share the window's rig and crew. Unmount, then let the clock run, or the next test gets a
  frame loop that waits for a frame that never comes.
- A thread that ends before its turn to be spat out never shows, and nothing comes home for it.

## Finishing work

One observer per live board stream watches for the last open tasks to move
to done. It waits for workers and Ember’s reply to settle. A report alone,
an outstanding task, a cancellation, an initial snapshot or a reconnect
doesn’t trigger it. Future timers can stay scheduled. The foreground icon
plays a star hop, twirl or heart for 1.25 seconds. A shuffled set visits all
three before refilling and avoids repeating at the boundary. Only changes
are played, so opening the chat later can’t replay a finish.

The mock’s `POST /__mock/ember?enabled=true&empty=true` starts with a fresh
chat and board. The WebKit tests exercise the leap, a turn in the air, first send, task completion,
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
away earns a wave.

A gesture plays once and lets go, and the springs return to the status.
Attention interrupts work poses, and finishing the board still takes
priority over a pet. The pet heart never marks the board complete.

Five taps within a second and a half make Ember dizzy: the eyes swim, the
body reels, then the head is shaken clear. After the second tap the smile
goes. More taps don't wake it early. Needs input does, and while Ember
needs you taps only bounce it. The click still does what it did.

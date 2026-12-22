# Dictation: the hold key and hands-free (2026-12-22)

A dictation is no longer lost to a stray key, and one can run with nothing held.
`dictate-anywhere.md` has the rest of the hold key; where the two differ on what ends a
dictation, this note is right.

## What it does

| | Holding | Hands-free |
| --- | --- | --- |
| Start | press | tap twice: each under 300 ms, at most 300 ms apart |
| End, and the text lands | release, from 300 ms on | one more tap |
| End, and it is dropped | Escape, from 300 ms on | Escape |
| Another modifier | cancels in the first 300 ms | nothing |
| Another key | cancels in the first second | nothing |
| A click | nothing | nothing |

`dictation.hands_free` (on, under Advanced) turns the double tap off. It is a setting because other
apps use a double tap of Option too, and somebody with one of those needs a way out.

## Where it is

* `gui/althold.go`: the machine, pure and table-tested. `gui/althold_darwin.go`: the taps.
* `gui/hold.go`: `lock`, `finish(holdEnd)`, `runOver`, `watchWindow`, `takeEscape`.
* `gui/frontend/src/stores/dictation.ts`: only a race a double tap brought out (below).

## Decisions

### The machine

* **It locks at the second release, not the second press.** A second press that is held is an
  ordinary hold: people start again right after a false start.
* **The ending tap ends at its release, and must be clean.** Option goes down on the way to
  Option+arrow, an Option+click or ⌥⇧V as well, and those must not end a dictation the user has
  their hands free for. Ending on the press would be some 80 ms faster and wrong for all of them.
* **A click, a key, a modifier or a disabled tap between two taps** makes them two single taps.
* **An Escape before 300 ms is a key like any other.** Option+Escape is a system shortcut. With
  Command it is Force Quit's, always.
* **Events missed** (macOS disabled the tap for a moment): a hold ends and is not pasted, as its
  release may have gone by. A locked dictation waits for no release and goes on.
* **Nothing more to hear** (the grant revoked, the tap gone, dictation off, the daemon lost): a
  hold ends and is not pasted; a locked dictation counts, and what was heard lands.
* **A hold that ended in one of these two ways is not the user's doing**, so its words are kept
  with the recent dictations as "Not pasted" (`dictation-recent.md`).
* A changed `dictation.hold_key` leaves a locked dictation running; a tap of the new key ends it.

### One run, another end

A lock is not a third route. The run the second press started goes on, and only what ends it
differs, so tones, Other audio, the overlay and the paste needed nothing of their own. The first
tap's run is a discarded hold, as any tap was.

* **Where the text goes.** A hold pastes where it began. Hands-free, the user moves about, so it is
  the app in front at the ending tap, or the clipboard where a hold could not paste (our own
  window with a terminal in it, another app with Dictate anywhere off). One that ended by itself
  goes to the app it began in, if that is still in front, else to the clipboard.
* **A session that ends by itself** (30 s of silence, an engine error) lands at once, and `letGo`
  tells the machine, so the next tap is a first tap. A *held* one still waits for its release: a
  paste under a held Option is another shortcut.
* **The composer's session** belongs to the window and the host never learns its id.
  `windowSession` works out from the snapshots that it is over: the first session open since, and
  then not. It waits 3 s for one to open, not counting while the model loads.
* **The window is not told of a lock.** A press and a release or discard is all it needs, so
  `dictation.hold` has no new phase.
* **In a composer, Escape drops the phrase being spoken.** Phrases land there as they are finished,
  and those stay, as with a cancelled hold until now. Pasted text comes in one piece at the end,
  so there Escape drops everything.

### The Escape is ours alone

An Escape that cancels must not also close the dialog it was pressed over. The listening tap
cannot stop an event, so there is a second one, active, for key events, enabled only while a
dictation runs. It swallows an unmodified-by-Command Escape from 300 ms into the press, with its
repeats and its key up, and passes everything else through untouched.

* **Not a Carbon hotkey**: one matches exact modifiers, and Option is down during a hold with any
  other perhaps beside it. It leaves the key up to the app, and cannot begin "from 300 ms on".
* **At the session, not the annotated session**, where macOS has already acted on its own
  shortcuts: Option+Escape can be Speak Selection.
* **It is always given back.** `finish` is the one way out of a run and leaves the Escape; `Stop`
  frees the tap; and a tap dies with its process, so a crash leaves nothing behind. A disabled tap
  passes events, so macOS disabling it errs on the right side.
* The callback decides from atomics and never waits, as a slow active tap holds up every key on
  the Mac. It logs nothing and counts nothing of what it passes.
* If macOS refuses the tap, a warning is logged and Escape still cancels, but the app gets it too.
  With secure input on (a password field) neither tap hears any key; a tap of Option, a flags
  event, still ends it.

### The race a double tap brought out

The first tap's `StartDictation` was abandoned while in flight, and its cleanup stopped the
session it got. The daemon gives a client its open session back, so the second tap's Start could
be handed that same one and lose it. A Start now waits for an abandoned one to be cleaned up.

## Hex

Compared with `src/suppression/hotkey.rs` and its release notes. Same: 300 ms, 1 s, a double tap
that locks at its release. Deliberately not the same:

* Hex's "keys stop cancelling after 1 s" is an experiment that is off, and Return is exempt
  from it. Here it is the rule, with no exemption: after a second nobody means a shortcut.
* Hex gives Escape nothing to do in a hands-free capture by default (its #786). Here it discards:
  otherwise the only way out of a mistake is to paste it.
* Hex measures its double tap from release to release, so a slow second tap spoils it. Here the
  pause and the tap have 300 ms each.
* Hex ends a lock at the press; here at a clean release, for the reason above.
* Hex's Escape tap is always on. Here it is off unless a dictation runs.
* Its fixes that shaped this: short taps read as a lock (2.1.8), a lock deaf to its key after a
  missed key up (2.1.23; here the keys' state is read from every event), Escape no longer
  cancelling (3.1.2, 3.2.0).

## For what comes next

* **Hands-free with no key** (a menu item): `altHold.begin` then `lock`, their reports acted on in
  the service's loop. From there it is any locked dictation, and a tap or Escape ends it.
* **Pausing the hold key**: `stopTap(why)`, which lands a locked dictation first.
* **A chord with Option in it** (⌥⇧V, `dictation-recent.md`): while locked it ends nothing. As a
  fresh press it starts and cancels a hold within its first moments, as any Option shortcut does.

## Known

* A tap longer than 120 ms plays the start tone, so a double tap can sound it twice. (It was 40 ms
  until ⌥⇧V, whose Option must be silent.) Waiting out 300 ms would silence it for taps and delay it for every hold.
* An Option tap while the microphone button's session listens in that composer leaves that session
  alone. It discarded it until ⌥⇧V, whose Option is such a tap.

## Verification

Table tests: `TestAltHold*`, `TestHandsFree*`, `TestWindowSession`, `TestHoldRuns`,
`TestHoldTakesTheEscape`. Vitest:
`dictation.hold.test.ts`, `DictationSettings.test.tsx`.

Run live on macOS 27: the watcher and the service against a scratch daemon with the real engine
and model, with made-up key events, `say` audio for the microphone, and a fake pasteboard.

* System route: a double tap, twelve keys and an Option+arrow, then the ending tap: both sentences
  pasted. The same with the key held and ten keys. Escape, held and locked: nothing pasted. 30 s
  of silence, dictation turned off, the daemon killed: each landed by itself, and the next tap was
  a first tap.
* Composer route, the page in WebKit: the text was in the prompt after the ending tap, after a
  hold with keys typed, and after 30 s of silence, and the button was back to Dictate. Escape
  mid-sentence left nothing; after a finished sentence, that sentence.
* The Escape tap's callback, handed made-up events without a tap: what it takes and passes.

**Not verified:** a real tap and real keys, as the test Mac grants this build no Accessibility: that
macOS makes the active tap and an app in front never sees the Escape, how a real double tap
feels, and secure input.

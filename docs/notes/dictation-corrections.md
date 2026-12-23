# Dictation: learning from corrections (2026-12-22)

Dictate into one of Code Foundry's composers, fix a word that came out wrong, and send: the spelling goes into
the vocabulary, marked "Learned", and the next dictation, in any app, knows it. The switch is Settings › Dictation ›
Learn from corrections (`dictation.learn_corrections`, on).

## The parts

| Where | What |
|-------|------|
| `internal/dictate/corrections.go` | `Corrections(written, edited)`: which of the changes are a word dictation got wrong. Pure |
| `internal/dictate/sound.go`, `corrections_words.go` | How alike two spellings sound; the word and name lists |
| `internal/store/dictation/learn.go` | `Store.Learn`: puts it on the list, or silently does not |
| `DictationService.LearnCorrections` | The window hands over the texts; anybody else gets PermissionDenied |
| `gui/frontend/src/lib/dictatedText.ts` | Which parts of a text were dictated, followed through edits. Pure |
| `compose/dictatedText.ts`, `compose/useDictatedField.ts` | That for the prompt (a ProseMirror plugin) and for plain fields |
| `stores/dictationLearning.ts` | The call and the toast |

**The decision is the daemon's.** It has the English word list, the vocabulary and its rules, and Go tests are
where a large table is cheap. It is an RPC and no command: the user asked for nothing, and a command's
arguments are seen by more than the daemon. The `--learned` flag of `dictation.vocabulary.add` had no use left and is gone; what
is added by hand is never "Learned".

## When: on Send, never before

At Send the text is what the user wants. Comparing on a pause means judging half-typed words: of 126 real
corrections, 27 pass through a state that teaches a wrong term ("kubect", "Claud", "Stephan"), and 5 of 518
ordinary edits do. The price is that a message which is never sent teaches nothing.

## Following the dictated text

* Every phrase is a range with what was written in it. The prompt maps it through its transactions, so undo, redo,
  paste and line breaks are edits like others; a field that only tells its new text gets one edit from the common
  ends. Nothing is searched for.
* What is typed at an end of the range belongs to it: a last word is fixed by deleting it and typing there. What
  replaces the range together with text beside it does not.
* Phrases that follow each other are one text, so "Koval" and "chick" in two phrases are still a word. The
  clean-up step runs before a phrase arrives: what it wrote is what was dictated.
* A tag, a slash command, a dropped path or another phrase put into it is `U+FFFC` in the edited text, which
  teaches nothing.
* A text set from outside (a cleared draft, a previous prompt) has nothing dictated in it. An unmounted composer's
  ranges are kept in memory by draft and come back if the text is the same.
* Send takes the ranges, so one text teaches once. A send that fails has taught already.

## What teaches

Ported in part from Hex's `correction_pairs.rs` and `correction_terms.rs`. One to four words replaced with one to
three that sound alike, where the new ones are a name or a term. How alike depends on what is known: two known names must
sound the same ("Dan" is no misheard "Don"), a name nobody knows nearly, nonsense only roughly.

Nothing is learned from: more than half the words changed, insertions, deletions, small words, days, numbers, code
(`getUser`, `a/b.go`), inflections, British for American spelling, typo fixes, swapped or lost letters, capitals but
those inside a word ("GitHub"), and a capital where a sentence starts. At most three terms from one text.

**A misheard form is always replaced, so it is learned only if nobody would mean it.** "cube cuttle" and "CubeCuttle"
are. "whales" is not, and neither is anything written as a name: "Sophie", corrected to Zofie once, would otherwise
make every Sophie a Zofie, and no list has all names. The first version kept those that no list knew;
leaving them out cost 2 of the 84 sentences they were tried on. Without the form the spelling still primes Whisper.

## The list

* Full, taken or invalid: nothing happens and nothing is said.
* A term or a form that was removed or renamed by hand is not learned again until the daemon restarts.
* Correcting a spelling that was itself learned replaces it: the first one was a slip.
* A learned form can go to the user's own term, which stays theirs.
* The toast ("Learned “kubectl”", Undo, 5 s) is the put-away one's pattern, without its cmd+z: that is the prompt's.
  Undo removes the term, or puts back what it was.

## Private

The texts go from the window to the daemon and are kept nowhere. They are in no log, error, event or snapshot, and
nothing is sent when nothing in the dictated text changed or with the setting off. Other apps' fields are never read.

## Measured

**Tables** (`internal/dictate/testdata`), after the rules were fitted to them:

| | right | nothing | wrong |
|---|---|---|---|
| 126 corrections | 89 | 37 | 0 |
| 518 ordinary edits | | 515 | 3 |

Written after the rules and before any fix, a held-out set had 38 right, 12 missed and 0 wrong of 50 corrections, and 2
wrong of 182 ordinary edits, both fixed since. A batch of name swaps after it found five more, also fixed.

**What still slips through:** one rare name put in the place of another that sounds nearly the same. The three are Phuong to
Phong, Marit to Merete, Keisha to Kesha. 180 of 52,318 swaps of two names with the same first letter teach the
second one, nearly all of them homophones (Marc, Mark). About 230,000 swaps of random words in sentences of these notes
taught five times ("workers" to "Worktrees"). None of all these got a misheard form, so the worst is a spelling that
Whisper is told about and that shows in the list.

**With real Whisper** (Apple M5 Max, macOS 27.2, the real daemon in a scratch home, `say -o` audio): 16 names and 16 terms
in four voices, each voice a user of its own, 128 sentences.

* 84 came out wrong in an otherwise right sentence. Corrected, they taught 47 right and 0 wrong spellings; 42 before product
  names were let sound looser, which this very set suggested.
* Missed: too far off (Euleron for Oyelaran, Tebow for Thibault), only capitals (TMUX, PNPM), letters (X term).
* The learned words in 94 new sentences: 12 right before, 51 after, 48 with the misheard forms taken away again.
* Words that were not learned went from 67 to 63 of 162: a longer list takes a little weight from the rest.
* 216 ordinary sentences: 7 changed, the same with and without the forms, none into a learned term ("six" to "6",
  "mock gen" to "Mok Gen").

**By hand**, the real daemon, engine and frontend in WebKit with a stub for `claude`: "cube cuttle" dictated, typed over
and sent showed the toast; dictated again it came out as `kubectl`; an ordinary edit taught nothing; removed, the same correction did not
bring it back; no log had a word of it.

**Not run live:** a human voice, a microphone, the Wails window.

## Gotchas

* `/usr/share/dict/words` is from 1934 and has no "became" and no "Kumar": hence the extra lists. Without the
  file nothing is learned, as everything would look like a name.
* ProseMirror's history joins edits made within half a second: a test that types fast and undoes loses all of it.

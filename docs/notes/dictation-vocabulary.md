# Dictation: the vocabulary (2026-12-22)

Names and terms come out spelled the user's way: `kubectl`, not "cube cuttle". There is a word list in
Settings › Dictation and a switch, "Use project names" (`dictation.project_names`, on). They work in two
places: Whisper is told the words before each phrase, and what it still gets wrong is replaced afterwards.

## The parts

| Where | What |
|-------|------|
| `internal/dictate/vocabulary.go` | `Term` (spelling, misheard forms, learned) and `Vocabulary`: replacing, and which terms stand in a text |
| `internal/dictate/prompt.go` | What Whisper is told: names, terms, the end of the phrase before. And the guard against getting it back |
| `internal/dictate/names.go`, `english.go` | A project's words, and which few of them are worth telling |
| `internal/store/dictation/vocabulary.go` | The list: `~/.code-foundry/dictation/vocabulary.json`, its rules and bounds |
| `internal/daemon/dictation_names.go` | Which project, and its branches, thread titles and files |
| `commands_dictation_vocabulary.go` | `dictation.vocabulary.add`, `.edit`, `.remove` |
| `DictationVocabulary.tsx`, `stores/dictationVocabulary.ts` | The rows in Settings |

The list goes to the engine with `begin`. It is not in `Prefs`, which is compared with `==`. The names follow
in a `names` notification, so that a press never waits for them.

## Telling Whisper

* **Order is weight.** What stands nearest the audio counts most, so it is names, terms (the newest last), then
  the previous phrase. Whisper drops the front of a prompt over 224 tokens, which are the names.
* **The tail stays 200 bytes**; the words get 400 before it, about 200 tokens in all when every word is rare.
* **Terms are said twice**, up to four times when there are few. Of 56 sentences with 13 terms, one mention
  got 32 right and two 42; a third added nothing. One term alone: 26, 42, 49 and 53 of 60 for one to four.
* **The previous phrase is corrected first.** A term misheard there teaches Whisper its own mistake and undoes
  the list (18 of 60 right instead of 38; with the right spelling there, 48).
* **An echo is checked.** With nobody speaking Whisper may give the prompt back ("Kubectl.", "Ghostty,
  Nguyen"). A phrase with only words of the list, a piece of the prompt or a loop is transcribed again without
  the prompt, and the second answer is taken when it has less than half as much to say. `no_speech_prob` does not
  tell the two apart. A few foreign subtitle lines that turned up went into `hallucinations.go`.

## Replacing

* Whole words, in any case; a space in a form is also a hyphen, and `'s` and a plural `s` stay. Paths, links,
  flags and identifiers are left alone. Ported from Hex's `dictionary.rs`, apart from the endings.
* A misheard form is always replaced: with "whales" listed under Wails, no whale is safe any more. The user
  said so. A term's own spelling only gets its capitals, and not where the text may well mean the ordinary word.
* It runs before the code step and the clean-up model. The terms that stand in a phrase go to the model as
  protected: neither left out (Uma, Erm) nor written another way (Seven Bridges as `7 Bridges`, Duran Duran once).
* One sound has one spelling: a term that another is spelled or misheard like is refused.

## Project names only prime

A name never replaces a word, and never a whole name is told: with whole names in the prompt 13 of 56 ordinary
sentences changed, "Use composer dictation" to `ComposerDictation`. So names are cut into words, and a word is
told only if English does not have it (`/usr/share/dict/words`), Whisper has no token for it, it is not two such
words written together, and it is not common jargon, which Whisper writes well by itself. At most 16; a file's word
needs three files. For this repository that is ripgrep, libghostty, navguard, bgshells, windowbg, lsof, vitest.

* **Which project**: that of the composer's thread, or the one picked in a New thread composer. **In another app**,
  the project the user worked in last: what is dictated beside Code Foundry is mostly about that work, and a
  wrong guess costs nothing measurable, as names only make a spelling likelier. A composer that belongs to no thread
  (a review, the search) counts as another app.
* A provisional thread title is the start of a prompt, not a name, and is left out.
* **The clean-up model is not told the names.** The user did not write them, so a wrong one must stay correctable,
  and a protected word that is really a stumble would stay in.
* Nothing on the screen is read.

## Private

* The list is in no snapshot, event, error, log line or public read; the log has counts. **No verb lists it**: a page
  or a plugin can run any verb, so listing would publish the names of the people the user works with. The commands
  say "added to the dictation vocabulary" without the word. Only `DictationService.WatchVocabulary` has the
  words. It refuses everybody but the app's window (a thread's token opens the rest of the service), and Settings asks
  only while the rows are on screen. A program that reads the user's files can read this one too.
* The file is 0600: 500 terms, 16 forms each, 64 characters. One that cannot be read is left alone and changes are
  refused, so a slip in an editor loses nothing.

## For the next PRs

* **Corrections (E):** `dictation.vocabulary.add --learned` (the window only) or `Store.AddTerm` with `Learned`: it
  gets the chip, never respells the user's own entry, and editing it by hand clears the mark. Its settings row goes
  between the two of this one: give it a schema field before `dictation.project_names` and move the key in
  `rowsBefore` (`sectionLinks.ts`) to it.
* **Menu bar (F):** "Add to vocabulary…" runs `dictation.vocabulary.add` without a term: one window opens
  Settings › Dictation at the form. Without a window the command says so, so open one first.

## Measured (Apple M5 Max, macOS 27.2)

The real daemon, engine, Whisper and clean-up model in a scratch home, `say -o` audio in four voices. 60 sentences
with a term, 216 ordinary ones chosen to be near the terms ("The whales swam past", "There is a tail on the branch").

| | terms right | ordinary changed | stop to end, half / 95% |
|---|---|---|---|
| nothing | 11 of 60 | | 107 / 116 ms |
| 13 terms, spelling only | 42 | 9 of 216 | 117 / 134 ms |
| with their misheard forms | 46 | 17 (8 are the listed "whales") | 122 / 135 ms |
| project names alone | 15 | 4 | 111 / 126 ms |
| all | 47 | 16 | 112 / 118 ms |

* 4 of the 60 are Playwright, which was never on the list: 56 could be right.
* The ordinary changes: "Mach Gen 3" and "mock gen 3" to `mockgen 3`, "demon" to "daemon", "six" to "6",
  "tail" to "tale". No name of a file in any.
* By term, nothing → all: kubectl 0 → 5 of 8, Wails, contractlint, daemontest, mockgen, pageapi and Ghostty 0 → 4 of 4,
  worktree 1 → 4, Zustand 2 → 4, Siobhan 3 → 4, Raghunathan 2 → 4, Nguyen 2 → 2 ("Wyn"), Kowalczyk 1 → 0. With what was
  written for it as misheard forms, Kowalczyk came to 3.
* Like a filler, a number or a repeat, without → with: Erm 0 → 4 of 4, ERM 0 → 4, "You Know" 2 → 4, NoWait 0 → 4,
  Seven Bridges 1 → 4, Twenty Two 0 → 0 and with "22" as a misheard form 4, Ten Eleven 0 → 4 with "10 11".
* Noise, hum, breath, bursts, speech backwards, speech-shaped noise (31 clips): the same 12 came out as text with the
  list as without, all of them speech backwards, and none had a term in it.
* **Not run live:** a human voice, a microphone, an older Mac.

## Gotchas

* `/usr/share/dict/words` is from 1934: no "dialog", no "hang". Hence asking Whisper's tokens too. Without the file
  there are no names.
* A Unix socket's path has 103 bytes at most, so a scratch home belongs in `/private/tmp`, not in a deep folder.
* The settings form takes focus a frame after it is drawn: opening the page gives the search the keyboard first.

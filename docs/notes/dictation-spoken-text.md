# Dictation: what happens to a phrase's text (2026-11-04, the pipeline 2026-12-22)

Everything between Whisper and the composer or the paste. The first half is how it works now; the
second is the note of the PR that brought spoken symbols, spoken formatting and the Advanced fold.

## The pipeline

`dictate.Pipeline.Apply` (`internal/dictate/spoken.go`) runs the steps in `textSteps`, in this order.
Each has a file and a table of its own; `TestPipeline` has them together.

| Step | Setting | What it does | Why there |
|------|---------|--------------|-----------|
| formatting | `spoken_formatting` (on) | "new line", "open quote", "question mark" | commands are gone before a step that reads prose, and a break or a quote ends what a later step reads |
| fillers | `clean_up` (on) | "um", "uh"; then stutters | an "um" would stand between the words later steps look for |
| vocabulary | the word list | a misheard term gets its spelling (`dictation-vocabulary.md`) | the model and the code rules then see the right word |
| code | `clean_up` | flags, cased names, `::`, paths | the model writes some of these half, and leaves what is code already |
| model | `clean_up` | restarts, addresses, links, numbers, "you know" (`dictation-cleanup-model.md`) | what is left takes a guess |
| symbols | `spoken_symbols` (off) | every "slash" and "comma" still a word | last, or it writes `foo:: bar` |

* **The model may be missing.** `CleanUpModel` returns ok false when it is not downloaded, failed or
  was too slow, and the text goes on with the rules alone. `CleanUpWait` (250 ms) is its deadline.
* **The model starts every phrase as a sentence**, and Whisper knows better, having heard the phrase
  before: `keepStart` takes that capital back.
* **The store runs the pipeline outside its lock** (`Store.write`), since a model takes a while.
  Phrases keep their order, as one engine's events are handled one at a time, and a Stop waits for
  them (`awaitEventsLocked`) with a bound for each (`phraseWait`), apart from Whisper's `FlushWait`:
  a late model costs its own answer and no words.
* **Applied once, in the daemon**, so a composer, a paste and the CLI get the same text. The engine is
  not told, so Whisper's prompt tail stays what was really said.
* **A phrase of fillers is no phrase**: the store emits nothing.

## Settings

One new switch, `dictation.clean_up` ("Clean up what you say", on, in the card). Fillers, stutters and
spoken code share it because the clean-up model does all of them in one pass, so it can come in under
the same switch. The marks are under `spoken_formatting`, which is on: they are commands like "new
line", and `spoken_symbols` is off because "comma" and "slash" are words people use. No key changed,
so what a user chose stays.

## What Whisper writes

Gathered first, with `say -o` in four voices (Samantha, Daniel, Karen, Rishi) through the real engine
and model. The test tables are built from it ("Whisper" in the comments).

| Said | Whisper writes |
|------|----------------|
| is it done question mark | `Is it done?`; the words are gone already |
| is the build ready question mark can you check | `Is the build ready question mark can you check?`, `Is the build ready? Question mark. Can you check?`, or right |
| we shipped it exclamation point | `We shipped it! Exclamation point.` or right |
| is it done, (pause) question mark | two phrases: `Is it done?` and `question mark` |
| um so I think | `Um so I think`; a mid-sentence "uh" is often left out |
| the the build, I I think | mostly one of them; `We we should should` and `And and then` stay; `I, I think` with a pause |
| dash dash dry dash run | the words; with a pause `Pass dash dash. Dry dash run.` |
| rm dash rf | `rm-rf` |
| use dash v | `Use dash V` |
| src slash main dot rs | `src slash main dot rs` |
| package dot json, read me dot md | `package.json`, `readme.md` |
| camel case get user name | `camelcase get username`, `Camel Case ...`, or `camelCaseGetUsername` in one word |
| foo colon colon bar | the words |
| my underscore variable | the words |
| two hundred fifty milliseconds, five megabytes | `250 milliseconds`, `5 megabytes` |
| version two dot one | `version 2.1` |
| priya dot raman at northwind dot io | `priya.raman at northwind.io` |
| john at example dot com | `john at example.com`, or `john at example dot com` |
| example dot com slash docs | `example.com slash docs` |
| tilde slash projects | `Tilda slash projects` |
| dot slash run dot sh, dot dot slash shared | `.slash run.sh`, `. run dodge`, `. . . shared`: not to be relied on |

So numbers and units need nothing. E-mail addresses need only the "at", and links the "slash"; both are
a guess without a model ("john at example.com" can be a person at a company), so both are the model's.

## The rules

* **Marks.** The punctuation on both sides goes with the words, so nothing doubles, and the next word
  gets a capital. They stay words when they are talked about: after "a", "the", "add", "big" and the
  like, or before "after", "over", "operator" (`beforeNamedMark`, `afterNamedMark`).
* **A mark after a pause** is a phrase of its own. It is dropped when the phrase before ended in the
  same one. After a full stop it comes out as `.!`: the full stop has landed and cannot be taken back.
* **"New line" and "open quote" are guarded the same way now**: "it starts a new line" stays. It was a line break before,
  which the prose run below showed.
* **Fillers** are um, uh, uhm, er and erm, in any length. "Ah", "oh" and "hmm" say something, and "uh oh"
  and "uh-huh" are words. A comma that came with the filler goes; the one before it goes too after a
  small word ("I went to, um, Paris").
* **Stutters** are a list of small words. Left out on purpose, since they do meet in a sentence: that, had,
  is, in, on, of, it, you. Across a comma the list is shorter ("I want to, to be honest").
* **Where a cased name ends**: at the first punctuation, small word ("and", "in", "is", "for"), or another
  "... case". Two words at least and five at most, else nothing is written. "by" counts as part of it
  before id, name, key and such (`getUserById`). A case that is talked about stays: after "the" or "our",
  before a verb or "names" ("camel case reads better", "snake case table names").
* **A flag** goes on for as long as a "dash" comes before each next word. **A path** needs a slash and a
  file's extension at its end.
* **A phrase that is only code** loses the full stop Whisper put after it.
* A sentence's capital is not the code's: `Foo colon colon bar.` is `foo::bar`. So `Vec::new` at the start
  of a sentence comes out as `vec::new`.

Left to the model: e-mail addresses, links, `useState` without "camel case", restarts ("Tuesday, no wait,
Thursday"). It writes "dash v" now and then, and does not write "tilde slash", "at slash", "double dash", "my
underscore variable" or "kebab case my component".

## Verification

* **Prose:** ten Gutenberg books (Austen, Conan Doyle, Melville, Twain, Wilde, Shaw, Stevenson,
  Russell, the Federalist) and this repository's notes and commit messages, 122,136 sentences and
  about 2.3 million words, with clean-up and formatting on. What still changes: "um" and "er" where they are fillers or
  Huckleberry Finn's dialect ("un um", "one er de women"), and notes that quote the commands themselves
  ("New line."). Everything else that changed was fixed and is in the tables (`Nor I, I am sure`, `a new
  line`, `camelCase, like every other field`).
* `FuzzPipeline`, a minute, no panic.
* **Live**, Apple M5 Max, macOS 27.2, scratch home, the real daemon, engine and model, `say -o` audio through
  `DictationService.Audio` and `Session`, twenty phrases: among them `Is the build ready? Can you check?`,
  `Is it done?` with the mark after a pause, `run it with --dry-run`, `Open src/main.rs`,
  `Rename it to getUsername and run the tests`, `first line\nsecond line`, and "Um." alone giving no phrase.
  With `clean_up` off the words came through as said. The daemon's log has lengths only.
* **Not run live:** a human voice, a real microphone, and a paste into another app.

Whisper once looped on "open src slash main dot rs" (Daniel) and wrote `src.src.src...` as one word.
`collapseLoops` compared words; it now looks inside them too (`collapseJoined`), from five copies on,
so `0.0.0.0` and `1,000,000,000,000,000` stay.

# The first PR: spoken symbols, spoken formatting, Advanced (2026-11-04)

PR 1 of three (then Other audio, then Microphone). Two settings that turn spoken words into
text, and the Advanced disclosure under the Dictation card that they live in.

## What shipped

* `internal/dictate/spoken.go`: `Spoken.Apply`, a port of Hex's `spoken_symbols.rs` and
  `spoken_formatting.rs`, English only. Formatting runs first, as in Hex.
* `dictation.spoken_symbols` (off) and `dictation.spoken_formatting` (on).
* The store applies them when it emits a phrase (`Prefs.Spoken`).
* `joinPhrases` (paste), `phraseAtCaret` and `dictatedSlice` (composers) keep a line break.
* Settings: `advancedFields.ts` lists a section's fields behind Advanced; `SectionCard` takes
  `after`, and `AdvancedFold` is the disclosure.

## Decisions

* **Applied once, in the daemon.** Composers and paste both read `DictationService.Session`,
  so one place in the store serves them, the CLI too. The engine's process is left alone,
  so Whisper's prompt tail stays what was really said.
* **Per phrase, not per session.** A phrase has landed by the time the next one is heard,
  so a command only sees its own phrase.
* **"quote … unquote" must fall in one phrase.** Across two phrases both stay as words. The
  word "quote" has already landed when "unquote" arrives and cannot be taken back, and
  holding back every phrase with "quote" in it would stall ordinary text. A pause under the
  engine's 500 ms keeps it one phrase. "open quote" and "close quote" stand alone, so they
  work across phrases.
* **A line break is real text now.** "New line." with a pause around it is a phrase of just
  `\n`, and the old `trim` calls would have dropped it. Both sides now trim spaces only.
* **In a composer it is a paragraph,** what Shift+Enter makes and what the draft serialises to
  `\n`, never a `\n` inside a text node. The textarea takes `\n` as it is. The search dialog's
  field is one line, so there it is a space (`phraseOnOneLine`).
* **The two joins agree.** `phraseAtCaret` now has `joinPhrases`' rule for closing punctuation
  and opening brackets, or "Comma." alone in a phrase would be `Done ,` in a composer and
  `Done,` in a paste.
* **A straight quote at a phrase's edge counts quotes.** An odd count before it means one is
  open, so it hugs the words inside. In a composer that looks at the current line only.
* **The fold is a frontend list,** like `hiddenFields.ts`, so the proto and fixtures stay as
  they are. The search needs nothing: it lists fields as their own rows, open or closed.
* A row in the fold says nothing about dictation being off, as the rows go with it.

## Gotchas

* `_`, `-`, `/`, `#` and `@` join their neighbours inside a phrase only. With a pause at the
  word, "my underscore" then "variable" is `my_ variable`.
* A trailing "new line" is kept: a paste ends with a line break, as asked for.
* The typing path (Chromium 155 and 156) sends `\n` as a character, which the C comment says
  a web page's field takes. It was not tried with one here.

## Verification

`/tmp/cf-check.sh`. Table tests: `TestSpokenSymbols`, `TestSpokenFormatting` (Hex's cases,
its Spanish ones turned into "stays as it is"), `TestSpokenChoice`, `TestSessionPhrasesSpoken`,
`TestJoinPhrases`, `TestDictationFields`, `TestDictationSettingsFromFile`. Vitest:
`dictation.test.ts`, `dictatedSlice.test.ts`, `DictationSettings.test.tsx`, `model.test.ts`,
`hiddenFields.test.ts`. e2e: a line break in the real editor.

Run live on an Apple M3 Pro, in a scratch home, with the real daemon, engine and model. A
throwaway client streamed `say -o` audio (no microphone, no speakers) to `DictationService.Audio`
and read `Session`, both settings on:

* "my underscore variable" gave `my_variable`; "hashtag release" gave `#release.`, and
  "one comma two" gave `1,2` (Whisper writes the digits).
* "First line. New line. Second line." gave `First line\nsecond line`.
* "He said quote hello unquote and left." gave `He said "hello" and left.`
* "Hello there." "New line." "Next thing." with pauses gave three phrases, the second just
  `\n`, which is the case that the old trimming would have lost.
* "He said open quote" "hello there" "close quote and left." gave `He said "`, `Hello there.`
  and `" and left.`: Whisper capitalises after a pause.

**Not run live:** a human voice, a real microphone, the hold key, and a paste into another app
(`joinPhrases` is table-tested, the real paste is not). For Alex to try on a tip: the phrases
above with and without a pause, into a composer and with the hold key into another app.

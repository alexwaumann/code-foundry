# Dictation: the clean-up model (2026-12-22)

"Send it on Tuesday, no wait, Wednesday" is written as `Send it on Wednesday`, "john at example dot
com" as `john@example.com`, and ordinary prose is left alone. A small model decides which is which:
Hex's clean-up tagger, a 32M-parameter encoder (INT8, 36 MB unpacked) run by Core ML. It is one step of
the pipeline in `dictation-spoken-text.md`, under the same switch, `dictation.clean_up`.

## The parts

| Where | What |
|-------|------|
| `internal/dictate/cleanup` | Pure Go. Words to tokens, the model's five label heads to actions (two CRFs), a guard that takes back harmful deletions, closed grammars that write numbers, times, addresses, links and code |
| `internal/dictate/cleanup/coreml` | The cgo bridge: compiles and loads the package, one goroutine locked to its thread makes every call. `Cleaner` is the two together |
| `internal/dictate/cleaner.go` | The engine's side: `clean_up_model {dir}` and `clean_up {text, terms}` |
| `internal/store/dictation/cleanup.go`, `install.go` | The download, the unpacking, telling the engine, asking it |

The model only labels words. All text is written by plain code, and a line that fails anywhere leaves the
whole text as it was heard.

## Decisions

* **The `qwen3` policy is Whisper's.** The model knows three recognisers. On Whisper's own output (468
  recorded runs) `parakeet` puts a full stop after every phrase Whisper left open and `apple` drops more;
  `qwen3` also changes the least prose (below).
* **Core ML on the CPU only.** Hex reports wrong results from the GPU and the Neural Engine. Not tried here.
* **It lives and dies with Whisper.** The daemon only says where the model is; the engine loads it after
  Whisper, and memory pressure frees both. So nothing small stays behind, and the reload needs no daemon.
* **Off the server's loop.** Whisper may be on the next phrase while this one is cleaned up.
* **Each phrase has 250 ms** (`CleanUpWait`), in the engine and in the daemon. A run that hangs in Core ML
  is left to itself, and the ones after it time out as well: text goes on with the rules alone.
* **A late model costs no words.** Whisper has `FlushWait` (1.5 s) to itself now, and each phrase it handed
  over has `phraseWait` (500 ms) after that.
* **The download asks nobody and says nothing.** It starts when Whisper is there and the switch is on, and
  failures are logged and retried after 1 min, 10 min, then every hour. The settings row does not mention
  it: there is nothing for the user to do. `dictation.remove` removes both.
* **Only through gh**, from our mirror (`models-hex-cleanup-tagger-3`) and then Hex's release: the same
  bytes, pinned by size and sha256. Nothing needs Hugging Face or a plain HTTPS download
  (`dictation-6-model-mirror.md`).
* **Unpacking** goes to `<name>.part` through an `os.Root`, one root folder, regular files and folders only,
  at most 100 entries and 200 MB, then a rename: a folder with the model's name is whole. Core ML compiles it
  into `compiled.mlmodelc` beside it once, and again if a later macOS refuses that copy.

## Who does what: rules or model

Compared on Whisper's recorded output and the rules' own test tables.

* **Fillers: the rule stays**, before the model, which leaves a phrase of nothing but "um" as it is and
  takes "um and uh" apart.
* **Stutters: the rule stays.** The model does as well, apart from "the... The". But without it "we we
  should should" would be written, which the switch promises it is not, and the rule had no mistake in 2.3
  million words.
* **Code: the rules stay, and now run first.** The model wrote `git push --force- with dash lease` and
  `Pass --. dry-run.`, and leaves cased names, most `::` and a path that stands alone. It does not touch
  code the rules wrote.
* **The model's alone:** restarts and corrections, addresses, links, "you know", numbers, `useState`.

## Not ported from Hex

Joining words by the user's vocabulary (the vocabulary step's), the casual style, ONNX, the older schema 2
models, the evaluation tool and the hand-written unzip. Added: "uh oh" is a word in two parts.

The user's vocabulary goes in with each phrase (`clean_up`'s `terms`): the terms that stand in it are neither
left out nor written another way (`dictation-vocabulary.md`).

## Measured (Apple M5 Max, macOS 27.2)

* **Time per phrase:** half take 5 ms, 95% 14 ms, 99% 26 ms; 80 ms at most of 4,000. The longest phrase there
  is (25 s, 90 words) 6 to 16 ms. Loading 250 ms the first time, with the compiling, and 40 ms after.
* **Memory:** the engine's footprint grew from 1,080 to 1,083 MB with it loaded, and was 1,112 MB after 66
  phrases. Right after a phrase it was up to 1,215 MB, and how much of that is Whisper's was not looked at.
* **Prose, what it changes that it should not:** three novels in 4,000 pieces (100,711 words), 74 pieces
  changed (1.9%); this repository's notes, 4 of 269. Most are "you know" and stutters in dialogue. The mistakes
  are about a dozen: "like" taken for a filler ("resumes like the URL one"), an emphatic repeat ("My dear, dear"),
  "eleven o'clock" as `11 o'clock`, an article at the start. `apple` changed 2.3% and `parakeet` 4.5%.
* **Known to be wrong:** "I want to, to be honest, leave" loses the "to", "Nor I, I am sure" the "I". "Ah," and
  "Hmm," go as fillers. "Ten, sorry, twenty" stays when Whisper makes two sentences of it.

## Gotchas

* The recorded fixtures of Hex's schema 2 model do not hold for this one ("not the 11th").
* Tests on the real model need `CODE_FOUNDRY_CLEANUP_MODEL`, the unpacked folder; without it they are skipped.
  `testdata/tokenizer.json` is Hex's parity cases and runs with it too.
* `code-foundry-dictate --clean-up DIR` cleans up each line of stdin, to try the model without audio.
* The release says the base model is Ettin; Hex's own notices name ModernBERT, whose design Ettin has. Ours
  follow the release.

## Verification

* The real tokenizer against Hex's 60 parity cases, the real model against sentences of each kind.
* Live in a scratch home with the real daemon, engine and Whisper: the model came from the mirror by itself (30
  MB in 1.7 s) and loaded beside Whisper, then 22 phrases of `say -o` audio through `DictationService`. The end
  of a session came 110 to 220 ms after the stop. Turning the switch off and on unloaded and loaded it.
* **Not run live:** a human voice, a microphone, a paste into another app, a real memory-pressure notice
  (tested with a fake), an older Mac, macOS before 27.

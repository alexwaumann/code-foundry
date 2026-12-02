# Child threads and the app memory (2026-12-02)

A review of an agent's sessions found created threads running `code-foundry memory add`
and getting PermissionDenied every time. The app told them to: ThreadPrompt, which every
thread gets, said a standing preference "goes to code-foundry memory add <their words>
at once, without asking", while `memoryCaller` (internal/command/commands_memory.go)
refuses any thread with a creator, by design: a worker must not add a line to every
thread's system prompt without the user seeing it.

## What changed

* The memory-add clause left ThreadPrompt for a new constant, `UserThreadPrompt`, which
  `ownAppend` adds in `CreatedThreadPrompt`'s place: every thread with no creator gets
  it (a user's thread, a resident), exactly the threads `memoryCaller` lets write.
  Text: "How you act everywhere (always, never, keep answers short): code-foundry
  memory add <their words> at once, without asking." "At once, without asking" stays (control-8: what fixed the under-trigger); "in every project"
  became "everywhere" to pay for the paragraph break.
* ThreadPrompt keeps the rest of that sentence for both kinds: a workspace rule goes to
  the folder `thread checkouts` prints, facts go in Claude's own memory files, and
  "asked what you remember, give them and memory show" (was "give both", whose other
  half was the clause that moved). It is still one static constant: nothing per spawn.
* CreatedThreadPrompt gains "A standing preference you hear goes in that message too.",
  after the sentence about the last message reaching the creator.
* MemoryHeading lost "so a new one goes here at once": a created thread reads it too,
  and UserThreadPrompt already says it. Rewording a heading resends nothing (memoryHash
  covers the entries only).
* The refusal now ends "put the preference in your reply to it instead" (was "tell that
  thread instead"); still PermissionDenied, for add, remove and clear alike.
* The help skill's memory add step says "(threads the user started only)"; the entry
  skill's row says "(not child threads)" and lost ", ... for them" from its scopes
  pointer: its body was 12 bytes under budget, and these are the fewest words that fit.

Not done, as the brief ruled out: routing a child's `memory add` to its creator or to
the user.

## Sizes

Bytes of --append-system-prompt with no workspace and no memory entries: a user's thread
1,929 → 1,926, a created thread 2,683 → 2,613, a resident 1,636 → 1,633. The budget
table (internal/skills/budget_test.go) lowers ThreadPrompt's row by the bytes that moved
(1,641 → 1,514, its five spare bytes kept) and gives UserThreadPrompt its own row, 128.

## Gotchas

* Placing the clause in ownAppend, not straight after ThreadPrompt, keeps ThreadPrompt
  and the memory block the same bytes for every thread; only the thread's own tail
  differs, as it already did with CreatedThreadPrompt.
* A conversation keeps the system prompt it started with on --resume, so a created
  thread already running keeps the old sentence until it is reseeded; the refusal text
  covers it meanwhile.
* No eval run: the change removes an instruction from threads that could never follow
  it, and a user's thread keeps control-8's words but "in every project" → "everywhere".

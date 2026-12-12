# Ember's conversation across epochs

Consolidation and `seed/RECENT.md` read the same conversation from
`internal/store/ember/history.go`. Previously a draft before a tool call could
reach both as part of Ember's answer even though the chat folded it away.

- Follow the default fold in `lib/threadTimeline.ts` (`markFinal`, `turnReply`).
  A finished turn keeps its trailing text blocks across thinking and system
  notes. If work or a steer comes last, keep the last text in its original
  position. An open turn still shows all its settled text. Skip streaming
  text, nested work and synthetic API errors.
- Keep the user's prompts and steers. Wakes, messages from other threads
  and notes supply no user text. As in `lib/ember.ts`, only turns opened
  entirely by wakes hide a standalone `[nothing new]` block. Pick the reply
  first so hiding that marker never brings back an earlier draft.
- Select by position before filtering each block by time. A wake before
  the consolidation cutoff still identifies its turn, and two identical
  blocks can have different visibility. Existing memory and logs stay intact.

Verified with the daemon and CLI in a scratch home using `cmd/fakeclaude`
and a stub consolidation call. A tool turn with two identical answer blocks
and a quiet timer wake left just the prompt and both blocks in the call's
stdin, RECENT.md and the next session's seed. A second reseed sent only the
new exchange to consolidation while the recent messages covered both epochs.

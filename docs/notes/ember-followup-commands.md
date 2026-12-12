# Ember follow-up commands

The registry supplies the four `ember followup` verbs and their CLI help.
Like private requests, they stay out of the general agent index, palette
and keybindings. The resident's rules and installed skill route one-shot
promises to the Follow-ups review. Ordinary worker notifications, repeating
watches and internal timers keep their existing behavior.

- A request id identifies the original ask. A proposal's item id identifies
  the delivered scheduling instruction, which can span requests. Approval
  uses only the immutable proposal id, with `--approve` or `--approve=false`.
  The store checks the complete batch at decision time.
- The resident can list, propose, ask or deliver. Only the user can decide,
  move, cancel, run or answer directly. This uses Code Foundry's reported
  caller model, as in [settings-user-only.md](settings-user-only.md). The CLI
  rejects thread context overrides for these verbs. Caller context is not
  authentication against a process controlling its own environment.
- List with `--json` for live local time, full receipts, events, instructions
  and all pending proposals. Filters apply to confirmed follow-ups. A
  `--move-to YYYY-MM-DD` preview uses scheduled matches only and returns
  exact changes for review. It preserves each local clock in the requested
  IANA zone across daylight saving changes. A gap or repeated time needs
  clarification and an explicit offset. The preview itself is read-only.
- Only a delivered user message can anchor a proposal. Its JSON changes use
  exact action-specific field names, positive integer revisions and RFC 3339
  instants. The store fills in review details from the existing records.
  One wake can contain several follow-ups. Each report or question uses its
  own id and revision, including after an answer resumes it.

Verified with a scratch daemon and CLI using `cmd/fakeclaude`. The test
created three follow-ups, rejected resident self-approval, moved two while
excluding release checks and canceled the third. Two simultaneous checks
produced one wake. A question and free-text answer resumed only that
follow-up with its constraints, and both checks recorded separate outcomes.
The fake replayed turns while the test supplied the resident's CLI calls.

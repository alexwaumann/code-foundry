---
description: Use the hello example plugin's commands and its tick wake. Use when asked to greet, mark a thread, or try a plugin's wake sources.
---

# Hello

Every command is `code-foundry plugin hello <command>`. `code-foundry plugin list --json`
says whether hello is enabled; when it is not, ask the user to enable it in Settings →
Plugins.

- `greet [name]` answers with a greeting.
- `send [text] --thread <id>` sends a message to a thread.
- `mark --level warning|error|info|none --reason <title>` posts, or withdraws, a
  notification about this thread.
- `threads` says how many threads there are.

To wait for hello's tick, subscribe instead of polling:
`code-foundry thread subscribe --plugin hello/tick --arg every=30s`. The wake wakes this
thread when it fires.

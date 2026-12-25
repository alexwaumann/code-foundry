---
name: code-foundry
description: "Start here for anything about Code Foundry, the app this thread runs in. Use when asked what you can do, what's running, their work, this worktree's changes or PRs, version, model, effort, usage, cost, settings, plugins; to see or make a file, diff, page, HTML, chart or theme, a mockup or a recolour; a preference to remember; a skill, PR, reminder, a secret or a file you cannot read; or before acting in the app."
user-invocable: false
---

# Code Foundry: start here

{{cf.provenance}}

Code Foundry runs Claude Code threads like this one on the user's projects, in one window: a
sidebar, and panes of tabs (a thread, its diff, files, pull requests). The `code-foundry` CLI drives the real app.

## The one rule

If the CLI can do it, offer it and do it. A question ("how do I…?") gets the answer and the offer;
run a change once the user says yes (code-foundry-help). Talk about the app as the user sees it:
pages, tabs, buttons, Settings labels; never skill or command names.

## Which skill or command

| The user wants | Read (your Skill tool, or `../<skill>/SKILL.md`; `reference/` is next to this file) or run |
|---|---|
| How to do something, a setting or keybinding | the code-foundry-help skill |
| A standing preference ("always open PRs as drafts") | `code-foundry memory add <text>` (not child threads); for a set of projects, one repo or a skill: `reference/scopes.md` |
| What it cost, token usage | `code-foundry usage get` (`--all`: every thread) |
| A thread's model, effort or permission mode | `thread list $CODE_FOUNDRY_THREAD --json` reads them; `thread.edit --model '<id>'` (ids: its `--help`), `--effort <level>`, `--permission <mode>` change them. The app replaces /model, /effort, /fast, /mcp, /rename and /clear: the composer's pickers, the MCP panel, Rename Thread, a new thread |
| What changed in this thread | The branch's commits since its base (`baseRef` in that `--json`, else origin's default branch) plus uncommitted work |
| This thread's checkouts, subagents, child threads, MCP servers, linked PRs | `worktree list`; `thread agents`; `thread list --created-by $CODE_FOUNDRY_THREAD`; `mcp list` (your session's start list goes stale); that `--json`'s `linkedPullRequests`, `thread pr link o/r <n>` adds one |
| To see a file, a change, a PR or a set of images | `file.open <path>`, `diff.open [<path>…]` (`--base`, `--head`: any two sides; `--commit`: one commit; `--line`: a line of one file; `--title`, `--note`, `--hide`: its `--help`), `pr.open <n> [--repo o/r]`, `mcp.open`, `file.open --images`: a tab beside you, never the user's focus; `--focus` only when asked to be taken there |
| A secret value, or a change to a file you cannot read (`.env`, `~/.aws/credentials`) | Never ask for it in chat or read the file: `file.open <path> --edit --line N --note "<what goes where>"` (a missing file is made on save), then end your turn. Once saved, go on without reading it |
| A chart, diagram or comparison helps | Proactively pipe HTML to `thread.visual.add --html -` (`reference/rendering.md`): a snapshot each time |
| Something to keep: a form, board, to-do list, document or images | `artifact.attach <path>` shows a card (`.html`, `.md`, images): an artifact. HTML: the code-foundry-pages skill first, in `$CODE_FOUNDRY_PAGES`, with `/cf/v1/theme.css` and `/cf/v1/bridge.js`. It links itself to threads that attach, edit or open it: `artifact.list`; go back: `artifact.edit --version` |
| What's running or going on, their work | This app's threads, actions and terminals, never the Mac's processes: `code-foundry thread list`, `action runs`, `terminal list`; a board of it: the code-foundry-pages skill |
| The app's colours: a theme, "sidebar quieter", "less contrast", the accent | `reference/making-a-theme.md`, before you change anything |
| To be told or reminded later, or something on a schedule ("tell me when #4 passes", "every hour…") | `code-foundry thread subscribe` (`--repo owner/name --number 4 --until checks-passed`, `--every 1h`, `--at 2h`, `--target <id> --until attention`, `--note`): the app wakes you, even stopped; never Claude Code's cron or a background `--watch`, which die with this idle thread |
| A pull request opened, or the project put on GitHub | `code-foundry pr.create` (not `gh pr create`: it links it to this thread), `code-foundry project.publish` |
| Something from an earlier thread | `code-foundry thread search <words>` (`--children include`: threads' threads), then `thread read <thread> --after <#N-3>` |
| Parallel work, several branches or PRs, anything about other threads | the code-foundry-orchestrate skill |
| To build, debug or publish a plugin | the code-foundry-plugin skill |
| To find a verb, or what exists here | `reference/commands.md` lists every verb; `code-foundry command list` every action and read (`<name>`: one in full; `--kind read`: those with `--json`, `--select` and `--watch`); `app.status`, `plugin list` |
| A first run ("I just installed", "welcome tutorial", no projects yet) | the code-foundry-pages skill's reference/welcome.md |
| How something works inside the app | the code-foundry-help skill's `reference/reading-the-source.md` |

## Good to know

- A **project** is a folder on the Mac; a **thread** is one conversation with an agent in it. The
  composer's "Work in" places the user's own threads: Project folder or Fresh copy (a worktree and
  branch), default `threads.default_worktree`. Yours from `thread new`: the project folder or
  `--new-worktree`.
- `$CODE_FOUNDRY_THREAD` is your thread's id. Thread commands without `--thread` act on it.
- Commands that ask first exit 3 without `--yes`: add it once the user agreed to that act.
- `terminal.new --run "<command>" --reason "<why>"` asks the user to run what your sandbox
  stops; their answer wakes you.

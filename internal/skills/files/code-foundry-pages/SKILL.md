---
name: code-foundry-pages
description: "Build an HTML or React page that reads Code Foundry live and acts on it through /cf/v1/bridge.js: merge PRs, archive or start threads. Use when the user wants a page, dashboard, board, tracker, form or tool; a checklist or to-do to tick off; to see what's running, what's going on or their work (threads, PRs: not the Mac's processes); something as UI or a mockup; or a page of yours misbehaves."
---

# Pages that use Code Foundry

{{cf.provenance}}

Reply visuals: `view.visual --html -`. For a Page, use Write for one themed `.html` file in
`$CODE_FOUNDRY_PAGES` so the page is trusted from the start. Stay in this thread's folder, outside
the repository and home. Never read other threads' folders or the app's home. Use
`/cf/v1/bridge.js` for live data and CLI commands.

**Read first**, whole: `reference/components.md` (`@cf/ui`) and `reference/react.md`. Grep the
rest: `storage-and-apis.md` (threads' statuses, storage, `cf.fetch`; contents at the top),
`verbs.md`, `errors-and-limits.md`, `examples.md` (whole pages, plain HTML too), `welcome.md`
(first run), `earlier-pages.md` (old pages).

## Page, wake, plugin or reply

A page is to look at and click. To be told, reminded or have it done later or again: a wake,
`thread subscribe` (`--pr owner/name#4 --until checks-passed`, `--every 1h`), never cron or a
`--watch` loop. With no thread, as its own tab or on every new PR: a plugin (the
code-foundry-plugin skill). One answer: a reply.

## Before you write it

1. Find the actions and verbs (`reference/verbs.md`, `daemon.capabilities --group commands`)
   and their args (`code-foundry help <verb>`); a setting's range: the code-foundry-help skill's
   `reference/settings.md` (never try values on the user's real settings).
2. Names: `cf.run`'s `data` is what the verb prints with `--json` (run it in Bash:
   THREAD_STATUS_IDLE, ISO times, zero fields left out). `cf.read`, `cf.watch` and `cf.invoke` give
   `idle`, ISO times and zeros under the names of `code-foundry data list <resource> --paths`
   (none: left out). Never guess one nor read a result with the other's names.
3. One file, no build step: React (below, not a CDN), or plain DOM if tiny (`reference/examples.md`).
4. Paint only with `@cf/ui`, `/cf/ui.css`'s classes or `/cf/theme.css`'s `--cf-<name>` variables:
   `canvas`, `surface`, `surface-raised`, `text`, `text-muted`, `accent`, `border`, and `success`,
   `warning`, `error` (text `-text`, tint `-surface`). Each is a class: `bg-`, `text-`, `border-cf-<name>`
   (`text-cf-text-muted`, `hover:bg-cf-surface-raised`). `ui.css` is a fixed
   set, not all of Tailwind: those, the type roles (`text-title`, `text-body`…), layout, spacing,
   sizes in 4px steps (`min-h-112`), `rounded-*`. No arbitrary values (`w-[217px]`), `line-through`
   or `font-mono`: view.inline names each class it lacks; use a `style`, your own `<style>`, or
   `/cf/tailwind.js` for all of Tailwind. Never fixed colours or `prefers-color-scheme`, unless
   mocking up another product.

## The skeleton

Only the components `reference/components.md` names; icons from `@cf/icons` (lucide).

```html
<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="/cf/theme.css">
<link rel="stylesheet" href="/cf/ui.css">
<script src="/cf/v1/bridge.js"></script> <!-- follows theme switches -->
<script src="/cf/jsx.js"></script> <!-- runs text/tsx scripts, shows errors -->
<body class="text-body"><div id="root"></div>
<script type="text/tsx">
  import { useEffect, useState } from "react";
  import { createRoot } from "react-dom/client";
  import { Button } from "@cf/ui";
  import { Archive } from "@cf/icons";
  await cf.ready; // cf.thread and cf.readOnly are set now
  function App() { /* cf.watch in an effect: react.md */ }
  createRoot(document.getElementById("root")!).render(<App />);
</script>
```

A **mockup of another product** ("make it look real"): leave out both stylesheets, keep
`/cf/v1/bridge.js` (`react.md`).

## The bridge

```
{{cf.bridgeAPI}}
```

- `cf.invoke(action, args)` for actions: `cf.invoke("pr.merge", {repo, number, method: "squash", headSha})`.
  `cf.run(verb, flags)` for other verbs, flags without the dashes: `cf.run("thread.new", {prompt,
  "new-worktree": true})`. Values: strings, numbers, booleans. Never pass `force`.
- **Reads run any time** (on load, in a callback): `cf.readOnly` lists them (thread.get, thread.list, usage.show, pr.checks, settings.get).
- **Actions and other verbs run only from a click or key press in the page**: in the `click` (or
  `submit`) handler, never on load, from a timer or a callback. The press counts for 5 seconds:
  start the call before any slow await. For several, start them all in the handler: `await Promise.all(items.map((x) => cf.invoke(…)))`; a slider on `change`, not `input`.
- **The app asks the user** before a merge, delete, restart or replaced file: add no `confirm()`. A third arg `{yes: true}` skips it, for a button like "Merge now" (`verbs.md`). Others (push, comment) run on the click. One question at a time, 5 s apart, 3 a minute (more give `unavailable`): no loop.
- **On success** your watches have the change, an earlier `cf.read` has not: watch what an action
  changes, never refetch, never print `text`.
- **This thread**: pass `id` (`id: cf.thread?.id` for the page's own: without one, archive, remove and snooze
  refuse it). Leave it out of lists of threads to act on: archiving it closes the page.
- **Threads a page starts** (`thread.new`) are this thread's hidden children (`"created-by": ""` and a `project` id: the user's own);
  pass a `prompt` and a `request-id` per row (a second click resolves with the same thread).
- **Results** never reject: `{ok: true, data, message?}` or `{ok: false, code, error}`. Show `error` where it happened
  (that row), never in `alert()`; `code` says what to do (`errors-and-limits.md`), `declined` is the user's no.

## Live data: cf.watch, never polling

```js
const stop = cf.watch("pr.dashboard", {}, (r) => { warn(r.ok ? "" : r.error); draw(r.data?.authored); },
  {select: ["authored.url", "authored.title", "authored.checks.state"]});
```

`select` what you draw: you hear only changes to that. Watch in the part that draws it: equal
watches are one, and a change to several comes at once, so never reconcile two. On `ok: false` show `r.error`, and `r.data` if it is
there: the last data, still right as far as known. Without it show none. PRs, projects, threads, files, git, terminals, app, Ember: the
code-foundry-plugin skill's `reads.md` ("After an action": what comes later), `threads.md`, `files.md`, `git.md`, `app.md`, `own-data.md`.

A timer may only redraw ("5m ago") or refetch external APIs (a minute or more
apart). Group threads as the sidebar does (`storage-and-apis.md`).

**Rows stay put**: sort by id or the user's order, re-sort only on a Refresh
click or while nothing is hovered; a button acts on the id its row was drawn with.

## State

`cf.storage("<page name>")` (`get`, `set`, `remove`, `keys`, `clear`) keeps what the user
chose across restarts, one per page file, shared by its viewer and tabs; 256 KiB in all. Draw from
it in a `draw()` called after each `set` and passed to `s.onChange(draw)` (now, and on another copy's change). A page behind another tab or
space is unloaded and loads afresh when shown: keep there what should survive, also the last good
fetched data. Raw `localStorage` is cleared when the app quits; an API token goes in a password
field, then `cf.storage`.

## Show it, then say what it does

Run `code-foundry view.inline <path> --title "<name>" --icon dashboard --description "<purpose>"`
once per file. Fix warnings in place. The card opens the latest file (`--panel` opens beside the thread).
Then run
`code-foundry page.check <path> --shot "$CODE_FOUNDRY_PAGES/shot.png"` after each edit until clean; look at the shot. Reply in 2-3 sentences: what it shows, what each
button does, that the app asks before merging or archiving; for "track" or "watch", that it
updates only when shown (offer a wake). The check clicks nothing: never say a button works.

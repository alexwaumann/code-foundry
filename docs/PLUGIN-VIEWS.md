# Target architecture

Draft for 1.0.0, the next release. Every breaking change is made before it. Nothing here is built until its
decision is Settled.

- **Settled**: decided.
- **Proposed**: a recommendation waiting for an answer.
- **Open**: needs a conversation first.

| Part | Status |
| --- | --- |
| Clean up the written rules | Done (#1424) |
| Shorten the architecture, remove the old notes | Done (#1425, #1426) |
| 1. What is core, and [the list of actions](PLUGIN-ACTIONS.md) | Core settled. The list is settled: 203 names instead of 394 |
| 1b. [The internal API](PLUGIN-INTERNAL.md) | Settled: 67 internal names, and about 33 RPCs instead of 264 |
| 2. Views | Settled |
| 3. File editing | Settled |
| 4. Asking the user | Settled |
| 5, 6. Built-in plugins, deleting the originals | Settled |
| 7. Menus and dialogs | Settled |
| 8. Artifacts and names | Settled |
| 11. One-time code to remove | Settled |
| 12. Build order | Settled. Stages 1 and 2 are built, stage 3 is under way: [where it stands](#where-it-stands-2026-12-26) |
| 9. Gaps, and when to close them | Settled. Those that the views need are closed (stage 2) |
| 10. Ember's side chats | Part of 1.0.0, designed after stage 3 |

## Principles

1. **The daemon does the work.** It has the data, keeps it fresh and carries out every action. A UI draws, and asks for
   things. Everything works without a UI. A UI can ask for a fresh read, and does not decide when one is needed.
2. **One list of names.** Keys, palette, menus, the CLI, pages, plugins and agents use the same actions and reads, with
   the same arguments. A read that can be followed is followed with `watch`.
3. **The agent does the work, the user points and decides.** Before a feature is added: would the user be better off
   asking the model? Then the feature is a better way to show the model what they mean (quote a text, circle a part of a
   page, name a line), not a tool for doing it by hand. Small things by hand stay, such as a secret in a `.env`.
4. **Core is small.** What is not core is a built-in plugin made with the public API, which a user can replace.
5. **Trust is whole.** An installed and enabled plugin is trusted. An HTML page is trusted or it is not. A trusted page
   and a plugin's view can call the same actions: every public one. What decides trust or guards secrets is not public
   (settled): trusting a page, a plugin's secrets, and settings such as which plugin shows a file. Otherwise a page
   could trust the next one, and a plugin could choose itself.

## 1. What is core (settled)

Something is core when plugins need it to exist or be shown, when it guards trust or confirmations, when it must work with
every plugin broken, or when it protects work the user has not saved. Threads and Ember are core because they are the
product.

| Core | Built-in plugin |
| --- | --- |
| Threads, conversation, composer, thread info | Pull requests dashboard |
| Ember and its side chats | Pull request |
| Tabs, panes, spaces, sidebar | Diff |
| Commands, palette, menus, keys | File viewer, with editing and sets of images |
| Settings, notifications, terminal | Projects pages |
| Artifacts and plugin views | |
| Trust and confirmations | |
| Git, GitHub and file data and actions | |
| MCP panel, usage | |
| Skills, memory and themes pages, and the shops for skills and plugins | |
| Dictation, updates | |

## 2. Views

**Kinds (settled).** A kind is a view that the app itself opens and that a user may want to replace. Anything else a
plugin draws is a view of its own, with no kind.

| Kind | Opened by | Shows |
| --- | --- | --- |
| `prs` | `pr.dashboard.open` | the user's pull requests |
| `pr` | `pr.open` | one pull request |
| `diff` | `diff.open` | a comparison: of a checkout, or of a pull request |
| `file` | `file.open` | one file, or several images |
| `projects` | `project.open` | every project and workspace: the Projects tab's overview |
| `project` | `project.open --project` | one project: its checkouts, worktrees and details |
| `workspace` | `workspace.open` | one workspace: its projects, threads and instructions |

- A kind can be added at any time without breaking a plugin, so five was enough to start. Artifacts are core: they hold what
  the user keeps, and decide what is trusted.
- `pr-diff` went into `diff`: one surface takes a checkout or a pull request as its target. Both draw changed files,
  and only where they come from differs.
- A `file` view can say which files it is for, such as `*.md`. The built-in opens the others.
- The Projects tab shows one of three kinds, as its params say (`ProjectsTab.tsx`), each with its own setting, so a
  plugin can draw one page and leave the rest to the built-in. A plugin that draws two of them goes from one to the other
  in the same document, uncovered, as it would within one kind (`family` in `view_role.go`, `FamilyCarry.tsx`), and its
  watches give the new view what they had until the new answer comes. A kind drawn by another plugin opens in its own
  document: the one before stands in, blocked, for up to 500 ms (`standIn.ts`), then waits in the tab for the page
  cache's three minutes, one for each tab, so going back draws at once (`pageDocuments.ts`).

**No contract (settled).** The action defines what can be asked. A view uses what it wants of it. The built-ins support
everything, held by a test.

What is left is small: the app tells a view what to show (the action's arguments), and the user can always switch to
the built-in from the tab's menu. If a view is off, broken or not made for that file, the built-in opens.

## 3. File editing

**Settled:** the view draws the editor, cursor, find and Save. The daemon writes the file and refuses a save over one
that changed.

**Settled:** the daemon also holds the unsaved text, since a view can be unloaded or crash, and then only the daemon can
still have it. In memory only, since an edited file is often a secret. A tab's dot, the question before a close or a
restart, and a thread's request to edit all come from that. So a view needs to say only: here is the text, save it, drop it.

**Built:** the window hands its text in with `file.edit` a moment after typing stops, and at once before a save, a close,
a hidden window, a restart or a quit. A log out, a restart or a shutdown of the Mac ends the daemon and its text too: the
app holds it while there is unsaved text and asks once about all of it, and Cancel calls it off. `file.write` without text saves it, and `file.discard` drops it. A trusted plugin's view
of a File tab does the same for that tab's file and no other, and reads the text back with `file.unsaved`: the daemon
has the file from the tab, never from the view, and the window learns of each hand-in for the tab's dot and its
questions. A save marks every request to edit that file
(`file.open --edit`) as saved, in any window, and on the user's Save and tell the daemon tells the thread that asked,
with no contents: so the band works whichever window saved.

**Built:** a view may read a protected file (`~/.npmrc`, `~/.ssh/config`) that the user opened in it, and no other. "The
user opened it" means that the call came from the window's own controls, with the window's own credential: a click on a
file, or a choice in the picker. If a thread, a page or the CLI opens such a file, the tab shows its name and a Show
button, and the click on that is the user's. The daemon then lets that tab's page, and no other page, stat, read, edit and
save that one file: not its folder, not a search, not another tab of the same view (`internal/store/filegrant`). It ends
when the tab closes or goes to another file. It is not kept on disk, so after a restart of the daemon the tab offers Show
again. It follows the file and not its name: once something else is at the path, such as a link, the grant ends and the
tab offers Show again. The view that was shown the file reads it while the settings choose it and its plugin stays on and
the same package. A view's built-in, which is the app's own, reads what the user showed in its tab to any view: when it
takes the tab from a plugin that is off, failed or removed, or that the user stopped choosing, the file stays shown. What
the built-in was shown is its own: a plugin that takes the tab from it offers Show again. The daemon and the window decide
what draws a view the same way (`plugin.Snapshot.DrawnBy`, `viewChoice`). Of Code Foundry's own folder only what the app
opens for the user to edit is ever shown (`paths.Shown`: settings, a workspace's instructions, a turned-off skill); its
tokens, ports and database never are. A file that the user may show gets Show also before it is there, and Show works
once it is. The tab of a file that is never shown says that Code Foundry does not show it, and opens it in the editor: no
Retry, which could not change that.

**Settled:** the editor stays what it is today, with no new features. It is for a quick fix or a secret. Work on code goes to the agent.

## 4. Asking the user (settled)

A sandboxed thread cannot reach the network or write outside its folders, but the daemon can, and does what the thread
asks. Today `terminal.new --run` runs any command outside the sandbox, and a question is answered with the caller's own
`--yes`. The user has to be the one who says yes, and be asked as seldom as possible.

**When it asks.** Claude's permission mode has already judged the call, so Code Foundry asks only where the call would get
past that: a command that the daemon runs outside the sandbox, a plugin or skill that is installed, a terminal that the user
works in, and a few actions that speak for the user. They are the 24 marked in [the list](PLUGIN-ACTIONS.md#what-asks-first).

- **These ask nothing.** `pr.merge`, `pr.auto-merge`, `pr.review`, `worktree.delete`, `git.branch.delete`,
  `action.run`, `file.write`, and settings. A thread changes several settings with one call.
- Settings that only the user may change today become free, except four that name a program or where plugins come from
  (`advanced.claude_path`, `advanced.gh_path`, `gitops.editor_command`, `plugins.registries`): those ask, once for the call.
- An action of the project was saved by the user, or allowed when a thread added it. So adding one or changing its command
  asks, and running it does not.
- `file.write` writes anywhere the user can, for a thread, a page and a view alike. Where the sandbox matters, Claude is given
  the home folder anyway, and auto mode judges what is unsafe. Only Code Foundry's own folder is refused: what is trusted is
  recorded there. `save-as` is there for a page that wants the user to pick the place, not as a limit.
- Only a sandboxed thread asks before it runs a command or reads a terminal. Another one could do it itself. What speaks for the
  user asks in every thread.
- An update of a plugin that is on, a skill's setup script, and an update or a switch on of a Claude Code plugin or skill ask as
  their install does: what they bring runs as the user, or Claude Code loads it in every session. A shell started again in place
  of one that ran another program (`terminal.new --replace`) runs that program again, and asks as a command line does.
- Only the window and the user's own terminal answer for the user (`confirmed`). A thread's `--yes` answers the ordinary "are
  you sure" of an action that needs no yes from the user, and nothing else: the consent to a plugin that the user has not
  agreed to is asked in every thread.
- **Claude Code says whether it is sandboxed**: `sandbox_enabled` in the `system/init` message that starts each turn (tested on
  2.1.354, on and off). It has read every settings file by then, the managed ones too, so the daemon reads none, and there is
  no setting of our own. The field is not documented. When it is missing or unknown, the thread counts as sandboxed, so an
  update of Claude Code can only make it ask more.

**Who owns what.** A thread knows which thread created it. A linked tab belongs to a thread, and through it to the threads
above. A terminal says which thread or checkout it belongs to, but not who started it, and the user types in a thread's
terminals too. So "its own terminal" is not a safe rule for reading.

**Commands and what they print (settled).** A command that the user allowed runs by itself in a terminal made for it, without a
shell around it. Everything in that terminal is that command's output, so the thread can read all of it and nothing else. To
read another terminal it asks, and gets the text once.

**Without filling its context.** The answer has the exit code, the end of the output, how long all of it is, and the path of a file with
all of it, which the thread searches with its own tools, as Claude does with its background commands. **The end is at most 4,000
characters** (about 1,000 tokens), and at most 40 lines. A limit in lines alone would not hold: one line of JSON can be a
megabyte. It starts at the beginning of a line where it can, and a line longer than 500 characters is cut in its middle, with the
number of characters left out. The text is what the terminal shows, so a progress bar is its last state and not a thousand lines.
The files are deleted when the thread is archived, or removed. Until then a thread keeps 100 MB of them at most: the oldest go
first, and of one endless output the end is kept. It has the same shape in
two cases:

| | A command the thread asked to run | Another terminal |
| --- | --- | --- |
| The user is asked | once, before it runs | for each read, unless allowed for the thread |
| When the text comes | by itself, when the command ends. The thread can look before that | at once |
| What it is | everything the command printed | what is on the screen, and the scrollback in the file |
| Exit code | yes | of the last command, if the shell reports it |

A user who quotes from a terminal in the composer has handed it over, and nothing is asked.

**How a request works**

1. The thread calls the action and gets an answer at once: it waits for the user, with the request's id. It goes on, or ends
   its turn.
2. The user sees the exact command, where it runs, and what the thread says it is for, in the card that Claude's own
   permission questions use, under Needs you and in the bell. A worker's request goes to the user, not to its lead. All that
   a yes carries out can be read on the card: a new thread's first message, where it runs, its model and its files; each
   value of an edit; every thread that a remove takes. A value with a character that the user would not see is refused
   before it is asked.
3. On yes, the daemon carries out exactly what was shown, and the thread is woken with the result. On no, the thread gets
   the user's words. What can change before the yes, such as the version an update brings or a skill's setup script, is held
   to what the card named: when something else is on offer by then, nothing is done and the thread is told so.
   A call whose question cannot be worked out (what it would read fails, or finds nothing, or several) is refused, and nothing
   runs.
   A question that is out of date by the yes is put again: when a restart or a stop would lose unsaved text that its
   question did not name, nothing runs, and the card asks again with the fresh words. The thread is not woken for that.
4. "Allow in this thread" remembers this action with these arguments until the thread is archived.
5. In the user's own terminal, `code-foundry request list` and `code-foundry request answer` do the same. A thread's
   credential is refused there.

**What it protects, and what not**

- The window's token stays in its file (settled): in auto mode Claude's classifier reviews a command that reads it. Threads
  can be started with a rule that denies reading that file, for the other modes.
- `npm test` as an action runs files that the thread can edit. So does a plugin that a thread is working on.
- Claude's own questions about its tools stay Claude's. The daemon guards only what it does itself.

**Ember's own.** Its memory, requests and follow-ups are for Ember, the window and the user's own terminal, as today. Its chat
is not yet: any thread can read it with `thread.read` and finds it with `thread.search`. That closes too.

## 5. Built-in plugins (settled)

- Always on, cannot be removed, need no consent, and run no programs.
- Always the fallback. If the built-in itself fails, the app draws a plain card with Retry and a way to open the thing
  elsewhere.
- One that is not on screen is kept as any plugin's page is: the window keeps up to three hidden pages warm for three
  minutes, so that a switch back is instant, and stops their subscriptions after 15 seconds (`src/shell/pageCache.ts`).
- Which package is the built-in of a view is the app's to say, in one map (`internal/store/plugin/builtin.go`), never a
  manifest's, so that no other package can claim it. One that is not valid is left out as the daemon starts, and
  said in its log; its tabs then have the app's card, with Retry restarting Code Foundry, never an empty body.
- To change one, copy it and choose the copy in Settings. "Switch to Built-in" is in the tab menu of a replacement.
- Turning the chosen plugin off or removing it puts its views back on the built-in in the settings, from wherever it is
  asked (the daemon does it, `plugin.Options.TurnedOff`), so that turning it on again does not choose it again. A crash,
  a failed start, an update or a reinstall over it, a restart or a reload keeps the choice, and the built-in stands in
  meanwhile. So does a choice already in the settings file at start for a plugin that is off or missing.

## 6. Deleting the originals (settled)

One view at a time. The built-in gets a list of what the original does, passes it, and becomes the default. The original
is deleted in a step of its own once the user has tried the built-in. Code that core still uses moves out first. The
originals of every view are gone. Ember has a folder of its own (`ARCHITECTURE.md`, Ember's code).

## 7. What else a plugin can add (settled)

**Menus.** A command names the menus it belongs in, as today for `thread` and `pull-request`. Added: `file`, `worktree`,
`project` and `artifact`, in the same Plugins submenu. A plugin without a backend can have an item too: it opens one of the
plugin's views with the clicked thing. That is one more field on the item, and no new idea.

**Dialogs.** The user is asked in four ways: three dialogs in one frame, and a pick in the palette.

| | Drawn by | For |
| --- | --- | --- |
| The app's dialog for an action | the app | what a user can start from the palette, and what guards trust or unsaved work |
| A plugin's own dialog | the plugin, in the app's frame | everything else, and a plugin's own way of asking for one of the app's actions |
| A question, `dialog.show` | the app | a title, a text and buttons, also when the plugin has no page open |
| A pick, `picker.show` | the app | one of up to 500 rows that the plugin gives, in the palette |

**The daemon does the act, whoever draws the dialog (settled).** The app has a dialog of its own for each action that a user can
start from the palette, so that none needs a plugin's view to be open. A plugin opens that dialog, or draws its own and
calls the same action with the answers. No view needs another plugin's.

**`ask` opens the app's dialog for an action (settled; built for the rows below that say `ask`).** It is written like `yes`, on
every action that has a dialog (`dialog` in `command.list`), and there is no second way: without it nothing opens, and what is
left out is the error it always was. What else the call gives is filled in, and what is left out is not an error, since the
dialog asks for it; an argument that the dialog has no field for is refused. The call waits for the user as long as they
take, and answers with what the action answers, or `declined` when the user closed the dialog. If the work that the user
started there outlasts the action's own time, the call ends as `running` and names the read that shows the end. That work answers the
call as it ends, also when the user closed the dialog meanwhile: New workspace closed while it creates the workspace answers with
the workspace, and a refusal that no dialog shows any more is said in a toast too. A second call while one is up is
`too-many`, and so is a call while the user has that dialog open already, which the app leaves as it is: what the user put
in it is never lost to a caller. With no window open it is `unavailable`, and so is a dialog that the window could not
show, with its reason (the window declines with a `value`): `declined` is only ever the user's. A user who closes the dialog
after a try of its action was refused has closed it all the same: the caller hears `declined`, with that refusal in the
message (the window answers `refused`). It takes the place of the calls that opened a dialog when an
argument was missing, and of `pick` on `thread.move`, `thread.pr.link` and `pr.task`. The window, the user's own terminal,
a plugin's view and a trusted page can use it; a page only from a click or key, so that no dialog comes over what the
user does. A thread opens only `project.add` and `project.publish`, in a window that shows it, and does not wait: the window
says at once that it showed the dialog, or that the user has it open already (`too-many`). `ask`
with `yes` is refused. The window answers by its own run of the action, or with `dialog.answered`, and either counts only
from that window, for the dialog that it shows of that action. A caller that goes closes its dialog, unless the user
started its work there. When the page or the plugin that asked went, the app says so with an ordinary toast ("Release Notes
stopped, so its question closed."); when the caller gave up itself, as the user's terminal on Ctrl-C or a page whose tab the
user closed, it says nothing. A user's yes long after the question still runs only what it asked about: the action checks
what its yes was bound to again, and asks again when that changed.

A page's `ask` of `thread.pr.link` is checked again at the user's answer: when the page's trust, its document or
mounted version or its thread has changed, or the page has gone, nothing runs and the call is `unavailable`. When the page
goes first, its call hears `unavailable` at once, the window's place is free for the next call, and the dialog closes with
a toast ("cleanup-plan.html closed, so its question closed."; "... changed, ..." when it changed). An answer after the daemon
has forgotten the dialog, as after a restart, is refused the same way. If the user had already started the work there when
the page went, that work goes on and the call is `running`.

| Action | Its dialog |
| --- | --- |
| `project.add`, also for a new project (`from`) | `ask`: answers with what was added |
| `workspace.new`, `project.publish`, `action.add`, `action.edit` | `ask`: answers with what the action answers |
| `thread.pr.link` | `ask`: the palette's thread pick (below), whose row links it; answers with what the action answers. A page's call asks, or names the thread that the user picked in it |
| `thread.snooze`, `thread.move`, `space.remove` | `ask`: answers with what the action answers. `thread.snooze` asks for a date and a time, so an event, `save` or `snoozed=false` takes none |
| `worktree.delete`, `worktree.cleanup` | `ask`: answers with what the action answers. The cleanup dialog shows the worktrees that `worktree` picks, else every one that would go; with none to go it does not open, and the call answers ok with an empty `removed`, as a run that found nothing does |
| `pr.merge`, `pr.review`, `pr.comment` | `ask`: answers with what the action answers. The merge dialog asks how, and whether the branch goes, and merges now or when ready as the pull request allows. The review dialog keeps each pull request's unsent review: text the user wrote there, and the verdict they picked with it, win over a caller's `body` and `verdict`, which fill an empty box. The comment dialog does the same for an unsent comment, with Write and Preview, and with `ask` its `body` may be left out. Also opened from the palette for the pull request in front |
| `project.locate` | `ask`: the folder step, the palette at Locate Project Folder…'s prompt for the project, which the call names; `path` is what it asks for, so the call gives none. A project whose folder is still where it was added is refused before it opens. It answers with what the action answers. Closing the palette, going back out of the step or opening ⌘K afresh is the user's close |
| `pr.auto-merge` | None: the merge dialog turns it on, as Merge when ready, and turning it off asks nothing |
| `pr.request-review` | `ask`: the Request a Review dialog, where the user picks several people and teams (`org/team`) and asks them at once; a call's `login` is picked already. It answers with whom the user asked. Withdrawing a request asks nothing, and with `ask` is refused. Also opened from the palette for the pull request in front |
| `action.run` | None: a list to choose from, in a view or a menu |

A new thread has the composer for this (`composer.open`), which waits for nobody.

**`pick` gives the caller what the user picked.** `thread.goto`, `file.goto` and `pr.goto` open what is picked. With `pick`
they open nothing: the window shows the same page, with a chip that names what is picked and for whom ("Pick a thread for
Page "a.html""), and Enter picks. The call answers with the thread, the pull request or the file as the daemon has them, or
`declined` when the user closes the page. The caller learns only what the user picked, never the list. The same callers
may pick as may ask, a thread not: it reads the list itself. A user who has the palette open, for anything, keeps it, and
the caller hears `too-many`. The pick waits as long as the user takes, and is Guarded: when the page goes or changes, the
picker closes and the caller is told nothing of a pick. It leaves no trace in the user's own use of the page: no recent file, no query
kept. The window's own pick (stores/gotoPick.ts `pickPullRequest`) opens Go to Pull Request with sections and dimmed rows
that say why, for the palette's Merge and Review; `pickThread` opens Go to Thread, ranked as ever, for a link.

**Picking a pull request in the palette (settled).** To merge or review, the user has to be sure which pull request it is.

- With a pull request or its diff in front, or in a thread with exactly one open linked pull request, `pr.merge`'s row names it:
  "Merge #142" and its title. Enter goes to its dialog. A second row, "Merge Pull Request…", picks another, and is there with
  none in front too. It is `pr.merge.pick`, a command of the window's own and no part of the SDK. Review, comment, asking for a
  review and a link to a thread have the same two rows (`pr.review`, `pr.review.pick`; `pr.comment` as "Comment on #142",
  `pr.comment.pick`; `pr.request-review` as "Request a Review on #142", `pr.request-review.pick`; `thread.pr.link` as "Link
  #142 to a Thread", `thread.pr.link.pick`).
- A link is two picks and no dialog: the pull request, when none is in front, then Go to Thread, its chip saying "Link #142 to
  a thread". Every thread is there, the space on screen's first, as Go to Thread ranks them. One that links the pull request
  already is dimmed with "Linked"; picking it changes nothing and a toast says so. `thread.pr.link` with `ask` opens the same
  thread pick. The page's own ⋯ menu lists only the threads with a tab in the space on screen.
- The pick is `pr.goto`'s list of the open pull requests, its chip saying what it is for ("Merge a pull request"), in groups. A
  pull request is in the first group that fits, a group with none has no title, and outside a thread there is no thread group.
  For a merge: "This thread's", "Ready to merge", then "Other open pull requests". For a review: "Waiting for your review", "This
  thread's", then "Other open pull requests". For a comment: "This thread's", "Other open pull requests", then "Merged and
  closed", which has only those that the list has already: a comment goes on any of them. For a review request: "This
  thread's", then "Other open pull requests". Those that cannot be merged or reviewed now are dimmed with the reason, and stay
  pickable: a merge's blocker in the Pull Requests page's words ("Draft", "Conflicts", "Behind base", "CI failing", ...), the
  user's own for a review ("Yours: comment only"). The reason takes the place of the row's status, which it often repeats.
- The dialog names the pull request in three lines: what it does ("Merge pull request"), the repository and number, and the
  pull request's title. To pick another the user closes it and picks again. One that is not ready says what is missing, in the
  warning colour, and offers to merge when it is ready or to open it. A review names the commit it is for under its text.
- A plugin's `pr.merge` without its yes (host/invoke with confirm `ask`) opens the merge dialog in place of a plain question, with
  what the call gave filled in, and waits for the user as `ask` does: the plugin hears the merge's result, or `declined`. A merge
  has one dialog wherever it starts, and the user sees there what they merge.

**A plugin's own dialog.** `Dialog` of the page library (pagelib/dialog.tsx) shows over the whole window, with the plugin's own
React content in it and the page's state at hand. One that a click opens and that answers it is made with `defineDialog` and
opened with `openDialog`, which mounts its own outlet in the page and gives the result; the page holds no open state for it. Inside are the parts of the app's frame (components/ui/dialog-frame.tsx), so that
a plugin's dialog is written as the app's are. The page draws all of it, backdrop and frame, into a window that it opens for it: in
the app a web view over the whole window (pageview_darwin.m), shown only once it is drawn at its size, so that it comes on screen
whole; in a browser in the page itself, over its pane, with the rest dimmed. It has Escape, a click outside, ⌘Enter for the main
button, and the keyboard's way in and back; no asker is named. The plugin has everything inside, the width (sm, md, lg or its
own) and height (left out, it follows the content, and never passes the window's), and may refuse a close while there is unsaved
text. Only a plugin's page on screen in the front window opens one, never one behind a tab or kept in the cache, and never over
one of the app's own dialogs: the call is refused, not kept for later. One of the app's questions about an action always lies over it, and so
does the page's own question (`dialog.show`) asked while its dialog is on top; another plugin's question waits until it is closed. It takes no input meanwhile; what was typed in it, and where, is there again after. A trusted HTML page may get the same, through a call.
A page may refuse a close, but not keep the user there: when it kept its dialog open against three Escapes in five seconds, the app
offers the way out, a toast ("Release Notes keeps its dialog open.") whose Close it ends the dialog as its page going would
(`owner-gone`). The app counts, never the page.

**A question, `dialog.show` (built).** A title of one line, a text in Markdown, and one to three buttons, each with an id, a
label and `destructive` where it does what cannot be undone. The app adds Cancel, and the last button is the main one: a row has
no room for more, and a choice among more is a pick. A destructive button that is not the main one sits at the left, apart
(Discard … Cancel, Save), as in the app's own questions. Besides, each optional: a muted line under the title (`subtitle`, 120
characters), a notice above the buttons in the colour of its tone (`notice`, `{tone, text}`: info, success, warning or error, 300
characters; an error is read out at once), Cancel's own words (`cancelLabel`, 40), the dialog in the middle of the window rather than
near the top (`position: "center"`), and Escape or a click outside that does not close it (`dismissOnEscape`,
`dismissOnOutsideClick`: Cancel always does). The answer is the result of every dialog: `{status: "resolved", data: {button}}` with
the button that the user pressed, or `{status: "cancelled", reason}` with how they closed it (`cancel`, `close`, `escape`,
`outside`), which is no error; what is not the user's (no window, another question open, a refusal) is an error, never cancelled.
A page calls it with `ask(options)` of `@cf/view`, which rejects with a `DialogError` and its code for those, and a backend with
`pluginsdk.Ask`, which returns an error with its code: the same options and result for both. It has no fields: a form is a dialog of the plugin's own. The text draws no image and no HTML, and a link in it opens in the
browser only on a click. A title, subtitle, notice or label with a character that the user would not see is refused, as any
caller's text is. It is drawn as the app's confirmation is: no asker is named, and its main and destructive buttons take no press
in the first moment. A plugin's backend asks it, and its pages, and a page that the user trusts while it is on screen and just
after their click or key in it; a thread asks in its conversation, and an untrusted page, a picture of a page and web content do
not get it. A button grants nothing: what the caller does after it asks what it asks, as any call does. When the question was the
confirmation, the plugin passes `yes` with its call, which answers only the ordinary "are you sure".

The questions wait for the user as long as they take. The daemon keeps them in one line (`internal/command/dialog_show.go`) and
hands the window in front one at a time, the oldest first, the next once that one is answered, taken back or its window gone.
With no window open a question waits for one. It never comes over a dialog that is up, a plugin's or the app's, and waits until that is
closed; one the user opens over it sends it back to wait, first in line. When its window goes it is first in line again, for
the next window. But a page's question while its own dialog is on top is that dialog's child, which the dialog waits for: it opens
over it at once, outside the line, in the page's window, and ends with that window (`unavailable`). The window says so from where
the call came and the dialog on top (`InvokeCommandRequest.over_page_dialog`); no argument of the caller does. A plugin has one
question open at a time, over a dialog or in line, and so has a page: a second is `too-many`. A call that ends takes its question back,
and so does the plugin that stops or the page that asked going; the app says so ("Release Notes stopped, so its question
closed.") only when the user had it on screen. Closing a question means no: a page asks again only after the user's next click in
it, and a backend's next question within a minute is `unavailable`, unless the user runs one of the plugin's commands first, so
that a plugin that asks after every answer leaves the user the time to turn it off.

**A pick, `picker.show` (built).** A title, a placeholder for the search, and up to 500 rows, each with an id and a name, and
where given an icon (a lucide name, as a command's), muted text at the right, a group, and `disabled` with the reason, which
greys the row and says why at its right. It is the palette's go-to list, as Go to Thread and Go to Pull Request draw theirs
(components/palette/GotoList.tsx): the title in the chip before the field, the rows under their groups' titles, filtered by name
as Go to Thread is, then by a word of the muted text or the group; Enter or a click takes the highlighted row, and a greyed one is not
taken; Escape closes it. The answer is a dialog's result, as a question's is: `{status: "resolved", data: {item}}` with the row's
id, or `{status: "cancelled", reason}` with how the user closed the palette (`escape`, `outside`, or `close` for anything else). Its text is checked as a question's is. A pick answers the
user, so it never comes up by itself and none of a question's waiting: a page shows it after the user's click in it, a backend
only while one of its commands runs for the user (that command's `timeoutSeconds` bounds it), else `gesture`. With no window
open, or the palette or a dialog open already, it is refused at once (`unavailable`, `too-many`), and nothing waits. The pick
closes when the call that showed it ends, its page goes, or the command it answers for the user ends. A pick grants nothing.
The plugin sends every row at once: a search of the plugin's own, asked as the user types, and pages of rows may come later. A
command in the manifest with a list of rows and no code, so that a plugin without a backend can offer a pick, is planned.

**What every dialog does (settled).**

- One that is opened from a dialog comes on top of it, and the one below waits. Any other waits until those are closed. The
  question before a log out, a restart or a quit never waits.
- No button has the keyboard when it opens: its first field has it, otherwise the dialog itself. ⌘Enter or a click presses
  the main button, and plain Enter does not, also not from a field. A button that the user reached with Tab takes Enter and
  Space, and in a list or picker Enter takes the highlighted row.
- One that something other than the user asked takes no press on its main or destructive button in the first moment, since that
  was meant for what was under it. They look the same meanwhile.
- Typed text does not go without a question.
- An error is shown in place, and may bring other buttons.

**How they look (settled).** One frame, the default of `DialogContent` (components/ui/dialog.tsx), sm 448, md 560 or lg 720 wide: a title that
names the thing and the action, muted lines under it, what it shows or asks for, a line in the theme's colour of its tone (info, success, warning or error)
above the buttons, and the button row. The row has one filled main button at the right, in the theme's primary colour, or its
destructive colour where it destroys; the others are text buttons, with an optional group at the left. No icons in the buttons
or beside the title, no key hints in the text, and no × where there is a button row. A second question comes in the same dialog,
with Back (`DialogStep`). The colours are the user's theme's; a question that something else asked is drawn in the default theme
only where the theme in effect would make it unreadable. Nobody is named as the one who asks. The app's own dialogs use the frame
first. A question is `dialog.show`, a form a dialog of the plugin's own.

**One foundation.** The app's dialogs and a plugin's are drawn by two hosts (components/ui/dialog.tsx, pagelib/dialog.tsx) that
take the same things from one place. lib/dialogPolicy.ts has the backdrop, places, widths, bounds and animation. lib/dialogFrame.ts
has the close path that every close takes: a step's way back for Escape, the option for that reason, the dialog's own check
(`useBeforeClose`), then its caller's (`onBeforeClose`), with one set of reasons (cancel, close, escape, outside, owner-gone,
aborted); neither check is asked when the owner went or the opener took it back. lib/dialogResult.ts has the one result,
`DialogResult`, resolved with data or cancelled with the reason, and `DialogError`, whose code (no-window, busy, refused, hung,
invalid) says what kept a dialog from the user. A press on a toast is never one outside, in either host. On it:

- `ask` (stores/confirm.ts; `ask` of `@cf/view` and `dialog.show` for a plugin): a question, drawn by one renderer for the app's,
  a command's, a page's and a plugin's. `requestConfirm` is its short form for a yes or a no.
- `defineDialog` and `openDialog` (lib/openDialog.ts; `@cf/ui` for a plugin): a dialog that a call opens and that answers it. The
  same one opened while it shows rejects with `busy`, and the one open gets the keyboard. One that shows counts as the app's own
  dialog, so that a guarded question waits for it. A caller's `ask` of an action's dialog opens one of these, and its run answers
  the caller (stores/askedOpenDialog.ts `runAsked`).
- `Dialog` with an `open` of its own, where that state is something else's: a sheet, the palette, the theme editor's Save….

src/lib/dialogContract.test.tsx runs the contract against both hosts. src/design/dialogFoundation.test.ts keeps features out of the
foundation and lists, each with its reason, the dialogs out of the frame, those that mount their own `Dialog`, and the runs that
hold a caller by hand.

## 8. Artifacts and names

Settled names:

| Name | Is |
| --- | --- |
| **Artifact** | something an agent made for the user to look at and keep: a page, a document (Markdown) or images |
| **Page** | an HTML artifact. Decks, dashboards and small tools are pages |
| **Visual** | a drawing inside a reply. It is part of the message, not an artifact |
| **Plugin** | an installed package: views, a backend, skills, or any of these except skills alone |
| **View** | what a plugin draws in a tab. Called "surface" today |

**Artifacts are part of 1.0.0. The record and the actions come first, then the UI.**

Settled:

- The library lists only what the user saved, with the bookmark on an artifact's card or tab. It is a grid with previews, opened
  from an Artifacts row in the sidebar, under Projects. A thread lists all of its own.
- A saved artifact follows the thread's edits. A version is kept at the end of a turn that changed it, not at each write.
- One version is **current**. Going back to an earlier one makes that one current, and changes no other. The thread's file is
  set to it as well: otherwise its next edit would build on the version that the user left. That edit becomes a new version,
  and current.
- Artifacts have a folder of their own, and today's pages move into it (below).

**Threads link an artifact, and nobody owns it**, as with a pull request. The first thread made it, others link it later, and each
of them may edit it. The daemon has a record of each page already, for its trust, found by the path of its file. It becomes the
artifact's record, found by its id:

| Field | |
| --- | --- |
| `id`, `kind`, `title`, `description`, `icon` | `kind` is `page`, `document` or `images` |
| `files` | the one file that every linked thread edits. For images, several |
| `threads` | the ones that link it. A project's artifacts are those of its threads |
| `saved`, `current`, `versions` | a version has its number, time, size, and the thread that made it. The version menu shows the number and the time |
| trust, stored data, keys | by id, so moving the file loses nothing |

- **It links itself.** Nobody has to link first. An artifact is linked to a thread that attaches it, edits it, or opens it; to the
  thread from which the user opens it; and to one that the user tags it for in the composer (a group Artifacts under `@`, beside Threads
  and Files). Reading one does not link it. A link goes up to the threads above, as with pull requests. `thread.artifact.link` does it
  by hand, and with `linked=false` takes it off. Then only an edit, or the user, links it again.
- **How an edit is noticed:** Claude's edit and write calls name the file. A change made in another way, such as by a script, is found
  at the end of the turn, when versions are made, and counts for a linked thread whose turn it was.
- **What a tag tells the thread:** the title, the path of the file, the current version, and which other threads link it.
- **Every thread may write in the artifacts folder,** so that a linked one can edit a file that another thread made.
- **Two threads at once:** nothing is locked. Claude refuses to edit a file that changed since it read it, so the second one reads
  again and goes on from there. Each version says who made it.
- **What makes two attachments one artifact:** the same file, or for images the id that the first `artifact.attach` returned.
- **Versions are kept from the first save on.** Before that there is only the file. The last 10 are kept, and always the
  current one. What a page stored is not part of a version.
- **A page's version keeps what it loads.** The files in its folder that it loads as it opens (styles, scripts, fonts, images,
  media) are copied beside it, at most 200 files and 64 MiB, so that it opens as it looked; the version says how many it could
  not keep. Its URLs are read as a browser reads them, from its `<base>` if it has one. Only what a page could be served is copied, never a protected file, a name that starts with a dot, or what a link
  leads to. A version is still made by a change of the page's own file: a change of only a stylesheet makes none. Going back
  sets the page's file alone, and says which files beside it differ now.
- **How long it lives:** one that is saved stays until the user deletes it. One that is not goes with the last thread that links it.
  An archived thread still links it. A saved file in a checkout is copied by the daemon, so it outlives the checkout.
- **Ember's are Ember's.** One that only Ember's thread links, and that the user has not saved, is for Ember, the window and the
  user's own terminal, as Ember's chat is: its title and its file say what was talked about. For another thread, a page or a plugin
  it does not exist, in every action and in watches. Once another thread links it too, as when Ember gives it to one, or the user
  saves it, it is everybody's, and Ember is not named among the threads that link it.

| Action | |
| --- | --- |
| `artifact.attach` | adds a card for it to a thread, and links it |
| `artifact.list` | of a thread, a project, or the saved ones. With `artifact`, that one with its versions |
| `artifact.open` | opens one, or an earlier version of it. `page.open` stays for an HTML file by its path |
| `artifact.save` | puts it in the library, or with `saved=false` takes it out |
| `artifact.edit` | title, description, icon, or which version is current |
| `artifact.delete` | after the user agrees: the record, its versions, and its files in the artifacts folder. A file in a checkout stays |
| `thread.artifact.link` | links one to a thread, or takes it off, as `thread.pr.link` does |

**The move (built: the step `artifacts-folder` in `internal/upgrade`).** Once, when the first 1.0.0 daemon starts:

1. `~/.code-foundry/pages` is renamed to `~/.code-foundry/artifacts`. Its folders per thread stay as they are. From
   then on, a folder's name says only where a file was made. A link with the old name stays, since old replies, and what Claude remembers of a conversation, name the old paths. The daemon
   follows links already, so there is still one place and one record.
2. Trust, owners and stored data, which are found by a page's path, go to its new path: a page's folder in
   `page-file-storage` is renamed after it, and the rows that name it get the new path. What older versions kept apart
   from the trust record (the user's answers, an agent's write) is written into it first, and nothing reads them after.
   Keychain items are never touched: a folder that moves keeps the name they were saved under. Finding all of it by
   the artifact's id instead of by the path is left for later: every old path leads to the new one through the link,
   so nothing is lost by a path in the meantime.
3. The database and the storage folders are copied first, and a failure leaves everything as it was, for the next start.
   What was in the way of the new name, such as a folder `artifacts` that the user made, is kept under another name.

A page in a checkout stays there, because it is part of the user's repository. It gets a record all the same: not
from the move, but when a thread attaches it, as today.

A page opened outside Code Foundry should look the same. Today its styles come from the daemon, so as a plain file it has
none. It opens in the browser through the daemon, and is exported as one file with the styles in it.

## 9. Gaps, and when to close them (settled)

The daemon has the data that a replacement view needs. What it lacks is the decisions, which the window makes today.
Each gap is closed before the view that needs it, or its rules are copied into every replacement.

| Gap | Today | Target | Before |
| --- | --- | --- | --- |
| What a pull request needs from the user | Closed: each pull request in `pr.list` and `pr.get` has its `status` and the user's `needs`, and every place reads them. The window and the preview plugin show them all. The bell picks fewer on purpose, because it interrupts: no draft, no row not read yet, a conflict only when GitHub says the branch conflicts, changes only until the author pushes, and no review that a review thread took | `pr.list` and `pr.get` say it | the pull request views |
| Whether it can merge, and why not | Closed: `pr.get`'s `merging` says what blocks a merge (`blocker`) and why (`reason`), or that GitHub has not said yet (`unknown`), which refuses nothing. `pr.merge` holds every caller to that rule. The window and the preview plugin read it; their rows still show GitHub's facts, such as a conflict on a draft | `pr.get` says it, and `pr.merge` holds to the same rule | the pull request views |
| Which thread gets a task | Closed: `pr.get`'s `work` says where each kind of task goes for who asks, and the other places it can go; `pr.task` without `thread` or `new` hands it there, by the same rule. A thread's own agent never gets its task back. The pull request page's task buttons and their menus read it | The daemon chooses, for every caller | the pull request views |
| A diff is read in two ways | Closed: `diff.get` lists the files of both, with their totals, and both it and `diff.file` can be followed | `diff.get` and `diff.file` for both | the diff view |
| Unsaved text | Closed: the daemon holds it in memory, and asks before it is lost | The daemon holds it in memory, and asks before it is lost | the file view |
| A thread's request to edit a file | Closed: the daemon tells the thread that it was saved | The daemon does | the file view |
| Projects, worktrees and Git from a plugin's view | Closed: a view calls every public action by its public name, follows a fetch, pull or push in `worktree.list` and the window in `layout.get`, and moves the user only after a click in it. What its backend may not do it may not either: it installs, turns on or off, updates, restarts and removes no plugin, and types nothing into a shell ([PLUGIN-ACTIONS.md](PLUGIN-ACTIONS.md#what-asks-first)). `plugin.act` and `plugin.new` are for an author at the command line | Every public action is | the projects view |
| Pointing at something | Closed: `composer.stage` takes quotes with their file and lines, and files, for any thread, which the daemon holds until a window shows it | Quotes with their file and lines, and images, for any thread | 1.0.0 |
| A plugin's question to the user | Closed: `dialog.show` asks one question and gives the plugin its answer, also when no window is open yet; the questions wait in one line, and none is asked twice | `dialog.show`: one question, one answer | 1.0.0 |
| A thread's way out of its sandbox | `terminal.new --run`, or `action.add` and then `action.run`, runs any command, and `--yes` answers the question | The user says yes, in the app or in their own terminal | 1.0.0, or sooner |
| Which threads need the user | Closed: `thread.list` says what each one needs the user for (`needs`, and `needsAnswer` for an ask), and `ember.task.list` of each worker and its team; the sidebar, the space tabs, the Dock badge, Ember's slot and board and the CLI read it | `thread.list` says it, and the badge, the bell and `thread.next` use it | 1.0.0 |
| Online or not | Closed: `app.status` says it. While the Mac is offline GitHub's polling, the projects' fetches, the update check and the registries wait, with no error, and go on at once when it is back. What the user asks for is always tried | `app.status` says it. What needs the network pauses, and goes on by itself. What the user asks for is always tried | 1.0.0 |
| Theme contrast | Checked only while a window is open | The daemon checks it | any time |
| Drawing a page or a view for a check | Needs a window | Works without one | can wait |

A built-in plugin may use public names only. A test holds that, so a replacement can always do as much.

## 10. Ember's side chats (part of 1.0.0, not designed yet)

Like a project in Claude Code: one conversation for one area of work, which starts threads, knows their state, and has
instructions and a memory of its own. Code Foundry has the parts: Ember has the conversation, the tasks and the memory, and a
workspace has the repositories, instructions and skills. So a side chat is probably Ember in a workspace. It is core. It is
designed after the views, and may change `ember.open`, `ember.status` and `ember.task.list`.

Publish and Initialize Git do the job themselves (settled): there is nothing for an agent to judge, only an owner, a name and
a visibility for the user to choose.

## 11. One-time code to remove (settled)

**The rule:** what 0.29.0, the last stable release, has already done at its first start is not done again. Who updates from an older
version straight to 1.0.0 keeps their threads, projects and settings, and loses some old arrangements.

| Code | Lines, with tests | |
| --- | --- | --- |
| Import of the panels from before 0.22 | about 7,200, with its test data | Done (#1430) |
| About 135 RPCs that only the daemon calls, or nobody | | Being removed |
| Copying what pages stored per thread to each page (`carry.go`) | about 700 | Being removed |
| Settings steps that 0.29.0 has done: keeping Tabs on an old home, two resets | about 500 | Being removed |
| The window's ways around an older daemon, in about 35 places | | Being removed: one check. If the versions differ, the window says so with Restart now |
| The way back to a build from before 0.22 (`LayoutWayBack`) | about 100, and its SQL | Being removed |
| Trust worked out from the answers of older versions (`olderTrust`) | | Done: the move writes it into the records |

**What has to stay, since removing it would cost a user something of theirs:**

- The database's migrations. Everybody's database was made by an earlier version, and without them it does not open.
- What 1.0.0 changes itself: the move of the pages, the keys a user has changed (their commands get new names), and threads whose
  default model is still the old one. Nobody on 0.29.0 has had these.
  They are all in one place, `internal/upgrade`: one file for each version that they lead **to**, and each step says so. **They are
  kept.** In a place of their own they cost little, and somebody who updates late, past several versions, gets every step in order.
  The database's migrations are not among them.
- The small tables of retired models, settings and names. A saved value can be years old, and each costs a line.
- The page library's addresses without a version number, which pages that agents wrote use.

## 12. Build order (settled)

Each step is a few pull requests by workers. Steps in one stage run side by side, since they touch different code.

| Stage | Step | Needs from the user |
| --- | --- | --- |
| **0. Clearing** | The security fix (done), unused RPCs, one-time code | |
| **1. Foundations** | **Names:** keys and palette rows carry arguments, then the 200 names, one area at a time, with the user's own keys translated | |
| | **Requests:** the queue, the sandbox check, a command in a terminal of its own, and the answer that wakes the thread | the card is approved |
| | **Dialogs:** `ask` and `pick`, the app's dialogs for merging and reviewing, one frame used by the app's own dialogs first, then a plugin's own dialog | the prototype, and picking a pull request |
| | **Artifacts:** record, links, versions, actions, and the move of the pages | the UI, drawn meanwhile |
| **2. The daemon decides** | The gaps of section 9 that the built-in views need, and the rest of the window's reads by name | |
| | Every public action can be called from a plugin's view | |
| **3. Views** | Pull requests (`prs` and `pr`), then `diff`, `file`, `projects`. Each becomes the default and its original is deleted | a trial of each |
| | Ember gets its own package. The UI of artifacts | a trial |
| **4. Ember** | Its side chats, and the changes to its API that they need. After it, Ember is on for everybody, with no switch | the design first |
| **5. Release** | The contract is closed: a test that built-ins use public names only, the skills and guides, agents trying every action | |
| | A full pass over the app, then tip for a while, then 1.0.0 | says when |

Names come first because every later step adds or uses some. Ember's side chats come before 1.0.0, since they change Ember's API and
Ember is then on for everybody.

### Where it stands (2027-01-01)

Stage 1 is built, except for the dialogs, whose plan is section 7. Stage 2 is built, and so is the page bridge of PLUGIN-INTERNAL. Stage
3 is under way: the bundled views of pull requests, diffs, files and the Projects pages are on main. They are the views'
built-ins. Their originals are gone.

| Stage | Step | Done | Left |
| --- | --- | --- | --- |
| 0 | One-time code | #1430, #1432, #1434. Steps have their place: `internal/upgrade` (#1436). `olderTrust` is read a last time by the move of the pages (#1453) | – |
| 0 | Unused RPCs | 264 to 129 (#1433, #1439, #1442), then to 64 as the window's reads moved to the names: settings, updates and skills (#1512), searches and threads (#1520), prompts and pending asks (#1527), files (#1534), projects (#1539), dictation's word list (#1542), the layout and its ui calls (#1545), worktree detail and branch reads (#1553), the plugins page (#1558). Then to 53 as the page bridge went from 20 RPCs to 9 (#1572, #1578, #1586, #1603, #1608), and to 47 as the diff view's original went | The rest of [PLUGIN-INTERNAL.md](PLUGIN-INTERNAL.md) |
| 1 | Names | Keys and rows with arguments, the table of old names, and the guide for each area (#1437). Every area on its 1.0.0 names: window (#1443), pull requests (#1448), Ember, search and memory (#1450), app (#1456, #1457), artifacts and plugins (#1461), projects (#1463), files (#1465, #1469), threads (#1455, #1470, #1471). Each read a command of its own (#1475), and `command.list` in place of `plugin.menu`, `data.*` and `daemon.capabilities` (#1481) | – |
| 1 | Requests | Command lines and actions (#1444). Terminal reads and output files (#1447). Plugin and skill installs, and Code Foundry's own folder (#1451). Private files, and a socket call taken for the process that makes it (#1460). What speaks for the user, the settings that name a program, and permission modes (#1476). Updates, setup scripts, and whose yes counts (#1478). The threads that a sandboxed thread starts (#1479). A call whose question cannot be worked out is refused (#1484). Cards that show all that a yes carries out, and a question put again when its answer would lose newer unsaved text (#1489) | – |
| 1 | Artifacts | Record, links and actions (#1438). Versions, saving, deleting, export and the browser (#1446). The move of the pages (#1453). Ember's artifacts kept to Ember and the user (#1490). The tag in the composer (#1492). Files beside a page in an earlier version (#1493) | The UI |
| 1 | Dialogs | Which there are and what they do (section 7). `ask`, for twelve actions (#1701, #1703, #1708), which the built-in views use. The app's merge dialog, with Merge when ready, and its review dialog, from the palette for the pull request in front and with `ask`. `pick` on the three switchers | `ask` on the rest, and the palette's pick of a pull request to merge or review. These do not wait for the prototype |
| 2 | The daemon decides | What a pull request needs from the user (#1501), whether it can merge (#1504) and which thread gets a task (#1510). `diff.get` and `diff.file` for a pull request too (#1499). The daemon holds unsaved text (#1516) and answers a thread's request to edit a file (#1556). Quotes and files staged for any thread (#1503). What each thread needs the user for (#1496), and `thread.next` (#1494). Online or not (#1488, #1498) | The gaps of section 9 that wait for 1.0.0 or later |
| 2 | Actions from a view | Every public action from a plugin's view: projects, worktrees, Git and actions (#1506), pull requests (#1511), threads (#1514), the window (#1519), data (#1522), plugins, terminals, pages and the app (#1536). A page waits as long as an action takes (#1529), and a view hands in its text without a click (#1535). A page's acts, of either kind, on `Command.Invoke`, with one way of asking the user (#1591, #1596, #1603, #1608), and their reply says how far the page's watches must be (#1604). An HTML page opens a plugin's view (#1600) | – |
| 3 | Built-ins | A built-in view stays on and stands in for a plugin that is off, failed or removed (#1544). A test holds the built-ins to public names (#1538). A built-in is its view, with no show command of its own (#1571), takes once what the window kept for the original (#1573), and keeps a shown file's grant (#1564) | – |
| 3 | Pull requests | The bundled pull requests preview reaches parity (#1554) and is read ahead like the window's views (#1546). What core shares moved out of the pull request views (#1540). Its e2e runs against the plugin pages, measured beside the originals (#1570), and a plugin's page starts in a spare view (#1579). The bundled package is the views' built-in, named pull-requests, and after the user's trial the originals are deleted | – |
| 3 | Diff | The bundled Diff Viewer reaches parity (#1543) and is one view for a checkout and a pull request (#1552). The diff views' e2e tests run against it (#1562). What core shares moved out of the diff views (#1548). The bundled package is the view's built-in, for Diff tabs and the pull request and commit diffs, and after the user's trial the originals are deleted, with the six RPCs that only they called | – |
| 3 | File | The bundled File Viewer draws every kind (#1551), plays video and audio itself (#1555), and shows a protected file that the user opened (#1550). The page and the code view moved out of the File tab (#1541, #1549). It says which files it is for (#1574), shows several images (#1585), has the File tab's path chips and looks (#1581), and edits in place and answers a thread's request (#1565, #1589, #1597). The bundled package is the view's built-in, for File and Gallery tabs, and the original is deleted, with the window's own edit sessions | – |
| 3 | Projects | What core shares moved out of the Projects pages, and the public names they lacked (#1598). `project.add` from a page waits for the dialog (#1607). The bundled Projects package reaches parity (#1631, #1701, #1783) and its e2e runs against it (#1640). The bundled package is the view's built-in, and after the user's trial the original is deleted | – |
| 3 | Ember's package, the artifacts' UI | | Not started |

**The keys that a user has changed are translated by one upgrade step for each area.** A step runs once on a home, so a single step
would miss the areas that land after it on a tip build.

**UI tests that fail now and then** in a full `make gui-e2e`, and pass alone: `snooze-event.spec.ts:35` (the Snooze submenu does not open
on hover) and `lineage.spec.ts:156` (Previous agents does not unfold), both still passing with every stream and command delayed;
`compose.spec.ts` "a long PDF's preview" (no page count after 5 s: the count waits for the first page's thumbnail, which waits for a
system font, and a slow font load fails it the same way).

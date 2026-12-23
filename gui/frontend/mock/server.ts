/**
 * Mock code-foundry daemon for frontend development and e2e tests.
 *
 *   bun run mock            # http://127.0.0.1:7788, token "dev-mock-token"
 *   MOCK_PORT=7799 MOCK_TOKEN=secret bun run mock
 *
 * Serves Health, Terminal, Project, Filesystem, Gh, Command, Settings, Ui, Thread, Action, GitOps, Update,
 * Plugin, Skill, Memory, Notification, Ember, Dictation, Search, Layout and Event over Connect (HTTP/1.1,
 * like the real daemon's loopback listener for browsers), with bearer auth and
 * permissive CORS, and the streams the GUI tunnels over a WebSocket at /stream/ (mock/tunnel.ts).
 * Non-RPC control endpoints for tests live under /__mock/:
 *
 *   GET  /__mock/invocations | writes | threads | streams
 *   GET  /__mock/waits                            (every thread.wait held, until its caller aborts it: mock/bridge.ts)
 *   POST /__mock/waits/hold?on=true|false         (thread.wait over Invoke is held instead of waiting for the thread)
 *   GET  /__mock/fetches                          (every proxied page fetch: mock/proxyFetch.ts)
 *   POST /__mock/page?path=…[&artifact=id|&artifact=][&owner=s-1|&owner=][&how=shown|written][&at=<ms it first did>][&trusted=true|false][&key=<name>&service=<origin>][&unavailable=<reason>]
 *        (a page file's owner, trust and saved key, or why it is no page: mock/pages.ts; answers its PageAccess)
 *   POST /__mock/reset                            (a new home: layout.threads_open_as unset, so Panes)
 *   POST /__mock/install?state=existing|fresh     (the daemon's first start after Panes became the default:
 *        existing writes layout.threads_open_as = tabs when unset and posts the one notice, source "app";
 *        fresh does nothing; once per reset. World.simulateInstall)
 *   ProjectService.SearchGitHub / LookupGitHub / Clone: mock/clone.ts (a project named "fail" fails
 *        to clone; octo-org/already-here's destination exists)
 *   ProjectService.Create / ListPublishOwners / Publish, project.create, project.github.publish:
 *        mock/create.ts (publishing private to octo-org, or a repository named "taken", fails like gh)
 *   POST /__mock/thread/attention?id=s-1
 *   POST /__mock/thread/status?id=s-1&status=busy|idle|attention[&reason=question: Which color?][&busyTool=Bash make check]
 *        (busyTool: Thread.busy_tool, kept only while busy and not compacting; "" clears it)
 *   POST /__mock/thread/stop?id=s-1&reason=crashed&code=139[&status=busy|idle|attention]   (the process ends: a crash, or reason=idle for the idle stop)
 *        (status: what it was doing at that moment; busy, or asking, ends as ERROR "interrupted", other
 *        statuses persist, like the daemon)
 *   POST /__mock/status-kinds                     (one thread per status kind: approval, question,
 *        plan, finished, Claude error, busy, idle, interrupted, and a stopped lead still showing
 *        a question it passed up)
 *   POST /__mock/auto-tidy[?days=4]               (one auto-tidy pass, as if that many more days had passed: with
 *                                                 threads.auto_save_after / auto_archive_after on, idle threads are saved
 *                                                 for later (Auto) and old saves archived, one card per kind; mock/autoTidy.ts)
 *   POST /__mock/snooze-holds                     (snoozed s-8 working, and a snoozed thread asking for
 *        a permission: docs/notes/snooze-holds-archive-refuses.md)
 *   POST /__mock/workers?state=live|needs|frozen|passup|passup-working|passup-permission|running|next-turn|long  (a lead with three workers for the worker card: s-wl-lead and
 *                                                 s-wl-1..3; mock/workerCard.ts, World.addWorkerCard; passup: s-wl-2's
 *                                                 thread ask passed up to the user, the lead in Needs you with it,
 *                                                 answered through thread.respond: mock/passUp.ts; passup-working: the lead
 *                                                 works on under it, Interrupt stops it; passup-permission: s-wl-3's
 *                                                 permission prompt passed up by the app after the lead's answer was refused)
 *   POST /__mock/workers/step                     (its working worker finishes now and the lead's turn for it lands;
 *                                                 running: the next worker starts in the user's turn, then it ends;
 *                                                 long: one more reply lands at the bottom)
 *   POST /__mock/peers?state=waiting|replied|asked-back|workers|frozen  (two lead threads talking, both sides:
 *                                                 s-pl-a sender, s-pl-b receiver; mock/peerLines.ts, World.addPeerLines)
 *   POST /__mock/peers/step                       (s-pl-b answers now: s-pl-a's line changes in place)
 *   POST /__mock/lineage                          (thread lineage: a creator, the child s-l-child with
 *        six siblings, one archived, and a child of its own; every child out of the
 *        sidebar while its creator exists; World.addLineage)
 *   POST /__mock/shell-sidebar                    (the shell sidebar's rows: asks, a long title, threads without a
 *        project with and without counts: World.addShellSidebar)
 *   POST /__mock/needs-you                        (four threads waiting on real asks: a long command, a question,
 *        a short command without a project, three requests at once: World.addNeedsYou)
 *   POST /__mock/live-count                       (the sidebar's live count: a working thread with background
 *        subagents, a lead "waiting on 2 child threads and 1 subagent" with a nested lead,
 *        one waiting on a shell alone; World.addLiveCount)
 *   POST /__mock/thread/focus?id=s-3     (FocusThread intent, explicit as thread.focus)
 *   GET  /__mock/layout                           ({rev, state, viewport, applied, seeds}: the layout as internal/layout's
 *        JSON, the last SetViewport, every Apply as an op and client id; mock/layout.ts)
 *   POST /__mock/layout?seed=empty|one-thread|thread-and-diff|grid|spaces   (that layout as one commit; or
 *        the body's state, internal/layout's JSON, for any other tree)
 *   POST /__mock/layout/newer?on=1|0          (a newer build wrote the stored layout, or not: sent as a snapshot,
 *        as a restarted daemon's; the window's line under the grid says changes are not saved)
 *   POST /__mock/layout/service?off=1|0       (off: a daemon from before the shell: LayoutService is the mux's 404 and
 *        the event stream sends no layout, for streams opened after it)
 *   POST /__mock/layout/import?imported=0|1&fail=N&error=…&delay=ms   (the first-load import's mark, set
 *        after a reset (the world is a daemon in use); imported=0 is a database that never ran it; the
 *        next N ImportLegacy calls fail; each answers after `delay`; GET /__mock/layout lists the calls as `imports`)
 *   POST /__mock/emit   (the body's {"intent": <UiIntent as Connect JSON>} to every window, as a
 *     command emits it; answers {"delivered": <watchers>})
 *   POST /__mock/thread/transcript?id=s-3[&missing=false]   (Claude Code deleted the thread's transcript:
 *     Thread.transcript_missing; stopped and held; thread.send and thread.fork refuse it)
 *   POST /__mock/thread/naming?id=s-1[&on=false]   (the name held in regeneration until turned off: muted and italic in the sidebar and its tab)
 *   POST /__mock/thread/setup?id=s-1&state=running|fresh|warn|multi|failed|cancelled|done|done-warn[&queued=1]
 *     (Thread.setup: the thread stands where that script of mock/setup.ts leaves it, with no cwd
 *     until it is placed and held, and its timeline is its first message and, for a setup that did
 *     not finish, the synthetic turn end. Scripting another state moves it on, keeping the message,
 *     and watchers get a new snapshot, as for a retry. queued: a message sent during the setup waits there)
 *   POST /__mock/thread/facts?id=s-1[&report=done|blocked|failed|progress|finished|none&summary=…&data=…&ago=<s>][&budget=2.5]
 *        [&pluginEnvStale=true&pluginEnvChange=…][&wakePending=true][&reseedPending=true][&seedPending=true]   (areas/lifecycleBackend.ts)
 *   POST /__mock/thread/archive?id=s-1[&archived=false]   (thread.archive as the CLI's --yes does it:
 *                                                 closes, removes its shells, unpins, stamps; false unarchives;
 *                                                 child threads go along: World.archiveCascade)
 *   POST /__mock/thread/forget?id=s-l-parent      (forgets that one thread, no cascade: its children's
 *                                                 creator no longer exists, so they join the sidebar)
 *   POST /__mock/thread/wake?id=s-1               (the snooze ends now: needs attention "snooze ended", World.wakeThread)
 *   POST /__mock/thread/snooze-event-fire?id=s-1[&by=…]  (the event a snooze until an event waits on happens: World.endEventSnooze)
 *   POST /__mock/thread/snooze?id=s-1&until=2m|<RFC 3339>[&save=true]   (thread.snooze as the CLI's
 *                                                 --yes does it: closes, removes its shells, unpins, unarchives;
 *                                                 live=1: only the snooze, the thread left running: World.markSnoozed)
 *   POST /__mock/thread/wakes?id=s-r1             (the sample wake subscriptions on that thread in its current state: mock/wakes.ts)
 *   POST /__mock/thread/cache?id=s-r1&ago=<seconds>[&tokens=N&model=M]   (a thread's last result that long ago; only tokens: its context, the result's time kept; mock/context.ts)
 *   POST /__mock/thread?state=permission|question|streaming|idle|…   (the scripted thread s-r1:
 *        mock/thread.ts, every state in its THREAD_STATES); POST /__mock/thread/delta?text=… | /__mock/thread/stream?text=… |
 *        /__mock/thread/finish[?total=1.5&turnCost=1.5&model=claude-sonnet-5] (the turn_end's figures) |
 *        /__mock/thread/tool?command=…|name=…&input=<json>[&done=1] (a tool call that starts running now, a live turn's running row;
 *        done=1: one that already finished) |
 *        /__mock/thread/fail-turn[?subtype=error_max_turns] (the next message's turn ends in error
 *        before any text; default error_during_execution);
 *        /__mock/thread/api-error[?text=…] (the next message's turn ends with Claude Code's API-error
 *        text, api_error set; default "Invalid API key · Fix external API key"); GET /__mock/thread/calls;
 *        /__mock/thread/wake-fire?sub=…, /__mock/thread/wake-status?sub=…&status=… (state=waiting's wake rows: mock/wakes.ts) |
 *        /__mock/thread/reply?id=s-r1[&unanswered=turn ended|archived|removed] (state=replies's open question answered, or
 *        not: mock/replies.ts) |
 *        /__mock/thread/mcp-age?id=s-r1&ago=720 (the last MCP check that many seconds ago: mock/mcp.ts) |
 *        /__mock/thread/mcp-servers?id=s-r1&keep=t3-code,github (only those of the six: mock/mcp.ts)
 *   POST /__mock/thread/steer?do=late[&on=0]       (the next Cancel of a queued steer finds it read by Claude)
 *   POST /__mock/thread/steer?do=hold[&on=0]       (a message sent mid-turn stays queued until do=read or do=drop;
 *        default: Claude reads it 600ms after it lands) | ?id=s-r1&do=read[&item=…][&reply=0] (Claude reads the queued steers
 *        and answers in the same turn, or as the next once the turn ended: /finish first for "too late"; reply=0: no answer, the turn
 *        goes on as /tool, /stream and /finish script it) |
 *        ?id=s-r1&do=drop (Claude never reads them: "not sent"; /thread/stop does it too)
 *   POST /__mock/thread/ask?id=s-r1[&kind=question|permission]   (Claude asks in the thread's turn: the captured
 *        AskUserQuestion or a Write permission, for any running thread; MockThreadLogs.askNow)
 *   POST /__mock/thread/retry?id=s-r1&in=20&attempt=3&max=10&status=429&error=rate_limit | ?id=…&clear=1
 *        (Claude Code is retrying an API error: Thread.retry; clear ends it)
 *   POST /__mock/terminal/exit?id=t-s1-shell&code=1[&keep=1]   (the process exits; keep=1: a
 *                                                 shell stays, exited, as if the reaper were late)
 *   POST /__mock/terminal/print?id=t-top   (the request's body as program output on it)
 *   POST /__mock/terminal/flood?id=t-top   (the request's body, a line, printed as fast as `yes`
 *                                                 does until the shell reads ^C)
 *   POST /__mock/terminal/new?delay=700&fail=reason   (terminal.new takes that long; its next run
 *                                                 fails with that reason; reset: at once, no failure)
 *   POST /__mock/terminal/facts?id=t-0123456789ab[&liveCwd=/tmp][&foreground=make dev][&lastCommand=…]
 *                                                (what the process table says of a terminal: its
 *                                                 directory, its foreground job, its last command)
 *   POST /__mock/daemon/restart                   (every shell goes without a removed event and the
 *                                                 event streams end: the GUI reconnects and Lists)
 *   POST /__mock/thread/hold?id=s-1&id=s-5   (the clock stops changing them: s-1 stops flipping
 *        busy/idle, a starting or closing one does not settle; the sidebar order then holds still.
 *        e2e's resetMock holds s-1 and s-5.)
 *   POST /__mock/link-pr?thread=s-1&slug=owner/name&number=12[&ago=<ms>][&up=1]   (Claude linked a pull
 *                                                 request ago ms ago; deduplicated by URL like the daemon;
 *                                                 up=1 copies it up the creator chain)
 *   POST /__mock/thread-new?delay=700&setup=150&start=2000   (how long thread.new takes to make a worktree (100 ms),
 *        to set up without one (5 ms), and how long a spawned Claude takes to answer the handshake (3 ms): until
 *        then a thread is STARTING. Each until the next reset.)
 *   POST /__mock/thread-setup?state=failed       (where the next background thread.new stops: mock/setup.ts)
 *   POST /__mock/worktree/dirty?path=…&modified=2   (the worktree has modified files; 0: clean)
 *   POST /__mock/worktree/commit?path=…           (`git add -A && git commit` there, made outside the app: what the disk
 *        holds becomes HEAD's, a new head, ahead and base_ahead +1; 409 when there is nothing to commit)
 *   POST /__mock/leftovers?project=repo-cf[&clean=1]   ("Worktrees without threads": cf/perf-spike with 3 commits
 *                                                 not in origin/main, cf/old-copy with 4 uncommitted files (merged
 *                                                 otherwise), each with an archived thread, and exp/shaders made outside
 *                                                 the app; clean=1 adds cf/usage-polish, clean and merged: World.addLeftovers)
 *   POST /__mock/workspace?name=login&projects=repo-cf,repo-gp[&root=…&primary=…&instructions=CLAUDE.md&skills=a,b]
 *                                                 (a workspace: a saved project set; nothing on disk changes)
 *   POST /__mock/workspace/root-missing?workspace=mono[&missing=false]   (its root folder is gone until workspace.set-root)
 *   POST /__mock/set-thread?projects=repo-sk,repo-wr[&project=…|workspace][&workspace=…][&branch=feat/x][&name=…]
 *                                                 (a thread over a project set; a branch: worktree mode, none: in place)
 *   thread.new --like and thread.new-like copy a thread's set, branch, workspace and mode; thread.new's
 *   sets and thread.new-like return the collision hints as warnings (mock/projectSets.ts);
 *   thread.workspace sets a thread's workspace reference; thread.project.add and .remove change a
 *   thread's set (its workspace reference goes; a dirty member's removal asks first).
 *   POST /__mock/thread-info?scenario=single|archived|ws9|home|child-server|lists   (the thread info card's fixtures, lists: a long day's PRs and agents for the folds; World.addThreadInfo)
 *   POST /__mock/multi-thread?projects=repo-cf,repo-gp[&project=repo-gp&branch=feat/x&name=multi&workspace=login&createdBy=s-ti-1]
 *                                                 (a worktree-mode thread over several projects, its worktrees made)
 *   POST /__mock/empty                            (a fresh install: no projects, threads or terminals)
 *   POST /__mock/welcome                          (a first run: empty, then s-welcome with no project and its
 *                                                 busy demo child s-welcome-demo; World.addWelcome)
 *   POST /__mock/threads?project=repo-cf&count=3&status=busy|idle|attention[&prefix=Job]
 *   POST /__mock/workspace-thread?workspace=login[&project=repo-gp&name=driver&status=busy]
 *                                                 (a connected thread that references the workspace, its
 *                                                 members as its set, in project's main worktree)
 *   thread.run-in queues a move (pendingWorktreePath) that lands ~2s after the thread is not busy.
 *   thread.move (and ThreadService.Move) takes a thread without a project into a project or a
 *   workspace: pending_move and naming for ~600ms, then renamed and placed (World.moveThread).
 *   POST /__mock/thread/move-fail[?message=…]  (the next moves fail after the wait; no message: they land)
 *   POST /__mock/thread/move-delay?ms=3000     (how long a move takes)
 *   thread.new takes workspace and/or projects (the set; new-worktree makes worktrees on a new
 *   branch), or no-project (a thread in the home directory with no project or workspace).
 *   GET  /__mock/attachments                      (StageAttachment uploads: path, name, type, size, pages)
 *   POST /__mock/attachments/hold?on=true|false   (StageAttachment waits until on=false: a send mid-upload)
 *   POST /__mock/attachments/read-hold?on=true|false   (ReadAttachment waits until on=false: a draft's bytes loading)
 *   FilesystemService.ListSkills / SearchFiles: mock/filesystem.ts (project skills review and
 *        deploy in every project, user skill commit; DEFAULT_FILES in every project)
 *   POST /__mock/files?project=repo-cf&path=a.ts&path=src/b.ts   (that project's files; no path:
 *                                                 none; reset restores DEFAULT_FILES; several
 *                                                 projects: project=a&path=x&project=b&path=y)
 *   GET  /__mock/files/calls                      ("skills <project,…|-> <includeUser>", "search <project,…> <query>",
 *                                                 "text <project,…> <query>")
 *   FilesystemService.SearchText: mock/textSearch.ts (SearchFiles' files; contents from the mock
 *        disk, DEFAULT_TEXT, or one line naming the file)
 *   POST /__mock/text?project=repo-cf&path=src/a.ts&text=…   (files' contents for text search: path=
 *                                                 then its text=, repeated; reset forgets them)
 *   POST /__mock/text/delay?ms=300               (each SearchText message waits this long; reset: 0)
 *   Include patterns (files.include_ignored, ProjectService.SetIncludeIgnored, SuggestIncludeIgnored,
 *        FileMatch.ignored): mock/includeIgnored.ts (every git project has its IGNORED entries; one
 *        whose files POST /__mock/files set has none until this sets them)
 *   POST /__mock/ignored?project=repo-cf&path=.env&dir=dist&file=dist/a.js   (that project's ignored
 *                                                 entries: path= a file, dir= a collapsed folder whose
 *                                                 file= follow it; reset restores IGNORED)
 *   POST /__mock/ignored/cap?files=2             (a search lists at most this many included ignored files per
 *                                                 project and says it cut them, as fsx.MaxIncludedFiles; reset: 20,000)
 *   FilesystemService.ReadFile, WriteFile, PreviewFile (+ GET /preview/<grant>/<path>), ProjectService.GetWorktreeCompareFile: mock/files.ts (code-foundry's README.md,
 *        src/app.ts, docs/preview.html, docs/logo.png, docs/; every detail's changed files)
 *   POST /__mock/compare/files?count=500[&first=10]  (that many more files in every comparison, and that many sorting above them all; reset: none)
 *   POST /__mock/compare/commits?count=800[&subject=N]   (that many more commits on every comparison's list, older than the rest;
 *        subject: N more characters on the newest commit's subject; reset: none)
 *   POST /__mock/fs/write?path=…&text=…[&touch=1] (a file's contents on disk, the request's body without text, or touch=1: only its time; reset restores the fixtures)
 *   POST /__mock/fs/remove?path=…                 (a file or folder gone from disk, as rm -rf; a write under it brings the folders back; reset restores)
 *   POST /__mock/env?VISUAL=…&EDITOR=…            (the daemon's environment: each key set, or unset when empty; reset clears it: mock/daemonEnv.ts)
 *                                                 A plugin's folder is read by plugin.restart and plugin.reload: write its plugin.json
 *                                                 (~/src/code-foundry/plugins/examples/hello/plugin.json for hello) or remove it.
 *   POST /__mock/fs/link?path=…&real=…            (ReadFile says a link leads from the path to real)
 *   POST /__mock/fs/log?path=…&bytes=N            (a generated log, default ~/src/code-foundry/logs/big.log of 3 MiB: ReadFile's tail)
 *   GET  /media/<grant>/<name>                    (StreamFile's URL: the media file, Range requests answered; mock/media.ts)
 *   GET  /__mock/fs/text?path=…                   ({ text }: a file's contents, null when absent)
 *   thread.new with a prompt containing FAIL fails (after the worktree delay, if any).
 *   GET  /__mock/settings                          ({ raw, values } of the settings "file")
 *   POST /__mock/settings/external?appearance.font_size=18   (a hand edit; "" deletes a key)
 *   POST /__mock/settings/external?loadError=…               (the file stops parsing)
 *   GET  /__mock/update
 *   POST /__mock/update/latest?version=v0.2.0[&stepMs=250]   (what the next check finds; stepMs paces
 *                                                 its download, a long one holds it in Downloading)
 *   POST /__mock/update/fail?reason=…[&always=1]  (the next download fails; always=1: every one until a call without a reason)
 *   POST /__mock/update/checkfail?reason=…        (the next checks fail with reason; no reason clears it)
 *   POST /__mock/update/installfail[?reason=…]    (the next install fails: Failed with the installer's error)
 *        latest?channel=tip&version=… sets the tip channel's latest ("" follows stable)
 *        app.restart (Restart now) and daemon.restart come back as the installed version;
 *        GET /__mock/update counts app.restart runs (restarts)
 *   POST /__mock/gh/inbox-zero                (empties the review queue, leaving the reviews that wait on their authors)
 *   POST /__mock/gh/many-prs?count=150        (every list of the Pull Requests page that many long)
 *   POST /__mock/gh/project-merged-capped[?shown=3&total=64]   (the dashboard's project-wide
 *        merged list shows its first `shown` of `total`: "Showing 3 of 64")
 *   GET  /__mock/gh/calls                         (GhService/GetWorktreeDetail call counts;
 *        "ListReviewerCandidates query" counts the searches)
 *   POST /__mock/gitops/fail?command=git.push   (that kind of git operation's next run finishes FAILED;
 *        also git.fetch, git.pull, pr.create, pr.open, worktree.open.editor, worktree.reveal, view.open.url)
 *   POST /__mock/gh/pr-fail?command=pr.refresh             (that command's next run fails;
 *        also pr.ask, pr.explain, pr.fix.findings, pr.task (the fork refusal), pr.merge
 *        as a moved head, and pr.review as unconfirmed)
 *   POST /__mock/gh/pr-delay?ms=800          (pr.ask, pr.explain, pr.fix.findings, pr.task, pr.merge, pr.revert, pr.review take 800ms)
 *   POST /__mock/gh/pr-detail-delay?ms=1500  (GetPullRequestDetail takes 1500ms, as with nothing cached; 0: at once)
 *   POST /__mock/gh/pr-comment?repo=o/r&number=145&body=…   (a new comment on a PR detail;
 *        pull_request_detail_updated). PR detail fixtures: mock/prDetail.ts (#145 open,
 *        #138 merged, #131 closed, #140 read-only, #142 mergeable, #146 from a fork, #147 open
 *        with failing checks on no dashboard, #139 awaiting the viewer's review); its commands
 *        are pr.merge, pr.revert, pr.review.request, pr.review, pr.comment and pr.refresh
 *        ("SubmitPullRequestReview" and "AddPullRequestComment" count in /__mock/gh/calls)
 *   POST /__mock/gh/pr-checks?repo=o/r&number=145&state=success|failure|pending[&passed=&failed=&pending=]   (a poll saw
 *        the head's checks change: pull_request_changed with a checks change, which fires the wake subscriptions it meets;
 *        counts default to 3 passed, plus 1 failed for failure, or 4 pending for pending)
 *   POST /__mock/gh/pr-stale?repo=o/r&number=145&ms=800&body=…[&head=<sha>]   (the next read of the detail is a stale
 *        copy, refreshing; the fetch lands ms later, adding body to the description; with head
 *        a poll saw a push: the lists have it at once, the copy keeps its commit; ms=-1: never)
 *   POST /__mock/gh/dashboard-cold            (GetDashboard as a daemon before its first poll, until
 *        /__mock/gh/dashboard-warm, which answers with the lists and publishes polled)
 *   The pull request Code tab's diff and files: mock/prDiff.ts (one
 *        three-file diff for every pull request, #140's refused as too large; counts
 *        "GetPullRequestDiff", "GetPullRequestDiff refresh", "GetPullRequestFile <path>")
 *   POST /__mock/gh/pr-diff-long?number=145   (that pull request's diff ends with a 1,200-line added
 *        file, long enough to scroll; reset puts the short diff back)
 *   ActionService, the action event source and action.*: mock/actions.ts (repo-cf's six seeded
 *        actions, a-dev000000000 … a-debug0000000; every other project has none). A terminal run
 *        is a kind=action terminal that plays its script and stays EXITED; reset restores the seeds.
 *   POST /__mock/action/setup?thread=s-1&code=1[&action=Install deps]   (a worktree-create
 *                                                 background run for that thread: some output, then
 *                                                 code after ~600 ms; default action: the project's
 *                                                 first on-worktree-create one)
 *   POST /__mock/skills?many=1240   (that many more skills in the marketplace)
 *   POST /__mock/skills?fail=skill.install&error=…   (that skill.* command fails with the message until
 *        cleared with an empty error); registries=none|default (Claude Code without the marketplace);
 *        listError=… (the marketplace list failed); pluginsError=…; epoch=1 (a read, like the hourly
 *        refresh). GET /__mock/skills: { epoch, calls, failures, installed } (mock/skills.ts)
 *   MemoryService, the memory event source and memory.* (mock/memory.ts): four seeded entries (by s-1,
 *        by s-3, from the user's terminal, by the removed s-gone); reset restores them.
 *   POST /__mock/memory?set=empty|seed|long      (the entries, as a hand edit; published; long adds a
 *                                                 700-character entry threads do not get)
 *   POST /__mock/memory?drop=<file>&quiet=1      (a file removed by hand, no event: a stale page)
 *   GET  /__mock/memory                          ({ entries, calls })
 *   The theme event source and theme.get/save/duplicate/delete (mock/userThemes.ts):
 *        three user themes (Ocean Dusk and Mocha, warmer dark, Latte, softer light) and a file that
 *        does not load; reset restores them.
 *   POST /__mock/themes/card?thread=s-1&theme=ocean-dusk[&apply=true]   (theme save from that thread:
 *        its theme card and, applied, the toast)
 *   POST /__mock/themes/recolour?thread=s-1&theme=ocean-dusk&accent=%23e0a060   (that thread's
 *        refinement of the theme: the replaced version kept, a card whose Undo restores it)
 *   NotificationService, the notification event source and notification.* (mock/notifications.ts): empty
 *        after a reset (the bell quiet); posts arrive (toasts), a changed post of a shown key updates it.
 *   POST /__mock/notifications/post?title=…[&body=…&level=info|warning|error&ts=1&thread=s-4&source=hello|command|…
 *        &key=…&action=Label|command|send|start|open[|arg][|resolves 0|1]…]   (a post, up to three actions)
 *   POST /__mock/notifications/withdraw?key=…[&source=…]   (the source takes it back)
 *   POST /__mock/notifications/seed[?quiet=1]    (the sketch's five, one time-sensitive, two naming s-4, one snoozed;
 *                                                 quiet: no arrivals, nothing toasts)
 *   POST /__mock/notifications/act-fail?message=…   (the next notification.act fails with it)
 *   GET  /__mock/notifications                   ({ notifications, calls })
 *   EmberService (mock/ember.ts): Ember's status and task board; enabled is the ember.enabled setting
 *        (off by default; turning it on adds s-resident-ember and the worker threads s-ember-notes,
 *        s-ember-wails, s-ember-flaky). Seeded tasks: t-1a2b3c4d doing (s-ember-notes, progress),
 *        t-2b3c4d5e done and t-5e6f7a8b todo (its subtasks), t-9c0d1e2f blocked (s-ember-wails
 *        reported blocked), t-3a4b5c6d done today (s-ember-flaky), t-7e8f9a0b cancelled. Reset restores them.
 *   DictationService and dictation.* (mock/dictation.ts): enabled is dictation.enabled; the model, hardware,
 *        sessions and the microphone are scripted. A session plays levels and two phrases 1 s apart.
 *   POST /__mock/dictation?state=off|no-model|downloading|ready|unloaded|listening|error[&m1=true][&denied=true][&access=none|missing|granted|silent|paused]
 *   POST /__mock/dictation/script?phrases=One.|Two.[&gap=1000][&flush=Tail.][&loadMs=800][&silence=1]
 *   POST /__mock/dictation/end?reason=silence|stopped|disabled|error   (the open session ends)
 *   POST /__mock/dictation/vocabulary?term=Wails|whales,wales|learned&term=…   (the word list, mock/dictationVocabulary.ts)
 *   GET  /__mock/dictation                        ({ state, enabled, downloaded, session, micDenied, calls })
 *   SearchService and search.* (mock/agentSearch.ts): the history and a scripted agent run over the world's
 *        threads (steps, hits, answer, status, stepMs apart).
 *   POST /__mock/search?stepMs=350&fail=1&hits=2&long=1  (the next runs' pace, a FAILED end, a hit cap, a long markdown answer with more hits)
 *   POST /__mock/search/seed                      (a history for Recent searches)
 *   GET  /__mock/search                           ({ entries, calls })
 *   GET  /__mock/ember                            (the board: status and tasks, as JSON)
 *   POST /__mock/ember?enabled=true|false         (sets ember.enabled, as the settings page would)
 *   POST /__mock/ember?enabled=true&versions=2    (two completed release notes reviews, including PNGs)
 *   POST /__mock/ember?enabled=true&empty=true   (first visit, no tasks or chat yet)
 *   POST /__mock/ember?enabled=true&live=true     (the same, Ember added on a turn with a message queued: mock/emberChat.ts scriptEmberLive)
 *   POST /__mock/ember/deliver?task=t-…[&text=…]  (its worker's wake and Ember's reply naming the task: its card arrives there)
 */
import { declaredCommand } from "./gen";
import { internalRefusal } from "./invoke";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Code, ConnectError, cors as connectCors, type ConnectRouter } from "@connectrpc/connect";
import { compressionGzip, connectNodeAdapter } from "@connectrpc/connect-node";
import { create, fromJson, type JsonValue, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { CommandFailedSchema, CommandService, ConfirmationRequiredSchema } from "../src/gen/codefoundry/v1/command_pb";
import { SettingsService, SettingsValidationErrorsSchema } from "../src/gen/codefoundry/v1/settings_pb";
import { EventService, EventSource } from "../src/gen/codefoundry/v1/events_pb";
import { FilesystemService } from "../src/gen/codefoundry/v1/filesystem_pb";
import { PageService } from "../src/gen/codefoundry/v1/page_pb";
import { CheckRollupState, GhService } from "../src/gen/codefoundry/v1/gh_pb";
import { HealthService } from "../src/gen/codefoundry/v1/health_pb";
import { randomBytes } from "node:crypto";
import { FileOp, ProjectService } from "../src/gen/codefoundry/v1/project_pb";
import { RemovedThreadSchema, ThreadState, ThreadStatus } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { TerminalService, TerminalState, type AttachEventSchema } from "../src/gen/codefoundry/v1/terminal_pb";
import { ThreadService } from "../src/gen/codefoundry/v1/thread_pb";
import { ActionRunMode, ActionRunState, ActionService } from "../src/gen/codefoundry/v1/action_pb";
import { GitOpsService } from "../src/gen/codefoundry/v1/gitops_pb";
import { WorkspaceService } from "../src/gen/codefoundry/v1/workspace_pb";
import { UiIntentSchema, UiService } from "../src/gen/codefoundry/v1/ui_pb";
import { PluginService, SurfaceRefSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import { SkillService } from "../src/gen/codefoundry/v1/skill_pb";
import { MemoryService } from "../src/gen/codefoundry/v1/memory_pb";
import { NotificationService } from "../src/gen/codefoundry/v1/notification_pb";
import { UpdateService, UpdateState } from "../src/gen/codefoundry/v1/update_pb";
import { DataService } from "../src/gen/codefoundry/v1/data_pb";
import { EmberService } from "../src/gen/codefoundry/v1/ember_pb";
import { DictationService } from "../src/gen/codefoundry/v1/dictation_pb";
import { SearchService } from "../src/gen/codefoundry/v1/search_pb";
import { LayoutService } from "../src/gen/codefoundry/v1/layout_pb";
import { OP_KIND_OF } from "./gitops";
import { setThreadFacts } from "./areas/lifecycleBackend";
import { fireScripted } from "./areas/conversation/subscriptions";
import { groups as settingsGroups, SettingsValidation } from "./settings";
import { type UpdateEventInit } from "./update";
import { MockFiles } from "./files";
import { PAGE_FILES, PageLinks } from "./pageLinks";
import { httpError, notFound, onlyGet, serveContent, startPagesListener } from "./pagesListener";
import { layoutRpcError, opFromProto, SEEDS, tabMsg, type State as LayoutState } from "./layout";
import { mockThemeJson, publishMockTheme, resetMockTheme } from "./theme";
import { resetDaemonEnv, setDaemonEnv } from "./daemonEnv";
import { holdWait, holdWaits, mockWaits, resetWaits, waitsHeld } from "./bridge";
import { serveTunnel, streamRefusal, tunnelUpgrade } from "./tunnel";
import { checkedRpc } from "./requestBody";
import { allowedHost, allowedOrigin, CORS_ALLOW_HEADERS, CORS_EXPOSE_HEADERS } from "./origin";
import { withHeartbeats } from "./heartbeat";
import { SlowSubscriberError } from "./hub";
import { watchEvents } from "./eventStream";
import type { SourcedEvent } from "./eventHub";
import { watchArtifactResources } from "./artifactResources";
import { areaService } from "./areas";
import { completionCalls, folderExists, listDirectories, listSkills, resetCompletion, searchFiles, setFileAt, setGone, setMockFiles, setWrittenUnder, treeChildren } from "./filesystem";
import { TreeWindows, type TreeWindow } from "./treeWindow";
import { listedAt, listedChildren, resetText, searchText, setMockText, setTextDelay } from "./textSearch";
import { cloneRepo, lookupGitHub, resetClones, searchGitHub } from "./clone";
import { renameProjectIn } from "./projectRename";
import { ignoredPath, type MockIgnored, resetIgnored, setIncludeCap, setIncludeIgnoredIn, setMockIgnored } from "./includeIgnored";
import { createProject, listPublishOwners } from "./create";
import { eventSnapshots } from "./eventSnapshots";
import { retiredUsage } from "./usage";
import { ageMcp, keepMcpServers } from "./mcp";
import { listPrompts } from "./prompts";
import { listItems, searchThreads } from "./search";
import { mockFetches, mockProxyFetch, resetFetches } from "./proxyFetch";
import { MOCK_ATTACHMENT, MOCK_ATTACHMENT_PNG, MockThreadLogs, THREAD_STATES, type ThreadState as ScriptedThreadState } from "./thread";
import { CommandError, ConfirmNeeded, snoozeUntil, World, type EventInit, type MockWorktree } from "./world";
import { WORKER_CARD_STATES, type WorkerCardState } from "./workerCard";
import { PEER_LINES_STATES, type PeerLinesState } from "./peerLines";
import { builtinSlashCommandsFixture } from "./slashCommands";

type AttachEventInit = MessageInitShape<typeof AttachEventSchema>;

const port = Number(process.env.MOCK_PORT ?? 7788);
const token = process.env.MOCK_TOKEN ?? "dev-mock-token";
const world = new World();
/** Files on disk and worktree file diffs, over the worktree details' changed files. */
const mockFiles = new MockFiles((path) => {
  const d = world.gh.details.get(path);
  if (!d) {
    // A git worktree with no fixture detail (one registered or made since): nothing changed in it.
    for (const p of world.projects.values()) {
      const w = p.git === false ? undefined : p.worktrees.find((x) => x.path === path);
      if (w) return { projectId: p.id, baseRef: w.isMain ? "" : p.defaultBranch, files: [] };
    }
    return undefined;
  }
  return { projectId: d.projectId ?? "", baseRef: d.baseRef, files: (d.files ?? []).map((f) => ({ path: f.path ?? "", status: f.status ?? "", oldPath: f.oldPath, binary: f.binary, uncommitted: f.uncommitted, added: f.added, deleted: f.deleted })) };
});
world.files = mockFiles;
const pageLinks = new PageLinks(mockFiles, `http://127.0.0.1:${String(port)}`);
world.pageLinks = pageLinks;
// A preview's scope is the deepest registered checkout holding the file; folders are the mock tree's too.
mockFiles.notGit = (projectId, path) => {
  const p = world.projects.get(projectId);
  return p?.git === false && (p.path === path || p.worktrees.some((w) => w.path === path)) ? p.name : undefined;
};
mockFiles.checkouts = () => [...world.projects.values()].flatMap((r) => [r.path, ...r.worktrees.map((w) => w.path)]);
mockFiles.folderAt = (abs) => folderExists(abs);
// A file written on the mock's disk changes its worktree as git status and diff see it: the
// detail's row for it, and the status counts by what the row was before (the store's refresh).
// What a write changes is published when its tree window closes (mock/treeWindow.ts).
mockFiles.onWorktreeChange = (path, rel, before, after) => {
  const project = [...world.projects.values()].find((r) => r.git !== false && r.worktrees.some((w) => w.path === path));
  const w = project?.worktrees.find((x) => x.path === path);
  if (!project || !w) return;
  const computedAt = timestampFromDate(new Date());
  const d = world.gh.details.get(path) ?? { projectId: project.id, path, baseRef: "", mergeBase: "", head: w.head, files: [], filesTruncated: false, error: "" };
  const files = (d.files ?? []).filter((f) => f.path !== rel).map((f) => ({ path: f.path ?? "", oldPath: f.oldPath ?? "", status: f.status ?? "", added: f.added ?? 0, deleted: f.deleted ?? 0, binary: f.binary ?? false, uncommitted: f.uncommitted ?? false }));
  if (after) files.push({ oldPath: "", added: 0, deleted: 0, binary: false, uncommitted: false, ...after });
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  world.gh.details.set(path, { projectId: d.projectId, path, baseRef: d.baseRef, mergeBase: d.mergeBase, head: d.head, filesTruncated: d.filesTruncated, error: d.error, files, computedAt });
  const kind = (f: typeof before) => (!f?.uncommitted ? "" : f.status === "?" ? "untracked" : "modified");
  const moved = (k: string) => Number(kind(after) === k) - Number(kind(before) === k);
  const modified = Math.max(0, w.status.modified + moved("modified"));
  const untracked = Math.max(0, w.status.untracked + moved("untracked"));
  const tw = treeWindows.at(path);
  if (modified !== w.status.modified || untracked !== w.status.untracked) {
    w.status = { ...w.status, modified, untracked, dirty: modified + untracked + w.status.staged + (w.status.conflicted ?? 0) > 0 };
    tw.status = true;
  }
  tw.detail = true;
};
mockFiles.onFileTouched = (worktree, rel, existed) => {
  treeWindows.touch(worktree, rel, existed);
};
// What the app writes has its worktree's status read at once; the paths wait for the window.
mockFiles.onFileWritten = (worktree) => {
  const project = [...world.projects.values()].find((r) => r.worktrees.some((x) => x.path === worktree));
  const w = project?.worktrees.find((x) => x.path === worktree);
  if (project && w) {
    const tw = treeWindows.at(worktree);
    publishStatus(project.id, w, tw);
    tw.status = tw.detail = false;
  }
  world.checkoutReads.publish(worktree);
};
/** A worktree's status as read again, when it is another one, then its detail while watched. */
function publishStatus(projectId: string, w: MockWorktree, tw: TreeWindow): void {
  if (tw.status) world.projectEvents.publish({ event: { case: "worktreeUpdated", value: world.worktreeMsg(projectId, w) } });
  if (tw.detail) world.gh.detailChanged(projectId, w.path, world.gh.details.get(w.path)?.computedAt ?? timestampFromDate(new Date()));
}
/** The worktrees with a live thread (daemon liveWorktrees): in a project, not archived, saved or snoozed. */
function liveWorktree(path: string): boolean {
  const now = Date.now();
  return [...world.threads.values()].some((t) => t.projectId !== "" && t.worktreePath === path && t.archivedAt === null && t.savedAt === null && !(t.snoozedUntil !== null && t.snoozedUntil.getTime() > now));
}
/** A tree window closes: the paths that changed (live worktrees only), then the status, then the detail while watched. */
const treeWindows = new TreeWindows((path, tw) => {
  const project = [...world.projects.values()].find((r) => r.git !== false && r.worktrees.some((x) => x.path === path));
  const w = project?.worktrees.find((x) => x.path === path);
  if (!project || !w) return;
  world.checkoutReads.publish(path);
  if (tw.files.size > 0 && liveWorktree(path)) {
    const files: { path: string; op: FileOp }[] = [];
    for (const [rel, existed] of tw.files) {
      if (ignoredPath(project.id, rel)) continue; // git check-ignore
      const exists = mockFiles.kindAt(`${path}/${rel}`) === "file";
      if (exists) files.push({ path: rel, op: existed ? FileOp.MODIFIED : FileOp.CREATED });
      else if (existed) files.push({ path: rel, op: FileOp.REMOVED });
    }
    files.sort((a, b) => byteOrder(a.path, b.path));
    if (files.length > 0) {
      world.projectEvents.publish({ event: { case: "worktreeFilesChanged", value: { projectId: project.id, path, files: files.slice(0, 500), truncated: files.length > 500 } } });
    }
  }
  publishStatus(project.id, w, tw);
});
/** strings.Compare: by UTF-8 bytes. */
const byteOrder = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
setGone((abs) => mockFiles.removed(abs));
world.onWorktreeRemoved = (path) => {
  treeWindows.drop(path);
  mockFiles.removeTree(path);
  world.gh.forgetDetail(path);
};
setFileAt((abs) => mockFiles.kindAt(abs) === "file");
setWrittenUnder((checkout) => mockFiles.writtenUnder(checkout));
mockFiles.listedAt = (abs) => listedAt(world.projects, abs, world.settings.list("files.include_ignored"));
mockFiles.listedChildren = (abs) => listedChildren(world.projects, abs, world.settings.list("files.include_ignored"));
mockFiles.treeChildren = (abs) => treeChildren(abs);
world.readFile = (baseDir, path) => mockFiles.readFile(baseDir, path, 1n);
world.pages.publish = (v) => world.events.publish({ source: EventSource.PAGE, event: { event: { case: "page", value: v } } });
world.pages.world = {
  bytesAt: (path) => mockFiles.bytesAt(path),
  resolve: (path) => mockFiles.realOf(path),
  kindAt: (path) => mockFiles.kindAt(path),
  shownBy: (abs) => world.logs.shownBy(abs),
  threadExists: (id) => world.threads.has(id),
};

/** The Connect error of a mock failure; `command` is the command an Invoke ran (commandError). */
function rpcError(err: unknown, command = ""): ConnectError {
  if (err instanceof ConnectError) return err;
  if (err instanceof ConfirmNeeded) {
    return new ConnectError(err.message, Code.FailedPrecondition, undefined, [
      { desc: ConfirmationRequiredSchema, value: { command: err.command, title: err.title, message: err.message, confirmLabel: err.confirmLabel, args: err.args, tone: err.tone, bind: err.bind, declined: err.declined } },
    ]);
  }
  if (err instanceof SettingsValidation) {
    return new ConnectError(err.message, Code.InvalidArgument, undefined, [{ desc: SettingsValidationErrorsSchema, value: { errors: err.issues } }]);
  }
  if (err instanceof CommandError) {
    const code = { unavailable: Code.FailedPrecondition, invalid: Code.InvalidArgument, notfound: Code.NotFound }[err.kind];
    // command.Failed: the command's own failure carries a CommandFailed detail naming it.
    const failed = err.failed && command && err.kind !== "notfound";
    if (err.detail?.removed) return new ConnectError(err.message, code, undefined, [{ desc: RemovedThreadSchema, value: err.detail.removed }]);
    return new ConnectError(err.message, code, undefined, failed ? [{ desc: CommandFailedSchema, value: { command, code: err.detail?.why ?? (err.kind === "invalid" ? "invalid" : "failed") } }] : undefined);
  }
  return ConnectError.from(err);
}

/** While set, StageAttachment calls wait here (POST /__mock/attachments/hold?on=true); on=false lets them go. */
let stageHold: (() => void)[] | null = null;

function releaseStageHold(): void {
  const held = stageHold ?? [];
  stageHold = null;
  for (const go of held) go();
}

/** While set, ReadAttachment calls wait here (POST /__mock/attachments/read-hold?on=true); on=false lets them go. */
let readHold: (() => void)[] | null = null;

function releaseReadHold(): void {
  const held = readHold ?? [];
  readHold = null;
  for (const go of held) go();
}

function guard<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    throw rpcError(err);
  }
}

/** How many events the daemon lets an Attach fall behind (internal/store/terminal SubscriberBuffer). */
const ATTACH_BUFFER = 256;

/**
 * TerminalService.Attach: a snapshot, then live events; one that falls ATTACH_BUFFER events behind
 * is dropped, as the daemon does, and attaches again for a fresh snapshot. An exited terminal's stream gets
 * its exit after the snapshot and stays open, as a running one's does after it exits (a
 * later resize still arrives); it ends when the terminal is removed.
 */
async function* attach(id: string, signal: AbortSignal): AsyncGenerator<AttachEventInit> {
  const t = guard(() => world.term(id));
  // Subscribe before taking the snapshot so no output falls between them.
  const live = t.attach.subscribe(signal, [], ATTACH_BUFFER);
  const first = live.next();
  // Exited before the subscription: a later exit comes through it.
  const exited = t.state === TerminalState.RUNNING ? null : t.exitCode;
  try {
    yield world.snapshot(t);
    if (exited !== null) yield { event: { case: "exited", value: { exitCode: exited } } };
    for (let r = await first; !r.done; r = await live.next()) {
      if (r.value === "end") return;
      yield r.value;
    }
  } catch (err) {
    if (err instanceof SlowSubscriberError) throw new ConnectError("attach subscriber too slow; re-attach for a fresh snapshot", Code.ResourceExhausted);
    throw err;
  } finally {
    void live.return(undefined);
  }
}

function routes(base: ConnectRouter): void {
  // Every long-lived stream the daemon gives a StreamHeartbeat (mock/heartbeat.ts).
  const router = withHeartbeats(base, () => world.events.own({ event: { case: "heartbeat", value: {} } }));
  // HealthService is mock/areas/shell.ts's.
  router.service(HealthService, areaService(HealthService, world, {}));

  // The rest of TerminalService is mock/areas/shell.ts's.
  router.service(TerminalService, areaService(TerminalService, world, {
    attach: (req, ctx) => tracked("TerminalService/Attach", attach(req.id, ctx.signal)),
  }));

  router.service(ProjectService, areaService(ProjectService, world, {
    // List, Get, Unregister, CreateWorktree, RemoveWorktree, DeleteBranch, Refresh, Delete
    // and Publish: mock/areas/projects.ts.
    // The Add Project dialog's Local folder tab and an existing clone destination.
    register: (req) => guard(() => ({ project: world.projectMsg(world.registerFolder(req.path)) })),
    inspectFolder: (req) => guard(() => world.inspectFolder(req.path)),
    listRefs: (req) => guard(() => world.listRefs(req.projectId)),
    cleanupWorktrees: (req) => guard(() => world.cleanupWorktreesMsg(req.project, req.path, req.dryRun)),
    initGit: (req) => guard(() => ({ project: world.projectMsg(world.initGit(req.id)) })),
    rename: (req) =>
      guard(() => {
        const project = world.projects.get(renameProjectIn(world, req.id, req.name).id);
        if (!project) throw new ConnectError("renamed project vanished", Code.Internal);
        return { project: world.projectMsg(project) };
      }),
    setIncludeIgnored: (req) =>
      guard(() => {
        setIncludeIgnoredIn(world, req.id, req.patterns);
        const project = world.projects.get(req.id);
        if (!project) throw new ConnectError("project vanished", Code.Internal);
        return { project: world.projectMsg(project) };
      }),
    // The Add Project dialog's GitHub tab (mock/clone.ts).
    searchGitHub: (req) => searchGitHub(req.query),
    lookupGitHub: (req) => lookupGitHub(req.owner, req.name),
    clone: (req, ctx) => cloneRepo(world, req.owner, req.name, ctx.signal),
    // The New tab (mock/create.ts); the GUI goes through the project.create command, this
    // serves the RPC itself.
    create: (req) => {
      const r = createProject(world, req.name);
      const project = world.projects.get(r.id);
      if (!project) throw new ConnectError("created project vanished", Code.Internal);
      return { project: world.projectMsg(project) };
    },
    listPublishOwners: () => listPublishOwners(),
    // Like the daemon: the snapshot first, then what changes.
    watch: (_req, ctx) =>
      tracked("ProjectService/Watch", world.projectEvents.subscribe(ctx.signal, [{ event: { case: "snapshot", value: { projects: world.projectsInOrder().map((r) => world.projectMsg(r)) } } }])),
  }));

  router.service(FilesystemService, areaService(FilesystemService, world, {
    listDirectories: (req) => {
      const registered = new Set([...world.projects.values()].flatMap((r) => [r.path, ...r.worktrees.map((w) => w.path)]));
      return listDirectories(req.prefix, registered);
    },
    listSkills: (req) => ({ skills: listSkills(world.projects, req.sources, req.includeUser, req.includeApp ? world.plugins.appSkills() : []) }),
    searchFiles: (req) => searchFiles(world.projects, req, world.settings.list("files.include_ignored")),
    searchText: (req, ctx) =>
      tracked(
        "FilesystemService/SearchText",
        searchText(world.projects, req, world.settings.list("files.include_ignored"), (abs) => mockFiles.textOf(abs), ctx.signal),
      ),
  }));

  // A page fetches while it is trusted; the rest is the files area's (mock/areas/files.ts).
  router.service(PageService, {
    ...areaService(PageService, world, {
      proxyFetch: (req, ctx) => (world.pages.checkFetch(req), mockProxyFetch(req, ctx.signal)),
    }),
    watchArtifactResources: (req, ctx) => tracked("PageService/WatchArtifactResources", watchArtifactResources(world, req, ctx.signal)),
  });
  // GhService is mock/areas/github.ts's.
  router.service(GhService, areaService(GhService, world, {}));

  router.service(CommandService, areaService(CommandService, world, {
    list: (req) => ({ commands: world.listCommands(req.context, req.includeUnavailable) }),
    // Registry.WhyAbsent: a name the list has (a registered command) is not absent.
    missing: (req) => ({ reason: internalRefusal(req.name, declaredCommand(req.name)) ?? (world.listCommands(undefined, true).some((c) => c.name === req.name) ? "" : world.plugins.whyAbsent(req.name)) }),
    // Git operations resolve when the fake op finishes (mock/gitops.ts), like the daemon.
    invoke: async (req, ctx) => {
      // An untrusted page runs nothing, as the daemon's Invoke: before any command.
      world.pages.checkInvoke(req.context?.pagePath ?? "");
      // Held until the caller aborts it (mock/bridge.ts holdWait).
      if (req.name === "thread.wait" && waitsHeld()) return holdWait(req.args, ctx.signal);
      try {
        const out = await world.invoke(req.name, req.context, req.args, req.confirmed || (req.yes && "yes"), true, ctx.signal);
        return typeof out === "string" ? { message: out, resultJson: "" } : out;
      } catch (err) {
        throw rpcError(err, req.name);
      }
    },
  }));

  router.service(SettingsService, areaService(SettingsService, world, {
    getSchema: () => ({ groups: settingsGroups, fields: world.settings.fields(), pages: world.settings.pages() }),
    get: () => ({ settings: world.settings.snapshot() }),
    update: (req) => {
      try {
        return { settings: world.settings.update(req.values) };
      } catch (err) {
        if (err instanceof SettingsValidation) throw rpcError(err);
        throw new ConnectError((err as Error).message, Code.FailedPrecondition);
      }
    },
    listBackdrops: () => ({ backdrops: world.backdrops.list() }),
    importBackdrop: (req) => guard(() => ({ backdrop: world.backdrops.import(req.path) })),
    removeBackdrop: (req) => guard(() => {
      world.backdrops.remove(req.name);
      return {};
    }),
    readBackdrop: (req) => guard(() => world.backdrops.read(req.name)),
  }));

  router.service(UiService, areaService(UiService, world, {
    watchIntents: (_req, ctx) => tracked("UiService/WatchIntents", world.intents.subscribe(ctx.signal)),
    publishTheme: (req) => {
      try {
        publishMockTheme({ id: req.id, scheme: req.scheme, vars: req.vars });
      } catch (err) {
        throw new ConnectError(err instanceof Error ? err.message : String(err), Code.InvalidArgument);
      }
      return {};
    },
    getTheme: () => mockThemeJson(),
    publishThemeReport: (req) => {
      try {
        world.themes.publishReports(req.reports);
      } catch (err) {
        throw new ConnectError(err instanceof Error ? err.message : String(err), Code.InvalidArgument);
      }
      return {};
    },
  }));

  router.service(ThreadService, areaService(ThreadService, world, {
    list: () => ({ threads: [...world.threads.values()].map((s) => world.threadMsg(s)), retiredUsage: retiredUsage(world.retired) }),
    get: (req) => guard(() => ({ thread: world.threadMsg(world.thread(req.id)) })),
    create: () => {
      throw new ConnectError("use the thread.new command in the mock", Code.Unimplemented);
    },
    fork: () => {
      throw new ConnectError("fork is not mocked", Code.Unimplemented);
    },
    rename: () => {
      throw new ConnectError("use the thread.rename command in the mock", Code.Unimplemented);
    },
    remove: () => {
      throw new ConnectError("use the thread.remove command in the mock", Code.Unimplemented);
    },
    // ThreadService.Move: the thread.move command's World.moveThread, from the request's fields.
    move: async (req) => {
      try {
        const args: Record<string, string> = {};
        if (req.projectId) args.project = req.projectId;
        if (req.workspaceId) args.workspace = req.workspaceId;
        if (req.worktreePath) args.worktree = req.worktreePath;
        if (req.newWorktree) {
          args["new-worktree"] = "true";
          if (req.newWorktree.baseRef) args.base = req.newWorktree.baseRef;
          if (req.newWorktree.branch) args.branch = req.newWorktree.branch;
        } else if (req.checkoutMode) args["new-worktree"] = "false";
        const s = world.thread(req.id);
        await world.moveThread(s, args);
        return { thread: world.threadMsg(s) };
      } catch (err) {
        throw rpcError(err);
      }
    },
    stageAttachment: async (req) => {
      if (req.path && req.data.length > 0) throw new ConnectError("set either data or path, not both", Code.InvalidArgument);
      // Held (POST /__mock/attachments/hold): the upload waits until it is let go.
      const held = stageHold;
      if (held) await new Promise<void>((r) => held.push(r));
      return guard(() => ({ path: req.path ? world.stageAttachmentPath(req.path, req.mimeType, req.pages) : world.stageAttachment(req.name, req.mimeType, req.data, req.pages) }));
    },
    // The scripted thread's image (mock/thread.ts); a staged file reads back as its bytes,
    // with the type sniffed when it was staged.
    readAttachment: async (req) => {
      // Held (POST /__mock/attachments/read-hold): the read waits until it is let go.
      const held = readHold;
      if (held) await new Promise<void>((r) => held.push(r));
      const bytes = world.attachmentBytes.get(req.path);
      if (bytes) return { data: bytes, mimeType: world.attachments.get(req.path)?.mimeType ?? "image/png" };
      if (req.path === MOCK_ATTACHMENT || world.attachments.has(req.path)) return { data: new Uint8Array(MOCK_ATTACHMENT_PNG), mimeType: "image/png" };
      throw new ConnectError(`thread not found: attachment ${JSON.stringify(req.path)}`, Code.NotFound);
    },
    checkPlacement: (req) => world.checkPlacement(req.projectIds, req.branch, req.checkoutMode),
    // The conversation's own RPCs (Send, Respond, Wait, ...) are mock/areas/threadConversation.ts's.
    // A page with a query (thread read, the Find dialog's preview; mock/search.ts).
    listItems: (req) => guard(() => listItems(world, req)),
    // ThreadService.Search: thread names and messages (mock/search.ts).
    search: (req) => guard(() => searchThreads(world, req)),
    // ThreadService.ListPrompts: the user's sent prompts (mock/prompts.ts).
    listPrompts: (req) => guard(() => listPrompts(world, req)),
    watchThread: (req, ctx) => tracked("ThreadService/WatchThread", guard(() => world.logs.watch(req.threadId, ctx.signal))),
    slashCommands: (req) => guard(() => ({ commands: world.logs.slashCommandsOf(req.threadId) })),
    // Claude Code's own, for a composer whose thread has no list yet (mock/slashCommands.ts).
    builtinSlashCommands: () => guard(() => ({ commands: builtinSlashCommandsFixture(), claudeCodeVersion: "2.1.339" })),
  }));

  // Actions (mock/actions.ts). The GUI may also go through the action.* commands.
  router.service(ActionService, areaService(ActionService, world, {
    list: (req) => world.actions.list(req.projectId),
    create: (req) => guard(() => ({ action: world.actions.create(req) })),
    update: (req) => guard(() => ({ action: world.actions.update(req) })),
    delete: (req) => guard(() => (world.actions.delete(req.id), {})),
    run: (req) => guard(() => ({ run: world.actions.run(req) })),
    getRun: (req) => guard(() => ({ run: world.actions.getRun(req.runId) })),
    lastRun: (req) => world.actions.lastRun(req.projectId, req.threadId),
    waitRun: async (req, ctx) => {
      try {
        return { run: await world.actions.waitRun(req.runId, ctx.signal) };
      } catch (err) {
        throw rpcError(err);
      }
    },
  }));

  // WorkspaceService and GitOpsService (but the app icons) are mock/areas/projects.ts.
  router.service(WorkspaceService, areaService(WorkspaceService, world, {}));

  router.service(GitOpsService, areaService(GitOpsService, world, {
    // No real app artwork in the mock: every icon is absent, so views show their fallbacks.
    listAppIcons: () => ({ icons: [] }),
  }));

  router.service(UpdateService, areaService(UpdateService, world, {
    get: () => ({ status: world.update.msg() }),
    check: () => guard(() => (world.update.check(), { status: world.update.msg() })),
    download: () => guard(() => (world.update.download(), { status: world.update.msg() })),
    install: () => guard(() => (world.update.install(), { status: world.update.msg() })),
    relaunch: () => ({ delivered: world.update.relaunch() }),
    watch: (_req, ctx) => tracked("UpdateService/Watch", updateEvents(world.events.subscribe(ctx.signal, [{ source: EventSource.UPDATE, event: { event: { case: "update", value: world.update.event() } } }]))),
  }));

  // Plugins: PluginService is the area's (mock/areas/plugins.ts); WatchSurface stays here, where streams are counted.
  router.service(PluginService, areaService(PluginService, world, {
    watchSurface: (req, ctx) => tracked("PluginService/WatchSurface", world.plugins.watch(req.ref ?? create(SurfaceRefSchema), ctx.signal)),
  }));

  // The Skills marketplace (mock/skills.ts): reads only; the actions are skill.* commands.
  router.service(SkillService, areaService(SkillService, world, {
    search: (req) => world.skills.search(req),
    installed: () => world.skills.list(),
    registries: () => world.skills.registries(),
  }));

  // The app memory (mock/memory.ts): reads only; writes are the memory.* commands.
  router.service(MemoryService, areaService(MemoryService, world, {
    get: () => ({ memory: world.memory.snapshot() }),
  }));

  // The bell's notifications (mock/notifications.ts): reads only; the rest are notification.* commands.
  router.service(NotificationService, areaService(NotificationService, world, {
    list: () => ({ snapshot: world.notifications.snapshot() }),
  }));

  // DataService is mock/areas/data.ts's.
  router.service(DataService, areaService(DataService, world, {}));

  // Ember (mock/ember.ts): reads only; the board changes through the /__mock/ember controls.
  router.service(EmberService, areaService(EmberService, world, {
    watchBoard: (_req, ctx) => tracked("EmberService/WatchBoard", world.ember.watch(ctx.signal)),
  }));

  // Dictation (mock/dictation.ts): the snapshot, scripted sessions, and the model's download.
  router.service(DictationService, areaService(DictationService, world, {
    watch: (_req, ctx) => tracked("DictationService/Watch", world.dictation.watch(ctx.signal)),
    download: () => guard(() => ({ snapshot: world.dictation.startDownload() })),
    cancelDownload: () => ({ snapshot: world.dictation.cancelDownload() }),
    removeModel: () => ({ snapshot: world.dictation.removeModel() }),
    start: async (req, ctx) => {
      try {
        return { sessionId: await world.dictation.start(req.clientId, ctx.signal) };
      } catch (err) {
        throw rpcError(err);
      }
    },
    stop: (req) => (world.dictation.stop(req.sessionId, req.flush), {}),
    session: (req, ctx) => tracked("DictationService/Session", guardStream(() => world.dictation.sessionEvents(req.sessionId, ctx.signal))),
    // The host's microphone stream: the mock has no host, so frames are read and dropped.
    audio: async (frames) => {
      const it = frames[Symbol.asyncIterator]();
      while (!(await it.next()).done) {
        // dropped
      }
      return {};
    },
    micDenied: (req) => (world.dictation.setMicDenied(req.denied), {}),
    // The host's reports (POST /__mock/dictation?access=&mic= stand in for a host).
    accessibility: (req) => (world.dictation.reportAccessibility(req.accessibility ?? {}), {}),
    inputs: (req) => (world.dictation.reportInputs(req.inputs ?? {}), {}),
    watchVocabulary: (_req, ctx) => tracked("DictationService/WatchVocabulary", world.vocabulary.watch(ctx.signal)),
    addTerm: (req) => (world.vocabulary.add(req.term ?? { spelling: "", misheard: [], learned: false }), {}),
    editTerm: (req) => (world.vocabulary.edit(req.spelling, req.term ?? { spelling: "", misheard: [], learned: false }, req.keepMisheard), {}),
    removeTerm: (req) => (world.vocabulary.remove(req.spelling), {}),
    learnCorrections: (req) => ({ learned: world.vocabulary.learn(req.corrections) }),
    composerTarget: (req) => (world.dictation.setComposerTarget(req.available, req.field), {}),
  }));

  // Agent search and the history (mock/agentSearch.ts).
  router.service(SearchService, areaService(SearchService, world, {
    startAgent: (req) => guard(() => ({ entry: world.searches.startAgent(req.question) })),
    watch: (req, ctx) => tracked("SearchService/Watch", guardStream(() => world.searches.watch(req.id, ctx.signal))),
    watchRecent: (_req, ctx) => tracked("SearchService/WatchRecent", world.searches.watchRecent(ctx.signal)),
    stop: (req) => guard(() => ({ entry: world.searches.stop(req.id) })),
    listRecent: () => ({ entries: world.searches.list() }),
    get: (req) => guard(() => ({ entry: world.searches.getMsg(req.id) })),
    openHit: (req) => guard(() => ({ entry: world.searches.openHit(req.id, req.n) })),
    markSeen: (req) => guard(() => ({ entry: world.searches.markSeen(req.id) })),
    recordFind: (req) => guard(() => ({ entry: world.searches.recordFind(req.query, req.hits) })),
    forget: (req) => (world.searches.forget(req.id), {}),
    clear: () => ({ removed: world.searches.clear() }),
    promote: (req) => guard(() => ({ threadId: world.searches.promote(req.id) })),
    report: (req) => guard(() => world.searches.report(req.searchId, req.threadId, req.item, req.quote, req.why)),
  }));

  // The window shell's layout (mock/layout.ts, a port of internal/layout).
  router.service(LayoutService, areaService(LayoutService, world, {
    get: () => ({ layout: world.layout.get() }),
    apply: (req) => {
      try {
        const { rev, result: r } = world.layout.apply(opFromProto(req.op), req.clientId);
        // internal/api applyResponse.
        return {
          rev: BigInt(rev),
          spaceId: r.space ?? "",
          paneId: r.pane ?? "",
          tabId: r.tab ?? "",
          existing: r.existing ?? false,
          closed: (r.closed ?? []).map(tabMsg),
          rule: r.rule ?? "",
          kept: (r.kept ?? []).map(tabMsg),
          ended: (r.ended ?? []).map(tabMsg),
          backTabIds: r.back ?? [],
          placedTabIds: r.placed ?? [],
          freshTabIds: r.fresh ?? [],
          freshQuickThreadId: r.fresh_quick ?? "",
          swappedPaneIds: r.swapped ?? [],
          draftId: r.draft ?? "",
        };
      } catch (err) {
        throw layoutRpcError(err);
      }
    },
    setViewport: (req) => {
      try {
        world.layout.setViewport(req.clientId, req.width, req.height);
        return {};
      } catch (err) {
        throw layoutRpcError(err);
      }
    },
    importLegacy: async (req) => {
      if (world.layout.importDelayMs > 0) await new Promise((r) => setTimeout(r, world.layout.importDelayMs));
      try {
        const { layout, imported, result: r } = world.layout.importLegacy(req.panelJson, req.bottomJson, req.clientId);
        return {
          layout,
          imported,
          threads: r.threads.map((t) => ({ threadId: t.thread, tabIds: t.tabs, quickTerminalId: t.quick })),
          removedTabIds: r.removed.map((t) => t.id),
          foldedTabIds: r.folded.map((t) => t.id),
          dropped: r.dropped,
        };
      } catch (err) {
        throw layoutRpcError(err);
      }
    },
  }));

  router.service(EventService, areaService(EventService, world, {
    // Snapshots first in the order events.proto promises (project, workspace, terminal,
    // thread, gh, gitops, theme, settings, update, action, plugin, skill, memory, search,
    // layout, notification, page), then everything published, filtered by `sources`
    // (mock/eventStream.ts). setClientState is mock/areas/shell.ts's.
    watch: (req, ctx) => {
      const initial = (): SourcedEvent[] => [
        ...eventSnapshots.project(world),
        ...eventSnapshots.workspace(world),
        ...[...world.terms.values()].map((t) => ({ source: EventSource.TERMINAL, event: { event: { case: "terminal" as const, value: { event: { case: "updated" as const, value: world.terminalMsg(t) } } } } })),
        ...eventSnapshots.threads(world),
        ...eventSnapshots.thread(world),
        ...eventSnapshots.gh(world),
        ...eventSnapshots.gitops(world),
        { source: EventSource.THEME, event: { event: { case: "theme", value: world.themes.event() } } },
        ...eventSnapshots.settings(world),
        ...eventSnapshots.update(world),
        ...eventSnapshots.action(world),
        ...eventSnapshots.plugin(world),
        { source: EventSource.SKILL, event: { event: { case: "skill", value: world.skills.event() } } },
        { source: EventSource.MEMORY, event: { event: { case: "memory", value: world.memory.event() } } },
        { source: EventSource.SEARCH, event: { event: { case: "search", value: world.searches.activity() } } },
        // A daemon from before the shell has no layout source (POST /__mock/layout/service?off=1).
        ...(world.layout.serviceOff ? [] : [{ source: EventSource.LAYOUT, event: { event: { case: "layout" as const, value: world.layout.snapshotEvent() } } }]),
        { source: EventSource.NOTIFICATION, event: { event: { case: "notification", value: world.notifications.event() } } },
        { source: EventSource.PAGE, event: { event: { case: "page", value: { all: true } } } },
      ];
      return tracked("EventService/Watch", watchEvents(world, req, initial, ctx.signal));
    },
  }));
}

/** Action controls: POST /__mock/action/setup. */
function actionControl(res: ServerResponse, action: string, q: URLSearchParams): void {
  try {
    if (action !== "setup") {
      json(res, 404, { error: "unknown action control" });
      return;
    }
    const run = world.actions.setupRun(q.get("thread") ?? "", Number(q.get("code") ?? "1"), q.get("action") ?? "");
    json(res, 200, { id: run.id, terminalId: run.terminalId, state: ActionRunState[run.state ?? 0], mode: ActionRunMode[run.mode ?? 0], exitCode: run.exitCode, output: run.output, ports: run.ports ?? [] });
  } catch (err) {
    json(res, err instanceof CommandError && err.kind === "notfound" ? 404 : 400, { error: err instanceof Error ? err.message : String(err) });
  }
}

/** Ember control: POST /__mock/ember?enabled=true|false[&live=true]. */
function emberControl(res: ServerResponse, q: URLSearchParams): void {
  const v = q.get("enabled");
  if (v !== "true" && v !== "false") {
    json(res, 400, { error: "enabled must be true or false" });
    return;
  }
  const mode = q.get("followups");
  if (q.get("empty") === "true" || mode) world.ember.reset(true);
  if (q.get("live") === "true") world.emberLive = true;
  world.settings.update({ "ember.enabled": v });
  if (v === "true" && mode) {
    world.logs.seedEmber("s-resident-ember", false, (s) => { world.ember.agenda.seed(s, mode); });
    for (const f of world.ember.agenda.followUps) world.ember.recordRequest({ id: f.requestId, title: f.title });
  }
  if (v === "true" && q.get("versions") === "2") world.emberVersions.seed();
  json(res, 200, world.ember.json());
}

async function* updateEvents(src: AsyncGenerator<{ source: EventSource; event: EventInit }>): AsyncGenerator<UpdateEventInit> {
  for await (const { source, event } of src) {
    if (source === EventSource.UPDATE && event.event?.case === "update") yield event.event.value;
  }
}

/** Update controls: POST /__mock/update/{latest|fail}. */
function updateControl(res: ServerResponse, action: string, q: URLSearchParams): void {
  const u = world.update;
  switch (action) {
    case "latest":
      if (q.get("channel") === "tip") u.latestTip = q.get("version") ?? "";
      else u.latest = q.get("version") ?? "v0.2.0";
      if (q.has("stepMs")) u.stepMs = Math.max(1, Number(q.get("stepMs")) || 250);
      break;
    case "fail":
      if (q.get("always") === "1") u.failAlways = q.get("reason") ?? "";
      else u.failNext = q.get("reason") ?? "installer: exit status 1: error: checksum mismatch";
      break;
    case "installfail":
      // The installer's error for the next install (app.restart, UpdateService.Install).
      u.failInstall = q.get("reason") ?? "installer: exit status 1: error: rename: permission denied";
      break;
    case "checkfail":
      // Source.Latest's error for the next checks; no reason clears it.
      u.checkError = q.get("reason") ?? "";
      break;
    default:
      json(res, 404, { error: "unknown update action" });
      return;
  }
  json(res, 200, updateSummary());
}

function updateSummary(): Record<string, unknown> {
  const s = world.update.status;
  return { state: UpdateState[s.state], current: s.currentVersion, target: s.targetVersion, progress: s.progress, relaunches: world.update.relaunches, restarts: world.update.restarts };
}

/** Long-lived streams currently open, by RPC, for GET /__mock/streams (stream count tests). */
const openStreams = new Map<string, number>();

function bump(name: string, by: number): void {
  const n = (openStreams.get(name) ?? 0) + by;
  if (n > 0) openStreams.set(name, n);
  else openStreams.delete(name);
}

/** A stream whose first step may throw a command error: mapped to its Connect code, like guard. */
async function* guardStream<T>(open: () => AsyncGenerator<T>): AsyncGenerator<T> {
  try {
    yield* open();
  } catch (err) {
    throw rpcError(err);
  }
}

async function* tracked<T>(name: string, src: AsyncIterable<T>, onOpen?: () => () => void): AsyncGenerator<T> {
  bump(name, 1);
  const onClose = onOpen?.();
  try {
    yield* src;
  } finally {
    onClose?.();
    bump(name, -1);
  }
}

// A path no route serves: Go's ServeMux 404, as the daemon's mux answers it behind the token.
const rpc = connectNodeAdapter({
  routes,
  // connect-go's handler: gzip only (no brotli), whatever the message's size.
  acceptCompression: [compressionGzip],
  compressMinBytes: 0,
  fallback: (_req, res) => {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" });
    res.end("404 page not found\n");
  },
});

const allowHeaders = [...connectCors.allowedHeaders, "Authorization"].join(", ");
const exposeHeaders = connectCors.exposedHeaders.join(", ");

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
  res.end(JSON.stringify(body, null, 2));
}

/** JSON-safe thread summary (proto timestamps carry bigints). */
function threadSummary(id: string): Record<string, unknown> {
  const s = world.thread(id);
  return {
    id: s.id,
    name: s.name,
    state: ThreadState[s.state],
    status: ThreadStatus[s.status],
    statusReason: s.statusReason,
    statusChangedAt: s.statusChangedAt.toISOString(),
    projectId: s.projectId,
    worktreePath: s.worktreePath,
    workspaceId: s.workspaceId,
    projectIds: world.projectIdsOf(s),
    branch: s.branch,
    createdWorktree: s.createdWorktree,
    pendingWorktreePath: s.pendingWorktreePath,
    pinned: s.pinned,
    archivedAt: s.archivedAt?.toISOString() ?? null,
    snoozedUntil: s.snoozedUntil?.toISOString() ?? null,
    savedAt: s.savedAt?.toISOString() ?? null,
    linkedPullRequests: s.linkedPullRequests.map((l) => ({ slug: l.slug, number: l.number, url: l.url })),
  };
}

const statusNames: Record<string, ThreadStatus> = { busy: ThreadStatus.BUSY, idle: ThreadStatus.IDLE, attention: ThreadStatus.NEEDS_ATTENTION };

/**
 * Thread controls: POST /__mock/thread/{attention|status|stop|hold|focus|archive|forget|snooze|snooze-event-fire|wake|transcript|naming|setup|facts|move-fail|move-delay}?id=…[&status=…][&reason=…&code=…].
 * transcript: [&missing=false] (Claude Code deleted the thread's transcript: stopped, held and flagged).
 * naming: [&on=false] (the name held in regeneration, World.setNaming).
 */
function threadControl(res: ServerResponse, action: string, q: URLSearchParams): void {
  const id = q.get("id") ?? "";
  try {
    switch (action) {
      case "attention":
        world.setThreadStatus(id, ThreadStatus.NEEDS_ATTENTION, q.get("reason") ?? undefined);
        break;
      case "status": {
        const status = statusNames[q.get("status") ?? ""];
        if (status === undefined) throw new CommandError("invalid", "status must be busy, idle or attention");
        world.setThreadStatus(id, status, q.get("reason") ?? undefined, q.get("busyTool") ?? undefined);
        break;
      }
      case "stop": {
        const at = q.get("status");
        const status = at === null ? undefined : statusNames[at];
        if (at !== null && status === undefined) throw new CommandError("invalid", "status must be busy, idle or attention");
        world.stopThread(id, q.get("reason") ?? "crashed", Number(q.get("code") ?? 1), status);
        break;
      }
      case "hold":
        for (const each of q.getAll("id")) world.holdThread(each, true);
        break;
      case "focus":
        json(res, 200, { delivered: world.focusThread(id, true) });
        return;
      case "archive":
        world.archiveThread(id, q.get("archived") !== "false");
        break;
      case "move-fail":
        // thread.move fails after its wait with this message (a refused set_cwd); none: it lands.
        world.moveFail = q.get("message");
        json(res, 200, { moveFail: world.moveFail });
        return;
      case "move-delay":
        world.moveDelayMs = Number(q.get("ms") ?? 600);
        json(res, 200, { moveDelayMs: world.moveDelayMs });
        return;
      case "forget":
        world.forgetThread(id);
        // Gone: no summary to answer with.
        json(res, 200, { forgotten: id });
        return;
      case "wake":
        world.wakeThread(id);
        break;
      case "snooze-event-fire":
        world.endEventSnooze(id, q.get("by") ?? undefined);
        break;
      case "snooze":
        if (q.get("live") === "1") world.markSnoozed(id, snoozeUntil(q.get("until") ?? ""), q.get("save") === "true");
        else if (q.get("save") === "true") world.saveThread(id);
        else world.snoozeThread(id, snoozeUntil(q.get("until") ?? ""));
        break;
      case "transcript":
        world.setTranscriptMissing(id, q.get("missing") !== "false");
        break;
      case "naming":
        world.setNaming(id, q.get("on") !== "false");
        break;
      case "setup":
        world.scriptSetup(id, q.get("state") ?? "running", q.get("queued") === "1");
        break;
      case "facts":
        setThreadFacts(world, id, q);
        break;
      default:
        json(res, 404, { error: "unknown thread action" });
        return;
    }
    json(res, 200, threadSummary(id));
  } catch (err) {
    json(res, err instanceof CommandError && err.kind === "notfound" ? 404 : 400, { error: err instanceof Error ? err.message : String(err) });
  }
}

function control(req: IncomingMessage, res: ServerResponse, path: string, q: URLSearchParams): void {
  const thread = /^\/__mock\/thread\/(attention|status|stop|hold|focus|archive|forget|snooze|snooze-event-fire|wake|transcript|naming|setup|move-fail|move-delay)$/.exec(path);
  if (req.method === "POST" && thread?.[1]) {
    threadControl(res, thread[1], q);
    return;
  }
  if (req.method === "POST" && path === "/__mock/ember") {
    emberControl(res, q);
    return;
  }
  if (req.method === "POST" && path === "/__mock/ember/deliver") {
    const ok = world.deliverEmberTask(q.get("task") ?? "", q.get("text") ?? "");
    json(res, ok ? 200 : 404, ok ? { ok } : { error: "no such task" });
    return;
  }
  const actionCtl = /^\/__mock\/action\/([a-z]+)$/.exec(path);
  if (req.method === "POST" && actionCtl?.[1]) {
    actionControl(res, actionCtl[1], q);
    return;
  }
  // The daemon's first start after Panes became the default, on an existing or a new home (World.simulateInstall).
  if (req.method === "POST" && path === "/__mock/install") {
    try {
      json(res, 200, world.simulateInstall(q.get("state") ?? ""));
    } catch (err) {
      json(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    return;
  }
  const notifyCtl = /^\/__mock\/notifications(?:\/([a-z-]+))?$/.exec(path);
  if (notifyCtl) {
    if (req.method === "GET" && !notifyCtl[1]) json(res, 200, world.notifications.json());
    else if (req.method === "POST" && notifyCtl[1]) {
      try {
        json(res, 200, world.notifications.control(notifyCtl[1], q));
      } catch (err) {
        json(res, err instanceof CommandError && err.kind === "notfound" ? 404 : 400, { error: err instanceof Error ? err.message : String(err) });
      }
    } else json(res, 405, { error: "method" });
    return;
  }
  const searchCtl = /^\/__mock\/search(|\/seed)$/.exec(path);
  if (searchCtl) {
    if (req.method === "GET" && searchCtl[1] === "") json(res, 200, world.searches.json());
    else if (req.method === "POST") json(res, 200, searchCtl[1] === "/seed" ? world.searches.seed() : world.searches.control(q));
    else json(res, 405, { error: "method" });
    return;
  }
  const dictation = /^\/__mock\/dictation(|\/script|\/end|\/vocabulary)$/.exec(path);
  if (dictation) {
    const which = dictation[1];
    if (req.method === "GET" && which === "") json(res, 200, world.dictation.json());
    else if (req.method === "POST") json(res, 200, which === "/script" ? world.dictation.scriptControl(q) : which === "/vocabulary" ? world.vocabulary.control(q) : which === "/end" ? world.dictation.endControl(q) : world.dictation.control(q));
    else json(res, 405, { error: "method" });
    return;
  }
  const update = /^\/__mock\/update\/([a-z]+)$/.exec(path);
  if (req.method === "POST" && update?.[1]) {
    updateControl(res, update[1], q);
    return;
  }
  switch (`${req.method ?? ""} ${path}`) {
    case "POST /__mock/terminal/exit":
      try {
        const id = q.get("id") ?? "";
        world.kill(id, Number(q.get("code") ?? 0), q.get("keep") === "1");
        json(res, 200, { ok: true });
      } catch (err) {
        json(res, 404, { error: err instanceof Error ? err.message : String(err) });
      }
      break;
    case "GET /__mock/layout":
      json(res, 200, { rev: world.layout.rev, state: world.layout.state(), viewport: world.layout.viewport, applied: world.layout.applied, seeds: Object.keys(SEEDS), legacyImported: world.layout.legacyImported, imports: world.layout.imports });
      break;
    case "POST /__mock/layout/newer":
      world.layout.setNewer(q.get("on") === "0" ? [] : ['space sp-main: tab t-newer of kind "notebook"']);
      json(res, 200, { newer: world.layout.newer });
      break;
    case "POST /__mock/layout/service":
      world.layout.serviceOff = q.get("off") === "1";
      json(res, 200, { serviceOff: world.layout.serviceOff });
      break;
    case "POST /__mock/layout/import":
      // The first-load import: ?imported=0|1 sets the mark; ?fail=N makes the next N calls fail (with ?error=…).
      if (q.has("imported")) world.layout.legacyImported = q.get("imported") === "1";
      if (q.has("fail")) {
        world.layout.failImports = Number(q.get("fail") ?? 0);
        world.layout.importError = q.get("error") ?? "";
      }
      if (q.has("delay")) world.layout.importDelayMs = Number(q.get("delay") ?? 0);
      json(res, 200, { legacyImported: world.layout.legacyImported, imports: world.layout.imports });
      break;
    case "POST /__mock/layout": {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        try {
          const text = Buffer.concat(chunks).toString("utf8").trim();
          world.layout.seed(text ? (JSON.parse(text) as LayoutState) : (q.get("seed") ?? "empty"));
          json(res, 200, { rev: world.layout.rev, state: world.layout.state() });
        } catch (err) {
          json(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
      });
      break;
    }
    case "POST /__mock/emit": {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { intent?: JsonValue };
          json(res, 200, { delivered: world.emit(fromJson(UiIntentSchema, body.intent ?? {})) });
        } catch (err) {
          json(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
      });
      break;
    }
    case "POST /__mock/terminal/print":
    case "POST /__mock/terminal/flood": {
      const flood = path.endsWith("/flood");
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        try {
          const text = Buffer.concat(chunks).toString("utf8");
          if (flood) world.flood(q.get("id") ?? "", text);
          else world.print(q.get("id") ?? "", text);
          json(res, 200, { ok: true });
        } catch (err) {
          json(res, 404, { error: err instanceof Error ? err.message : String(err) });
        }
      });
      break;
    }
    case "POST /__mock/terminal/facts":
      try {
        const facts: { liveCwd?: string; foreground?: string; lastCommand?: string } = {};
        for (const k of ["liveCwd", "foreground", "lastCommand"] as const) {
          const v = q.get(k);
          if (v !== null) facts[k] = v;
        }
        world.setTerminalFacts(q.get("id") ?? "", facts);
        json(res, 200, { ok: true });
      } catch (err) {
        json(res, 404, { error: err instanceof Error ? err.message : String(err) });
      }
      break;
    case "POST /__mock/terminal/new":
      if (q.has("delay")) world.terminalNewDelayMs = Number(q.get("delay"));
      if (q.has("fail")) world.terminalNewFail = q.get("fail") ?? "";
      json(res, 200, { delayMs: world.terminalNewDelayMs, fail: world.terminalNewFail });
      break;
    case "POST /__mock/daemon/restart":
      world.restartDaemon();
      json(res, 200, { ok: true });
      break;
    case "POST /__mock/worktree/dirty": {
      // path=…&modified=2 (0: clean).
      const ok = world.setDirty(q.get("path") ?? "", Number(q.get("modified") ?? "0"));
      json(res, ok ? 200 : 404, { ok });
      break;
    }
    case "POST /__mock/worktree/commit": {
      // path=…: `git add -A && git commit` there, made outside the app (the daemon sees it through fs events).
      const path = q.get("path") ?? "";
      const project = [...world.projects.values()].find((r) => r.git !== false && r.worktrees.some((x) => x.path === path));
      const w = project?.worktrees.find((x) => x.path === path);
      if (!project || !w) {
        json(res, 404, { error: `no git worktree at ${path}` });
        break;
      }
      const st = w.status;
      if (!mockFiles.commit(path) && !st.dirty) {
        json(res, 409, { error: "nothing to commit, working tree clean" });
        break;
      }
      const head = randomBytes(20).toString("hex");
      w.head = head;
      w.baseMerged = false;
      w.status = { ...st, staged: 0, modified: 0, untracked: 0, conflicted: 0, dirty: false, ahead: st.upstream ? st.ahead + 1 : st.ahead, ...(st.baseRef ? { baseAhead: (st.baseAhead ?? 0) + 1 } : {}) };
      const d = world.gh.details.get(path);
      if (d) world.gh.details.set(path, { ...d, head, computedAt: timestampFromDate(new Date()) });
      const tw = treeWindows.at(path);
      tw.status = true;
      tw.detail = true;
      json(res, 200, { head });
      break;
    }
    case "POST /__mock/leftovers":
      try {
        json(res, 200, { paths: world.addLeftovers(q.get("project") ?? "repo-cf", q.get("clean") === "1") });
      } catch (err) {
        json(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      break;
    case "POST /__mock/workspace":
      try {
        const w = world.addWorkspace(q.get("name") ?? "", (q.get("projects") ?? "").split(",").filter(Boolean), {
          root: q.get("root") ?? "",
          primary: q.get("primary") ?? "",
          instructions: q.get("instructions") ?? "",
          skills: (q.get("skills") ?? "").split(",").filter(Boolean),
          fixture: true,
        });
        json(res, 200, w);
      } catch (err) {
        json(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      break;
    case "POST /__mock/workspace/root-missing":
      // workspace=mono[&missing=false]: its root folder is gone (Workspace.root_missing) until workspace.set-root.
      try {
        const w = world.workspaceRef(q.get("workspace") ?? "");
        w.rootMissing = q.get("missing") !== "false";
        world.publishWorkspace(w);
        json(res, 200, world.workspaceMsg(w));
      } catch (err) {
        json(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      break;
    case "POST /__mock/workspace-thread":
      // workspace=login[&project=repo-gp][&name=driver][&status=busy]: a connected thread owned by the workspace.
      try {
        const s = world.addWorkspaceThread(q.get("workspace") ?? "", q.get("project") ?? "", q.get("name") ?? "driver", statusNames[q.get("status") ?? "idle"] ?? ThreadStatus.IDLE);
        json(res, 200, threadSummary(s.id));
      } catch (err) {
        json(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      break;
    case "POST /__mock/set-thread":
      try {
        const s = world.addSetThread({
          projects: (q.get("projects") ?? "").split(",").filter(Boolean),
          project: q.get("project") ?? "",
          workspace: q.get("workspace") ?? "",
          branch: q.get("branch") ?? "",
          name: q.get("name") ?? "set thread",
        });
        json(res, 200, threadSummary(s.id));
      } catch (err) {
        json(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      break;
    case "POST /__mock/thread-info":
      // scenario=single|archived|ws9|busy|child|nogit|unnamed|home|servers|child-server|lists: the thread info card's fixtures (World.addThreadInfo).
      try {
        json(res, 200, { id: world.addThreadInfo(q.get("scenario") ?? "single") });
      } catch (err) {
        json(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      break;
    case "POST /__mock/multi-thread":
      try {
        const s = world.addMultiThread((q.get("projects") ?? "").split(",").filter(Boolean), q.get("project") ?? "", q.get("branch") ?? "feat/multi", q.get("name") ?? "multi", q.get("workspace") ?? "", "", q.get("createdBy") ?? "");
        json(res, 200, threadSummary(s.id));
      } catch (err) {
        json(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      break;
    case "POST /__mock/link-pr":
      // thread=s-1&slug=owner/name&number=12: a pr-link record; the thread is republished if the URL is new.
      // up=1 copies it up the creator chain (child copies with via, as the daemon).
      // review=<sha> instead links it as the thread's review of that head, handed now (pr.task
      // review-request's link): a recorded head rewound to an older commit puts the PR page's
      // review row in "Changed since".
      try {
        const id = q.get("thread") ?? "";
        const review = q.get("review");
        if (review !== null) {
          const r = world.linkPullRequestByHand(id, `${q.get("slug") ?? ""}#${q.get("number") ?? ""}`, { headSha: review });
          json(res, 200, { added: r.linked, ...threadSummary(id) });
          break;
        }
        const added = world.linkPullRequest(id, q.get("slug") ?? "", Number(q.get("number") ?? ""), Number(q.get("ago") ?? "0"), q.get("up") === "1");
        json(res, 200, { added, ...threadSummary(id) });
      } catch (err) {
        json(res, err instanceof CommandError && err.kind === "notfound" ? 404 : 400, { error: err instanceof Error ? err.message : String(err) });
      }
      break;
    case "POST /__mock/thread": {
      // state=permission|question|streaming|idle[&id=s-r1]: the sketch's scripted thread.
      const state = (q.get("state") ?? "permission") as ScriptedThreadState;
      if (!THREAD_STATES.includes(state)) {
        json(res, 400, { error: `state must be one of ${THREAD_STATES.join(", ")}` });
        break;
      }
      const s = world.addScriptedThread(state, q.get("id") ?? "s-r1");
      json(res, 200, { id: s.id });
      break;
    }
    case "POST /__mock/thread/wake-fire":
      // sub=sub-pr: it fires: its wake goes to the subscriber, a one-shot's row goes (areas/conversation/subscriptions.ts).
      json(res, fireScripted(world, q.get("sub") ?? "") ? 200 : 404, { ok: true });
      break;
    case "POST /__mock/thread/wakes":
      world.logs.addSampleWakes(q.get("id") ?? "s-r1");
      json(res, 200, { ok: true });
      break;
    case "POST /__mock/thread/wake-status":
      // id=s-r1&sub=sub-pr&status=…: a target's status changes (mock/wakes.ts).
      world.logs.setWakeStatus(q.get("id") ?? "s-r1", q.get("sub") ?? "", q.get("status") ?? "");
      json(res, 200, { ok: true });
      break;
    case "POST /__mock/thread/mcp-age":
      // id=s-r1&ago=<seconds>: the thread's last MCP check that long ago (mock/mcp.ts ageMcp).
      try {
        ageMcp(world.logs, q.get("id") ?? "s-r1", Number(q.get("ago") ?? "720"));
        json(res, 200, { ok: true });
      } catch (err) {
        json(res, 404, { error: err instanceof Error ? err.message : String(err) });
      }
      break;
    case "POST /__mock/thread/mcp-servers":
      // id=s-r1&keep=a,b: the thread's MCP servers become those of the fixture's six (mock/mcp.ts keepMcpServers).
      try {
        keepMcpServers(world.logs, q.get("id") ?? "s-r1", (q.get("keep") ?? "").split(",").filter((n) => n !== ""));
        json(res, 200, { ok: true });
      } catch (err) {
        json(res, 404, { error: err instanceof Error ? err.message : String(err) });
      }
      break;
    case "POST /__mock/thread/cache":
      try {
        world.ageThreadCache(q.get("id") ?? "s-r1", q.has("ago") || !q.has("tokens") ? Number(q.get("ago") ?? "3660") : undefined, q.has("tokens") ? Number(q.get("tokens")) : undefined, q.get("model") ?? undefined);
        json(res, 200, { ok: true });
      } catch (err) {
        json(res, 404, { error: err instanceof Error ? err.message : String(err) });
      }
      break;
    case "POST /__mock/thread/retry":
      // id=s-r1&in=20&attempt=3&max=10&status=429&error=rate_limit, or clear=1.
      try {
        world.setThreadRetry(
          q.get("id") ?? "s-r1",
          q.has("clear")
            ? null
            : { inSeconds: Number(q.get("in") ?? "20"), attempt: Number(q.get("attempt") ?? "3"), maxRetries: Number(q.get("max") ?? "10"), errorStatus: Number(q.get("status") ?? "429"), error: q.get("error") ?? "rate_limit" },
        );
        json(res, 200, { ok: true });
      } catch (err) {
        json(res, 404, { error: err instanceof Error ? err.message : String(err) });
      }
      break;
    case "POST /__mock/thread/steer": {
      // docs/notes/steer-segments.md: hold queued steers, then read or drop them.
      const what = q.get("do") ?? "read";
      if (what === "hold") {
        world.logs.holdSteers = q.get("on") !== "0";
        json(res, 200, { ok: true });
        break;
      }
      if (what === "late") {
        // docs/notes/cancel-queued-messages.md: the next Cancel of a queued steer finds it read.
        world.logs.cancelLate = q.get("on") !== "0";
        json(res, 200, { ok: true });
        break;
      }
      const id = q.get("id") ?? "s-r1";
      const done = what === "drop" ? world.logs.dropQueued(id) : what === "read" ? world.logs.readQueued(id, q.get("item") ?? "", q.get("reply") !== "0") : null;
      if (done === null) json(res, 400, { error: "do must be hold, read or drop" });
      else json(res, done ? 200 : 404, { ok: done });
      break;
    }
    case "POST /__mock/thread/stream":
      world.logs.stream(q.get("id") ?? "s-r1", q.get("text") ?? "");
      json(res, 200, { ok: true });
      break;
    case "POST /__mock/thread/tool":
      // A tool call that starts running now: name (Bash) and its input as JSON, or a Bash command.
      world.logs.runTool(q.get("id") ?? "s-r1", q.get("name") ?? "Bash", q.has("input") ? (JSON.parse(q.get("input") ?? "{}") as object) : { command: q.get("command") ?? "make check" }, q.get("done") === "1");
      json(res, 200, { ok: true });
      break;
    case "POST /__mock/thread/delta":
      world.logs.delta(q.get("id") ?? "s-r1", q.get("text") ?? "");
      json(res, 200, { ok: true });
      break;
    case "POST /__mock/thread/ask":
      // Claude asks in the thread's turn: a question or a permission prompt (MockThreadLogs.askNow).
      try {
        world.logs.askNow(q.get("id") ?? "s-r1", q.get("kind") === "permission" ? "permission" : "question");
        json(res, 200, { ok: true });
      } catch (e) {
        json(res, 409, { error: String(e) });
      }
      break;
    case "POST /__mock/thread/reply":
      // The "replies" state's open question is answered, or (unanswered=…) none came: mock/replies.ts.
      json(res, world.logs.answerReply(q.get("id") ?? "s-r1", q.get("unanswered") ?? "") ? 200 : 404, { ok: true });
      break;
    case "POST /__mock/thread/finish":
      world.logs.finish(q.get("id") ?? "s-r1", {
        rest: q.get("rest") ?? MockThreadLogs.answerRest,
        total: q.has("total") ? Number(q.get("total")) : undefined,
        turnCost: q.has("turnCost") ? Number(q.get("turnCost")) : undefined,
        model: q.get("model") ?? undefined,
      });
      json(res, 200, { ok: true });
      break;
    case "POST /__mock/thread/fail-turn":
      world.logs.failTurn = q.get("subtype") || "error_during_execution";
      json(res, 200, { ok: true });
      break;
    case "POST /__mock/thread/api-error":
      world.logs.apiError = q.get("text") || "Invalid API key · Fix external API key";
      json(res, 200, { ok: true });
      break;
    case "GET /__mock/thread/calls":
      json(res, 200, world.logs.calls);
      break;
    case "POST /__mock/status-kinds":
      json(res, 200, world.addStatusKinds());
      break;
    case "POST /__mock/workers": {
      const state = (q.get("state") ?? "live") as WorkerCardState;
      if (!WORKER_CARD_STATES.includes(state)) {
        json(res, 400, { error: `state: one of ${WORKER_CARD_STATES.join(", ")}` });
        break;
      }
      json(res, 200, world.addWorkerCard(state));
      break;
    }
    case "POST /__mock/peers": {
      const state = (q.get("state") ?? "waiting") as PeerLinesState;
      if (!PEER_LINES_STATES.includes(state)) {
        json(res, 400, { error: `state: one of ${PEER_LINES_STATES.join(", ")}` });
        break;
      }
      json(res, 200, world.addPeerLines(state));
      break;
    }
    case "POST /__mock/peers/step":
      world.stepPeerLines();
      json(res, 200, {});
      break;
    case "POST /__mock/workers/step":
      world.stepWorkerCard();
      json(res, 200, {});
      break;
    case "POST /__mock/snooze-holds":
      json(res, 200, world.addSnoozeHolds());
      break;
    case "POST /__mock/auto-tidy":
      json(res, 200, world.autoTidy(Number(q.get("days") ?? 0)));
      break;
    case "POST /__mock/shell-sidebar":
      json(res, 200, world.addShellSidebar());
      break;
    case "POST /__mock/needs-you":
      json(res, 200, world.addNeedsYou());
      break;
    case "POST /__mock/live-count":
      json(res, 200, world.addLiveCount());
      break;
    case "POST /__mock/lineage":
      json(res, 200, world.addLineage());
      break;
    case "POST /__mock/welcome":
      json(res, 200, world.addWelcome());
      break;
    case "POST /__mock/empty":
      world.empty();
      json(res, 200, { ok: true });
      break;
    case "POST /__mock/threads":
      // project=repo-cf&count=3&status=busy|idle|attention[&prefix=Job]: connected threads in the project's main worktree.
      try {
        const list = world.addThreads(q.get("project") ?? "repo-cf", Number(q.get("count") ?? "1"), statusNames[q.get("status") ?? "busy"] ?? ThreadStatus.BUSY, q.get("prefix") ?? "Thread");
        json(res, 200, list.map((s) => s.id));
      } catch (err) {
        json(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      break;
    case "POST /__mock/thread-setup":
      world.nextSetup = q.get("state") ?? world.nextSetup;
      json(res, 200, { nextSetup: world.nextSetup });
      break;
    case "POST /__mock/thread-new":
      if (q.has("delay")) world.worktreeDelayMs = Number(q.get("delay"));
      if (q.has("setup")) world.setupDelayMs = Number(q.get("setup"));
      if (q.has("start")) world.startDelayMs = Number(q.get("start"));
      json(res, 200, { delayMs: world.worktreeDelayMs, setupMs: world.setupDelayMs, startMs: world.startDelayMs });
      break;
    case "GET /__mock/attachments":
      json(res, 200, [...world.attachments].map(([path, a]) => ({ path, ...a })));
      break;
    case "POST /__mock/attachments/hold":
      if (q.get("on") === "false") releaseStageHold();
      else stageHold ??= [];
      json(res, 200, { held: stageHold !== null });
      break;
    case "POST /__mock/attachments/read-hold":
      if (q.get("on") === "false") releaseReadHold();
      else readHold ??= [];
      json(res, 200, { held: readHold !== null });
      break;
    case "GET /__mock/update":
      json(res, 200, updateSummary());
      break;
    case "POST /__mock/gh/inbox-zero":
      world.gh.inboxZero();
      json(res, 200, { ok: true });
      break;
    case "POST /__mock/gh/many-prs":
      world.gh.manyPrs(Number(q.get("count") ?? "150"));
      json(res, 200, { ok: true });
      break;
    case "POST /__mock/gh/project-merged-capped":
      world.gh.capProjectMerged(Number(q.get("shown") ?? "3"), Number(q.get("total") ?? "64"));
      json(res, 200, { ok: true });
      break;
    case "GET /__mock/gh/calls":
      json(res, 200, world.gh.calls);
      break;
    case "POST /__mock/gh/pr-diff-long":
      world.gh.prDiffs.long.add(Number(q.get("number") ?? "0"));
      json(res, 200, { long: [...world.gh.prDiffs.long] });
      break;
    case "POST /__mock/gitops/fail": {
      // command=git.push: that kind's next git operation finishes FAILED.
      const kinds = q.getAll("command").map((c) => OP_KIND_OF[c]);
      if (kinds.some((k) => k === undefined)) {
        json(res, 400, { error: `want command=${Object.keys(OP_KIND_OF).join("|")}` });
        break;
      }
      for (const k of kinds) if (k !== undefined) world.gitops.failNext.add(k);
      json(res, 200, { fail: [...world.gitops.failNext] });
      break;
    }
    case "POST /__mock/gh/pr-fail":
      // command=pr.refresh makes that pull request command's next run fail.
      for (const name of q.getAll("command")) world.gh.prDetails.failNext.add(name);
      json(res, 200, { fail: [...world.gh.prDetails.failNext] });
      break;
    case "POST /__mock/gh/pr-delay":
      world.gh.prDetails.threadDelayMs = Number(q.get("ms") ?? "0");
      json(res, 200, { delayMs: world.gh.prDetails.threadDelayMs });
      break;
    case "POST /__mock/gh/pr-detail-delay":
      world.gh.prDetails.readDelayMs = Number(q.get("ms") ?? "0");
      json(res, 200, { delayMs: world.gh.prDetails.readDelayMs });
      break;
    case "POST /__mock/gh/pr-comment": {
      // A poll saw a new comment on a pull request with a detail: pull_request_detail_updated.
      const ok = world.gh.prDetails.addComment(q.get("repo") ?? "alexwaumann/code-foundry", Number(q.get("number") ?? "145"), q.get("body") ?? "New comment");
      json(res, ok ? 200 : 404, { ok });
      break;
    }
    case "POST /__mock/gh/pr-checks": {
      const state = ({ success: CheckRollupState.SUCCESS, failure: CheckRollupState.FAILURE, pending: CheckRollupState.PENDING } as Record<string, CheckRollupState>)[q.get("state") ?? ""];
      const repo = q.get("repo") ?? "alexwaumann/code-foundry";
      const number = Number(q.get("number") ?? "145");
      const pr = world.gh.findPr(repo, number);
      if (state === undefined || !pr) {
        json(res, 404, { ok: false });
        break;
      }
      const count = (k: string, d: number) => Number(q.get(k) ?? d);
      const st = q.get("state");
      const [passed, failed, pending] = [count("passed", st === "pending" ? 0 : 3), count("failed", st === "failure" ? 1 : 0), count("pending", st === "pending" ? 4 : 0)];
      world.gh.mark(repo, number, { checks: { state, total: passed + failed + pending, passed, failed, pending, skipped: 0 } });
      json(res, 200, { ok: true });
      break;
    }
    case "POST /__mock/gh/pr-stale": {
      const ok = world.gh.prDetails.markStale(q.get("repo") ?? "alexwaumann/code-foundry", Number(q.get("number") ?? "145"), Number(q.get("ms") ?? "500"), q.get("body") ?? "", q.get("head") ?? "");
      json(res, ok ? 200 : 404, { ok });
      break;
    }
    case "POST /__mock/gh/dashboard-cold":
      world.gh.setCold(true);
      json(res, 200, { ok: true });
      break;
    case "POST /__mock/gh/dashboard-warm":
      world.gh.setCold(false);
      json(res, 200, { ok: true });
      break;
    case "GET /__mock/streams":
      json(res, 200, Object.fromEntries(openStreams));
      break;
    case "GET /__mock/threads":
      json(res, 200, [...world.threads.keys()].map(threadSummary));
      break;
    case "GET /__mock/ember":
      json(res, 200, world.ember.json());
      break;
    case "GET /__mock/skills":
      json(res, 200, world.skills.state());
      break;
    case "POST /__mock/skills":
      json(res, 200, world.skills.control(q));
      break;
    case "GET /__mock/memory":
      json(res, 200, world.memory.json());
      break;
    case "POST /__mock/memory":
      try {
        json(res, 200, world.memory.control(q));
      } catch (err) {
        json(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      break;
    case "POST /__mock/themes/card":
      try {
        json(res, 200, world.themes.card(q));
      } catch (err) {
        json(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      break;
    case "POST /__mock/themes/recolour":
      try {
        json(res, 200, world.themes.recolour(q));
      } catch (err) {
        json(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      break;
    case "GET /__mock/invocations":
      json(res, 200, world.invocations);
      break;
    case "GET /__mock/waits":
      json(res, 200, mockWaits());
      break;
    case "POST /__mock/waits/hold":
      holdWaits(q.get("on") !== "false");
      json(res, 200, { held: waitsHeld() });
      break;
    case "GET /__mock/fetches":
      json(res, 200, mockFetches());
      break;
    case "POST /__mock/page":
      json(res, 200, world.pages.script(q.get("path") ?? "", { artifact: q.get("artifact"), owner: q.get("owner"), how: q.get("how"), at: q.get("at"), trusted: q.get("trusted"), key: q.get("key"), service: q.get("service"), unavailable: q.get("unavailable") }));
      break;
    case "GET /__mock/settings":
      json(res, 200, { raw: world.settings.raw, values: world.settings.values(), loadError: world.settings.loadError });
      break;
    case "POST /__mock/settings/external": {
      const values = Object.fromEntries([...q.entries()].filter(([k]) => k !== "loadError"));
      world.settings.external(values, q.get("loadError"));
      json(res, 200, { raw: world.settings.raw });
      break;
    }
    case "GET /__mock/writes":
      json(res, 200, world.writes);
      break;
    case "POST /__mock/reset":
      releaseStageHold();
      releaseReadHold();
      world.reset();
      resetClones();
      resetCompletion();
      resetText();
      resetIgnored();
      mockFiles.reset();
      treeWindows.drop();
      resetWaits();
      resetFetches();
      resetMockTheme();
      resetDaemonEnv();
      json(res, 200, { ok: true });
      break;
    case "POST /__mock/env":
      setDaemonEnv(q);
      json(res, 200, { ok: true });
      break;
    case "POST /__mock/files": {
      // Each project= starts a group; the path= after it are that project's files.
      const groups: { project: string; files: string[] }[] = [];
      for (const [k, v] of q) {
        if (k === "project") groups.push({ project: v, files: [] });
        else if (k === "path") groups.at(-1)?.files.push(v);
      }
      const unknown = groups.find((g) => !world.projects.has(g.project)) ?? (groups.length === 0 ? { project: "" } : undefined);
      if (unknown) {
        json(res, 404, { error: `unknown project ${unknown.project}` });
        break;
      }
      for (const g of groups) setMockFiles(g.project, g.files);
      json(res, 200, groups.length === 1 ? groups[0] : { projects: groups });
      break;
    }
    case "POST /__mock/ignored": {
      const project = q.get("project") ?? "";
      if (!world.projects.has(project)) {
        json(res, 404, { error: `unknown project ${project}` });
        break;
      }
      const entries: MockIgnored[] = [];
      for (const [k, v] of q) {
        if (k === "path") entries.push({ path: v });
        else if (k === "dir") entries.push({ path: v, files: [] });
        else if (k === "file") entries.at(-1)?.files?.push(v);
      }
      setMockIgnored(project, entries);
      json(res, 200, { project, entries });
      break;
    }
    case "POST /__mock/text": {
      // Each path= is followed by its text=.
      const project = q.get("project") ?? "";
      if (!world.projects.has(project)) {
        json(res, 404, { error: `unknown project ${project}` });
        break;
      }
      const set: { path: string; text: string }[] = [];
      for (const [k, v] of q) {
        if (k === "path") set.push({ path: v, text: "" });
        else if (k === "text") {
          const last = set.at(-1);
          if (last) last.text = v;
        }
      }
      for (const f of set) setMockText(project, f.path, f.text);
      json(res, 200, { project, files: set.map((f) => f.path) });
      break;
    }
    case "POST /__mock/ignored/cap":
      setIncludeCap(q.has("files") ? Number(q.get("files")) : null);
      json(res, 200, { ok: true });
      break;
    case "POST /__mock/text/delay":
      setTextDelay(Number(q.get("ms") ?? "0"));
      json(res, 200, { ok: true });
      break;
    case "GET /__mock/files/calls":
      json(res, 200, completionCalls);
      break;
    case "POST /__mock/compare/fixture": {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        try {
          const f = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { path: string; base: string; working: string };
          mockFiles.seedComparison(f.path, Buffer.from(f.base, "base64"), Buffer.from(f.working, "base64"));
          json(res, 200, { ok: true });
        } catch (err) {
          json(res, 400, { error: String(err) });
        }
      });
      break;
    }
    case "POST /__mock/compare/files":
      mockFiles.extraCompareFiles = Number(q.get("count") ?? "0");
      mockFiles.firstCompareFiles = Number(q.get("first") ?? "0");
      json(res, 200, { ok: true });
      break;
    case "POST /__mock/compare/commits":
      mockFiles.extraCompareCommits = Number(q.get("count") ?? "0");
      mockFiles.longCommitSubject = Number(q.get("subject") ?? "0");
      json(res, 200, { ok: true });
      break;
    case "POST /__mock/fs/write": {
      const write = (text: string) => {
        mockFiles.write(q.get("path") ?? "", text, q.get("touch") === "1");
        json(res, 200, { ok: true });
      };
      const text = q.get("text");
      if (text !== null || q.get("touch") === "1") {
        write(text ?? "");
        break;
      }
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => { write(Buffer.concat(chunks).toString("utf8")); });
      break;
    }
    case "POST /__mock/fs/remove":
      mockFiles.removeTree(q.get("path") ?? "");
      json(res, 200, { ok: true });
      break;
    case "POST /__mock/fs/link":
      mockFiles.links.set(q.get("path") ?? "", q.get("real") ?? "");
      json(res, 200, { ok: true });
      break;
    case "POST /__mock/fs/log":
      mockFiles.writeLog(q.get("path"), Number(q.get("bytes") ?? String(3 * 1024 * 1024)));
      json(res, 200, { ok: true });
      break;
    case "GET /__mock/fs/text":
      json(res, 200, { text: mockFiles.textOf(q.get("path") ?? "") });
      break;
    default:
      json(res, 404, { error: "unknown control endpoint" });
  }
}

const server = createServer({ shouldUpgradeCallback: tunnelUpgrade }, (req, res) => {
  // loopbackHost: a Host that is not a loopback name with this port is refused before anything else.
  if (!allowedHost(req.headers.host, port)) {
    httpError(res, 421, "misdirected request");
    return;
  }
  const url = new URL(req.url ?? "/", "http://mock");
  // Go's ServeMux sends the tunnel's subtree without its slash to the subtree (http.Redirect).
  if (url.pathname === "/stream") {
    const location = `/stream/${url.search}`;
    if (req.method === "GET" || req.method === "HEAD") {
      res.writeHead(307, { Location: location, "Content-Type": "text/html; charset=utf-8" });
      res.end(req.method === "GET" ? `<a href="${location}">Temporary Redirect</a>.\n\n` : undefined);
    } else {
      res.writeHead(307, { Location: location });
      res.end();
    }
    return;
  }
  // The tunnel's path is its own handler's, outside CORS and the token, upgrade or not.
  if (url.pathname.startsWith("/stream/")) {
    void streamRefusal(req, res, mockFiles.pagesPort);
    return;
  }
  // The pages listener's routes are not the API's (the daemon's loopbackHandler): 404, no CORS.
  if (url.pathname.startsWith("/preview/") || url.pathname.startsWith("/cf/")) {
    notFound(res);
    return;
  }
  // The media route authenticates by the grant in its URL, like the daemon's (internal/preview/media.go).
  // No CORS here, as on the daemon: a media element needs none, and no page may read the bytes.
  if (url.pathname.startsWith("/media/")) {
    if (!onlyGet(req, res)) return;
    const e = mockFiles.mediaEntry(url.pathname);
    if (!e) {
      notFound(res);
      return;
    }
    const headers = { "Content-Type": e.mime, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Content-Security-Policy": "sandbox" };
    serveContent(req, res, headers, e.data, e.modifiedAt);
    return;
  }
  // The addresses a page asked for itself (internal/preview/pagelinks.go), with CORS.
  if (url.pathname.startsWith(PAGE_FILES)) {
    pageLinks.serve(req, res, url.pathname);
    return;
  }
  const api = !url.pathname.startsWith("/__mock/");
  const origin = req.headers.origin;
  if (!api && origin) {
    // The mock's controls (no daemon route) answer any origin.
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Expose-Headers", exposeHeaders);
  }
  if (!api && req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Methods": connectCors.allowedMethods.join(", "),
      "Access-Control-Allow-Headers": allowHeaders,
      "Access-Control-Max-Age": "7200",
    });
    res.end();
    return;
  }
  // The API's CORS (internal/daemon/auth.go cors): only the webview's and the dev origins
  // (never the pages listener's) are reflected; a preflight from any other falls through to
  // the bearer check.
  if (api && allowedOrigin(origin, mockFiles.pagesPort)) {
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Origin", origin ?? "");
    if (req.method === "OPTIONS" && req.headers["access-control-request-method"]) {
      res.appendHeader("Vary", "Access-Control-Request-Method");
      res.appendHeader("Vary", "Access-Control-Request-Headers");
      res.writeHead(204, { "Access-Control-Allow-Methods": "GET, POST", "Access-Control-Allow-Headers": CORS_ALLOW_HEADERS, "Access-Control-Max-Age": "7200" });
      res.end();
      return;
    }
    res.setHeader("Access-Control-Expose-Headers", CORS_EXPOSE_HEADERS);
  }
  if (url.pathname.startsWith("/__mock/")) {
    control(req, res, url.pathname, url.searchParams);
    return;
  }
  // A daemon from before the shell: its mux has no LayoutService route (Go's ServeMux 404).
  if (world.layout.serviceOff && url.pathname.startsWith("/codefoundry.v1.LayoutService/")) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("404 page not found\n");
    return;
  }
  if (req.headers.authorization !== `Bearer ${token}`) {
    httpError(res, 401, "unauthorized", { "WWW-Authenticate": 'Bearer realm="code-foundry"' });
    return;
  }
  void checkedRpc(req, res, rpc);
});

// Streams are long-lived: no request timeout (Node's default would cut them at 5 min).
server.requestTimeout = 0;
server.keepAliveTimeout = 60_000;

const dropTunnels = serveTunnel(server, port, () => mockFiles.pagesPort);

// Pages on a listener of their own (mock/pagesListener.ts): MOCK_PAGES_PORT, else any free port.
const pages = await startPagesListener(mockFiles, Number(process.env.MOCK_PAGES_PORT ?? 0));

server.listen(port, "127.0.0.1", () => {
  world.start();
  const url = pageLinks.base;
  console.log(`mock daemon listening on ${url}`);
  console.log(`pages listening on http://127.0.0.1:${String(mockFiles.pagesPort)}`);
  console.log(`token: ${token}`);
  console.log(`browser: http://127.0.0.1:9245/?daemon=${encodeURIComponent(url)}&token=${encodeURIComponent(token)}`);
});

function shutdown(): void {
  world.stop();
  // Upgraded sockets have left the server's connection list, and close() would wait for them.
  dropTunnels();
  server.closeAllConnections();
  pages.closeAllConnections();
  pages.close();
  server.close(() => process.exit(0));
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

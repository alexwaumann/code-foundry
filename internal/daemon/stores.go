package daemon

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/childproc"
	"github.com/alexwaumann/code-foundry/internal/db"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/held"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/presence"
	"github.com/alexwaumann/code-foundry/internal/repolock"
	"github.com/alexwaumann/code-foundry/internal/ripgrep"
	"github.com/alexwaumann/code-foundry/internal/store/action"
	"github.com/alexwaumann/code-foundry/internal/store/backdrop"
	"github.com/alexwaumann/code-foundry/internal/store/clone"
	"github.com/alexwaumann/code-foundry/internal/store/composer"
	"github.com/alexwaumann/code-foundry/internal/store/desktop"
	"github.com/alexwaumann/code-foundry/internal/store/dictation"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/gitops"
	"github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/memory"
	"github.com/alexwaumann/code-foundry/internal/store/newproject"
	"github.com/alexwaumann/code-foundry/internal/store/notification"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/search"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
	"github.com/alexwaumann/code-foundry/internal/store/skill"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/internal/store/unsaved"
	"github.com/alexwaumann/code-foundry/internal/store/update"
	"github.com/alexwaumann/code-foundry/internal/store/usertheme"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
	"github.com/alexwaumann/code-foundry/internal/termsave"
	trashpkg "github.com/alexwaumann/code-foundry/internal/trash"
	"github.com/alexwaumann/code-foundry/internal/upgrade"
	"github.com/alexwaumann/code-foundry/internal/version"
	"github.com/alexwaumann/code-foundry/internal/workflow/pr"
)

// stores is the daemon's shared infrastructure (bus, database) and its stores. Each
// store gets one field here and one line in openStores, and one in close when it holds
// resources.
type stores struct {
	bus *bus.Bus
	// settings is the first store to open: the other stores take start-time options from it.
	settings *settings.Store
	// backdrops keeps the user's backdrop images and selects them through settings; it
	// holds no resources.
	backdrops *backdrop.Store
	db        *sql.DB
	// repos makes the stores' git commands that change what linked worktrees share take
	// turns. It needs no closing: each store ends what it runs, and so what waits.
	repos   *repolock.Locks
	project *project.Git
	gh      *gh.Store
	// cloner clones GitHub repositories into the projects dir and registers them in
	// project. It holds no resources: a clone in flight dies with its request.
	cloner *clone.Cloner
	// projects creates new projects in the projects dir and publishes projects to
	// GitHub with gh; like cloner, it holds no resources.
	newProjects *newproject.Store
	// stopGh cancels the gh poller and the project→gh tracking glue, and waits for both.
	stopGh func()
	// operations records what gitops and desktop run, in one history and one event order.
	operations *operation.Journal
	// gitops runs git operations and refreshes project afterwards; closed before project.
	gitops *gitops.Manager
	// desktop opens the editor, Finder and the browser, on workers of its own.
	desktop *desktop.Manager
	// prs creates and opens pull requests, as jobs of gitops'; it holds no resources.
	prs *pr.Coordinator
	// terminal owns PTYs; closed after thread and action, before the db, so every child
	// gets hung up before the db goes.
	terminal *terminal.Manager
	// stopShells stops the shell reaper (shells.go): exited shells and the shells of a
	// removed worktree are removed. Stopped before terminal closes.
	stopShells func()
	// thread layers Claude sessions on terminal and db; shut down before terminal so
	// live threads are recorded as disconnected while their processes still run.
	thread *thread.Manager
	// ember is the resident agent's store (ember.go); closed before thread.
	ember *ember.Store
	// search is the search dialog's history and agent search's hidden runs; closed
	// before thread, stopping its runs.
	search *search.Store
	// memory is the app memory (<home>/memory/), the user's standing preferences:
	// thread reads it at every spawn, the memory.* commands write it, memory.list reads it and
	// EventService watch its snapshots. It holds no resources.
	memory *memory.Store
	// themes is the user's colour themes (<home>/themes/): the theme.* commands write it,
	// the settings store validates the theme slots against it (OnChange, before it
	// publishes) and EventService watches its snapshots. Its watch ends with the daemon's
	// context.
	themes *usertheme.Store
	// update checks for and installs new releases (disabled in dev builds).
	update *update.Store
	// dictation owns the dictation model and engine process (dictation.go); closed
	// early, stopping the engine.
	dictation *dictation.Store
	// ripgrep is text search's engine, found and checked once (at startup, off its path).
	ripgrep *ripgrep.Engine
	// skills reads the Skills marketplaces Claude Code has and what is installed
	// (skill_registry.go); it holds no resources.
	skills *skill.Store
	// workspace holds saved project sets and their managed dirs; opened before thread,
	// whose spawns read the workspace a thread references.
	workspace *workspace.Manager
	// held keeps a folder that a change took away until its undo ends (internal/held).
	held held.Place
	// undo keeps what changes took, so that they can be taken back (undo.run).
	undo *undo.Manager
	// action holds each project's actions and runs them (in a terminal, or in the
	// background). Opened before thread (whose new worktrees run on-worktree-create
	// actions) and closed before it, killing background runs.
	action *action.Manager
	// stopActions stops the glue that forgets an unregistered project's actions and
	// kills a removed thread's or worktree's background runs (actions.go).
	stopActions func()
	// stopEditorApps stops the glue that makes desktop detect editor apps again after a
	// settings change (editor_apps.go).
	stopEditorApps func()
	// stopWake stops the glue that hands every action run's end to the threads' wake
	// subscriptions (wake.go).
	stopWake func()
	// stopWakePRs stops the glue that hands every pull request change the GitHub poll
	// sees to the threads' wake subscriptions (wake_pr.go).
	stopWakePRs func()
	// stopProjectActivity stops the glue that tells project which worktrees have live
	// threads and when a thread edited files (projectactivity.go).
	stopProjectActivity func()
	// stopProjectLook stops the glue that refreshes what the user looks at (project_look.go).
	stopProjectLook func()
	// unsaved holds the text the user typed in the app's editor and has not saved, in memory
	// only: it outlives the window and dies with the daemon. It holds no resources.
	unsaved *unsaved.Store
	// staged holds what composer.stage puts in a thread's composer until a window takes it, in
	// memory only (internal/store/composer).
	staged *composer.Store
	// files is the daemon's file-search candidate index, invalidated from project
	// FSEvents (fileindex_watch.go); stopFileIndexWatch stops its subscriber.
	files              *fsx.FileIndex
	stopFileIndexWatch func()
	// stopWorkspaceContents stops the glue that has the workspace store read a managed
	// dir again when one of its threads ends a turn (workspace_contents.go).
	stopWorkspaceContents func()
	// stopWorkspaceProjects stops the glue that drops unregistered projects from
	// workspaces (workspace_projects.go).
	stopWorkspaceProjects func()
	// stopLayoutPlaces stops the glue that clears the Projects tabs' projects and workspaces
	// that went (layout_places.go).
	stopLayoutPlaces func()
	// archived removes an archived thread's worktree-mode worktrees nobody else has, in the
	// background (cleanup_archived.go); stopped after thread, before project.
	archived *archiveCleaner
	// holds are the worktrees that undos hold from every cleanup (undo_holds.go).
	holds *undoHolds
	// stopBranchLinks stops the glue that links each thread to the pull requests on its
	// branches, from the GitHub store's cached lists (linked_prs_branch.go).
	stopBranchLinks func()
	// stopOpenedPRs, stopPushedHeads and stopMergedFetches stop the glue that tells the GitHub
	// store of pull requests and pushes it did not make, and the project store of merges
	// (opened_prs.go, pushed_heads.go, merged_fetch.go).
	stopOpenedPRs, stopPushedHeads, stopMergedFetches func()
	// stopGitHubNotifications stops the glue that posts the GitHub notifications and
	// withdraws them (github_notifications.go).
	stopGitHubNotifications func()
	// home is the user's home directory (symlinks resolved): the root every project
	// path must stay inside, and what FilesystemService completes under.
	home string
	// layout is the window shell's layout (spaces, panes, tabs); it reads no other store.
	// Closed before the db, writing a focus change still waiting.
	layout *layout.Manager
	// layoutGlue keeps the layout true to threads and terminals (layout.go).
	layoutGlue *layoutGlue
	// notification holds the bell's notifications; opened after thread, whose threads a
	// notification may name, and closed before the db, stopping its show_at and snooze
	// loop.
	notification *notification.Manager
	// stopNotificationThreads stops the glue that withdraws a removed thread's
	// notifications (notification_threads.go).
	stopNotificationThreads func()
	// stopThreadFocus stops the glue that tells the thread store which thread gains the
	// focus in the layout (thread_focus.go).
	stopThreadFocus func()
	// stopThreadLook stops the glue that withdraws a thread's request to look
	// (thread_look.go).
	stopThreadLook func()
}

// openStores opens the database, applies migrations, and starts every store. On
// error, whatever was started is closed again. Every Claude process gets the loopback
// endpoint and a token of caps that names its thread (threadEnv). pres is the GUI presence: its
// kind paces the GitHub poll (gh.Options.Presence), and whether it is attended decides
// whether an open thread view counts as seen (thread.Options.Attended). Agent search's
// runs get the endpoint and a scoped token of caps instead (internal/capability).
func openStores(ctx context.Context, log *slog.Logger, p paths.Paths, children *childproc.Ledger, endpoint string, caps *capability.Registry,
	pres *presence.Tracker, github func(*gh.Options), trash func(string) (string, error)) (_ *stores, err error) {
	s := &stores{bus: bus.New(), repos: repolock.New()}
	defer func() {
		if err != nil {
			s.close()
		}
	}()
	// What this version does once to a home from an older one, before any store reads it.
	newHome := upgrade.IsNew(p)
	if s.db, err = db.Open(ctx, p.DB()); err != nil {
		return nil, err
	}
	s.undo = undo.New(undo.Options{DB: s.db, Bus: s.bus, Log: log.With("store", "undo")})
	if err = upgrade.Run(ctx, upgrade.Home{Paths: p, DB: s.db, Log: log.With("component", "upgrade")}, newHome); err != nil {
		return nil, err
	}
	// The user's themes are read before the settings, so a theme slot naming one of them
	// is valid from the first snapshot (and Open logs no false "value ignored").
	// Past the file cap the themes the slots name are read first, from settings.toml as
	// written (the store opens after this one).
	settingsPath := filepath.Join(p.Home(), settings.FileName)
	s.themes = usertheme.New(usertheme.Options{Dir: p.Themes(), Bus: s.bus, Log: log.With("store", "themes"),
		InUse: func() []string { return settings.ThemeSlots(settingsPath) }})
	s.themes.Load()
	if s.settings, err = settings.Open(ctx, settings.Options{
		Path: settingsPath, Bus: s.bus, Log: log.With("store", "settings"),
		BackdropsDir: p.Backdrops(), Themes: s.themes.Snapshot().Set(),
	}); err != nil {
		return nil, err
	}
	s.themes.OnChange(func(snap *usertheme.Snapshot) { s.settings.SetThemes(snap.Set()) })
	s.themes.Watch(ctx)
	s.unsaved = unsaved.New(s.bus)
	s.staged = composer.New()
	s.backdrops = backdrop.New(backdrop.Options{Dir: p.Backdrops(), Settings: s.settings, Bus: s.bus, Log: log.With("store", "backdrop")})
	// Start-time settings (see internal/daemon/settings.go for the live ones).
	cfg := s.settings.Settings()
	if s.home, err = fsx.HomeRoot(); err != nil {
		return nil, err
	}
	if s.layout, err = layout.New(ctx, layout.Options{DB: s.db, Bus: s.bus, Log: log.With("store", "layout"),
		SmartSwap:      func() bool { return s.settings.Settings().Layout.SmartSwap },
		SmartPlacement: func() bool { return s.settings.Settings().Layout.SmartPlacement },
		ThreadsOpenAs:  func() string { return s.settings.Settings().Layout.ThreadsOpenAs },
		// The thread store opens after this one; until it does every thread is its own lead.
		Creators: layoutCreators(func() *thread.Snapshot {
			if s.thread == nil {
				return nil
			}
			return s.thread.Snapshot()
		})}); err != nil {
		return nil, err
	}
	convertLayoutOnModeChange(s.settings, s.layout, log.With("store", "layout"))
	s.repos.OnWait = func(dir string, part repolock.Part) {
		log.Debug("waiting for another git command in the repository", "dir", dir, "part", string(part))
	}
	if s.project, err = project.Start(ctx, project.Options{
		DB: s.db, Bus: s.bus, Log: log, WorktreeRoot: p.Worktrees(), AllowedRoot: s.home, FetchInterval: cfg.FetchInterval(),
		Repos: s.repos,
	}); err != nil {
		return nil, err
	}
	s.files = fsx.NewFileIndex(log.With("component", "file-index"))
	s.stopFileIndexWatch = startFileIndexWatch(ctx, log.With("component", "file-index"), s.project.Snapshot, s.files, s.bus)
	// CODE_FOUNDRY_GH_SEARCH_AS is a development aid (see gh.Options.SearchAs).
	// The github.* settings apply live: the store reads them before every poll.
	ghOpts := gh.Options{
		DB: s.db, Bus: s.bus, Log: log.With("store", "gh"), LocalGit: newGhLocalGit(s.project), PollInterval: cfg.GhPollInterval(),
		SearchAs: os.Getenv("CODE_FOUNDRY_GH_SEARCH_AS"),
		Presence: func() gh.Presence { return pres.Current().Kind },
		Config: func() gh.Config {
			c := s.settings.Settings()
			return gh.Config{PollInterval: c.GhPollInterval(), Dashboards: c.GitHub.DashboardsEnabled}
		},
	}
	// GitHub is reached over HTTP with the token `gh auth token` prints.
	ghOpts.Runner = gh.NewHTTPRunner(gh.HTTPOptions{
		Tokens:    gh.GhToken{Path: settings.ExpandedPath(cfg.Advanced.GhPath)},
		UserAgent: "code-foundry/" + version.Version,
		Log:       ghOpts.Log,
	})
	if github != nil {
		github(&ghOpts)
	}
	if s.gh, err = gh.New(ctx, ghOpts); err != nil {
		return nil, err
	}
	s.stopGh = startGh(ctx, log, s.gh, s.project, s.bus)
	// Clones use the configured gh, else PATH, else Homebrew's (gh.LookPath), like the
	// token lookup.
	ghBin := settings.ExpandedPath(cfg.Advanced.GhPath)
	if ghBin == "" {
		ghBin, _ = gh.LookPath() // "" when missing: the clone then fails saying so
	}
	if s.cloner, err = clone.New(clone.Options{
		Root: p.Projects(), AllowedRoot: s.home, Projects: s.project, Gh: ghBin, Log: log.With("store", "clone"),
	}); err != nil {
		return nil, err
	}
	if s.newProjects, err = newproject.New(newproject.Options{
		Root: p.Projects(), AllowedRoot: s.home, Projects: s.project, Gh: ghBin, Repos: s.repos, Trash: trash, Log: log.With("store", "project"),
	}); err != nil {
		return nil, err
	}
	s.operations = operation.NewJournal(s.bus, nil)
	s.gitops = gitops.New(gitops.Options{
		Journal: s.operations, Projects: s.project, Repos: s.repos, GitHub: gitopsGitHubBridge{gh: s.gh, log: log.With("store", "gitops")}, Log: log.With("store", "gitops"),
	})
	s.desktop = desktop.New(desktop.Options{
		Journal: s.operations, Projects: s.project, Log: log.With("store", "desktop"),
		// Read on every open, so gitops.editor_command applies live. CODE_FOUNDRY_EDITOR
		// is the fallback when the setting is empty; both empty means auto-detect.
		Editor: func() string {
			return cmp.Or(s.settings.Settings().GitOps.EditorCommand, os.Getenv("CODE_FOUNDRY_EDITOR"))
		},
	})
	s.prs = pr.New(pr.Options{
		Git: s.gitops, GitHub: s.gh, Desktop: s.desktop,
		Gh: settings.ExpandedPath(cfg.Advanced.GhPath), // "": it looks for gh each time
	})
	s.terminal = terminal.New(terminal.Options{
		Bus: s.bus, Logger: log.With("store", "terminal"), Children: children, MaxScrollbackLines: uint(cfg.Appearance.ScrollbackLines),
	})
	// Workspaces open before threads: a spawn of a thread that references one reads it
	// (and re-checks its managed dir). New makes every managed dir.
	// Folders that a change took away wait in the home for the undo, then go to the Trash.
	s.held = held.Place{Dir: p.Held(), Trash: trash, Log: log.With("store", "held")}
	if s.held.Trash == nil {
		s.held.Trash = trashpkg.Move
	}
	if s.workspace, err = workspace.New(ctx, workspace.Options{
		DB: s.db, Projects: s.project, Dir: p.Workspaces(), Home: s.home, Held: s.held, Bus: s.bus, Log: log.With("store", "workspace"),
		// Removing a synthetic workspace deletes its managed dir: not while a thread runs
		// there (the thread store opens after this one; workspace_projects.go).
		InUse: func(w workspace.Workspace) error {
			if s.thread == nil {
				return nil
			}
			return workspaceInUse(s.thread.Snapshot(), w)
		},
	}); err != nil {
		return nil, err
	}
	if s.action, err = action.New(ctx, action.Options{
		DB: s.db, Projects: s.project, Terminals: s.terminal, Bus: s.bus, Log: log.With("store", "action"), Children: children, Token: caps.ThreadToken,
		Thread: func(id string) (action.ThreadPlace, bool) {
			if s.thread == nil {
				return action.ThreadPlace{}, false
			}
			return threadPlace(s.thread.Snapshot(), id, s.thread.CheckoutsOf)
		},
	}); err != nil {
		return nil, err
	}
	claude := cmp.Or(settings.ExpandedPath(cfg.Advanced.ClaudePath), "claude")
	s.memory = memory.New(memory.Options{Dir: p.Memory(), Bus: s.bus, Log: log.With("store", "memory")})
	s.memory.Load()
	// Hand edits reach the Settings page within a moment.
	s.memory.Watch(ctx)
	s.holds = &undoHolds{undos: s.undo, sources: []holdSource{
		archiveHolds(func() *thread.Snapshot { return s.thread.Snapshot() }, func(t thread.Thread) []thread.Checkout { return s.thread.CheckoutsOf(t) }),
		removalHolds(s.project.RegistrationStands),
	}}
	s.archived = &archiveCleaner{
		log: log.With("store", "thread"), projects: s.project,
		checkouts:    func(t thread.Thread) []thread.Checkout { return s.thread.CheckoutsOf(t) },
		threads:      func() *thread.Snapshot { return s.thread.Snapshot() },
		terminals:    func() []terminal.Terminal { return s.terminal.List(context.Background()) },
		remember:     func(w project.Worktree) { s.thread.RememberHead(w) },
		held:         s.holds,
		unregistered: s.project.FinishUnregistered,
	}
	s.archived.ctx, s.archived.cancel = context.WithCancel(context.WithoutCancel(ctx))
	threadLog := log.With("store", "thread")
	if s.thread, err = thread.New(ctx, thread.Options{
		DB: s.db, Terminals: s.terminal, Projects: s.project, Workspaces: s.workspace, Bus: s.bus, Log: threadLog, Children: children,
		Claude: claude, CloseTimeout: cfg.CloseGrace(),
		Namer:          settingsNamer(s.settings, thread.ClaudeNamer(claude, "/tmp", threadLog)),
		BranchNaming:   branchNaming(s.settings),
		BaseFromOrigin: baseFromOrigin(s.settings),
		// A Move without a placement follows threads.default_worktree, as the composer does.
		NewWorktreeDefault: newWorktreeDefault(s.settings),
		AttachmentsDir:     p.Attachments(), SkillsDir: p.Claude(), Env: threadEnv(endpoint), Token: caps.ThreadToken, CacheTTL: cfg.CacheTTL(),
		// The user's standing preferences, read at every spawn into the system
		// prompt.
		Memory: s.memory.Injected,
		// Development aids: how long a thread's process stays up at least, and how often
		// idle threads are checked against their cache expiry (Go durations; unset or
		// invalid: the defaults, 5m and 30s).
		IdleGrace:         envDuration(log, "CODE_FOUNDRY_IDLE_GRACE"),
		IdleCheckInterval: envDuration(log, "CODE_FOUNDRY_IDLE_CHECK"),
		// A new thread's worktree runs its project's on-worktree-create actions in the
		// background (WorktreeCreated returns at once).
		WorktreeCreated: s.action.WorktreeCreated,
		// A thread whose worktree a cleanup removed gets it back under this root when it
		// starts again (recreate.go).
		WorktreeRoot: p.Worktrees(),
		// Each thread's TMPDIR is <home>/tmp/<thread id> (childcontext.go).
		TmpRoot: p.Tmp(),
		// And the artifacts it makes go in <home>/artifacts/<thread id> (childcontext.go). The
		// link with the folder's old name, on a home from before 1.0.0, is the same folder.
		PagesRoot: p.Artifacts(),
		// What a sandboxed thread does not read: the window's token, the pages' key, the database
		// and its log, the copies that updates kept of them, and other threads' output; and
		// does not write: the home but its worktrees, projects and artifacts, save what it is
		// given there (internal/store/thread private.go).
		Private: []string{p.Token(), p.PagesKey(), p.DB() + "*", filepath.Join(p.Upgrades(), "**")}, Output: p.Output(),
		Kept: p.ThreadKept(), SandboxSaid: p.SandboxSaid(),
		PagesLink: p.PagesLink(),
		// What a thread's pages kept in <home>/page-storage/<thread id> before v0.26.0 goes with it.
		PageStorageRoot: p.PageStorage(),
		// Wake subscriptions to action runs read them here (wake.go).
		ActionRun: actionRunForWake(s.action),
		// Wake subscriptions to pull requests ask GitHub once when made, then act on the
		// poll's reported changes, keeping their pull requests in it (wake_pr.go).
		PullRequest:       pullRequestForWake(s.gh),
		LookupPullRequest: lookupPullRequestForWake(s.gh),
		WatchPullRequests: watchPullRequestsForWake(log.With("store", "gh"), s.gh),
		// A snooze until a pull request event offers and resolves the
		// thread's.
		ThreadPullRequests: threadPullRequestTargets(s.project, s.gh),
		// An archived thread's worktree-mode worktrees nobody else has go (cleanup_archived.go).
		Archived: s.archived.archived,
		// And a removed thread's, the same way.
		Removed: s.archived.removed,
		// An open thread view counts as the user seeing the thread only while a GUI
		// window is visible and key.
		Attended: func() bool { return pres.Current().Attended },
		// Before an archived or removed thread's shells go, the layout closes its tabs
		// (layout.go; a snooze closes them on the thread's update, its shells running on).
		ShellsGoing: layoutShellsGoing(log.With("store", "layout"), s.layout),
	}); err != nil {
		return nil, err
	}
	applyCacheTTL(s.settings, s.thread)
	// After thread and project: Ember's resident thread is made (when it is on) and its
	// hooks set before anything can start it (ember.go).
	if s.ember, err = openEmber(ctx, log.With("store", "ember"), p, s.db, s.bus, s.settings, s.thread, s.project, claude); err != nil {
		return nil, err
	}
	// After thread: hits are verified against its items, and Promote makes a thread.
	if s.search, err = search.New(ctx, search.Options{
		DB: s.db, Threads: s.thread, Bus: s.bus, Log: log.With("store", "search"), Claude: claude, Children: children,
		// Not threadEnv: the run's CLI reaches the daemon with a token scoped to its
		// search (thread.search, thread.read, its own search.report), never the daemon's.
		Dir: p.Search(), Endpoint: endpoint, Credentials: caps,
		// models.utility and the thread defaults, read at each run and each Promote.
		UtilityModel: func() string {
			return thread.UtilityModel(thread.WithUtilityModel(context.Background(), s.settings.Settings().Models.Utility))
		},
		ThreadDefaults: func() (string, string) {
			t := s.settings.Settings().Threads
			return t.DefaultModel, t.DefaultEffort
		},
	}); err != nil {
		return nil, err
	}
	// After thread: the reaper's sweep asks it which threads exist.
	if s.stopShells, err = startShellReaper(ctx, shellReaperOptions{
		Log: log.With("store", "terminal"), Terminals: s.terminal, Bus: s.bus,
		ProjectExists: func(id string) bool { _, ok := s.project.Snapshot().Project(id); return ok },
		ThreadExists: func(id string) bool {
			snap := s.thread.Snapshot()
			return snap == nil || slices.ContainsFunc(snap.Threads, func(x thread.Thread) bool { return x.ID == id })
		},
	}); err != nil {
		return nil, err
	}
	// After thread: a notification may name a thread only while it exists, and goes with
	// it (notification_threads.go).
	if s.notification, err = notification.New(ctx, notification.Options{
		DB: s.db, Bus: s.bus, Log: log.With("store", "notification"), ThreadExists: threadExists(s.thread.Snapshot),
	}); err != nil {
		return nil, err
	}
	s.stopNotificationThreads = startNotificationThreads(ctx, log.With("store", "notification"), s.notification, s.thread.Snapshot, s.bus)
	s.stopThreadLook = startThreadLook(ctx, log.With("store", "notification"), s.thread, s.thread.Snapshot, s.notification, s.bus)
	// After thread and terminal: the layout follows their lifecycles (layout.go).
	if s.layoutGlue, err = startLayoutGlue(ctx, layoutGlueOptions{
		Log: log.With("store", "layout"), Layout: s.layout, Terminals: s.terminal, Bus: s.bus, Threads: s.thread.Snapshot,
		Saves: termsave.New(s.db),
	}); err != nil {
		return nil, err
	}
	s.stopThreadFocus = startThreadFocus(ctx, s.thread, s.layout, s.bus)
	s.stopActions = startActionCleanup(ctx, log.With("store", "action"), s.action, s.project.Snapshot, s.thread.Snapshot, s.bus)
	s.stopEditorApps = startEditorAppsRefresh(ctx, s.desktop, s.bus)
	s.stopWake = startWakeRuns(ctx, log.With("store", "thread"), s.thread, s.bus)
	s.stopWakePRs = startWakePullRequests(ctx, log.With("store", "thread"), s.thread, s.bus)
	s.stopProjectActivity = startProjectActivity(ctx, log.With("store", "project"), s.thread.Snapshot, s.project, s.bus)
	s.stopProjectLook = startProjectLook(ctx, log.With("store", "project"), s.thread, s.thread.Snapshot, pres, s.project)
	s.stopWorkspaceContents = startWorkspaceContents(ctx, log.With("store", "workspace"), s.thread.Snapshot, s.workspace, s.bus)
	s.stopWorkspaceProjects = startWorkspaceProjects(ctx, log.With("store", "workspace"), s.workspace, s.project.Snapshot, s.bus)
	s.stopLayoutPlaces = startLayoutPlaces(ctx, log.With("store", "layout"), s.layout, s.project.Snapshot, s.workspace.Snapshot, s.bus)
	// Once thread, action and gitops exist: they decide what a scheduled fetch's auto
	// pull leaves alone, and gitops runs the pull (autopull.go).
	s.project.SetAutoPull(autoPullHooks(autoPullSources{
		enabled: autoPullEnabled(s.settings), threads: s.thread.Snapshot, actions: s.action.Snapshot, ops: s.gitops,
	}))
	s.stopBranchLinks = startBranchLinks(ctx, log.With("store", "thread"), s.thread, s.project.Snapshot, s.gh, s.bus)
	s.stopOpenedPRs = startOpenedPullRequests(ctx, log.With("store", "gh"), s.gh, s.bus)
	s.stopPushedHeads = startPushedHeads(ctx, log.With("store", "gh"), s.project.Snapshot, s.gh, s.bus, pushedHeadDelay)
	s.stopMergedFetches = startMergedFetches(ctx, log.With("store", "project"), s.project.Snapshot, s.project, s.bus)
	s.stopGitHubNotifications = startGitHubNotifications(ctx, githubNotifyOptions{
		Log: log.With("store", "notification"), Store: s.notification, GitHub: s.gh.Snapshot, Threads: s.thread.Snapshot,
		Projects: s.project.Snapshot, DashboardsEnabled: func() bool { return s.settings.Settings().GitHub.DashboardsEnabled }, Bus: s.bus,
	})
	uo := update.DefaultOptions(version.Version)
	uo.Bus, uo.Log = s.bus, log.With("store", "update")
	uo.Channel = update.ParseChannel(cfg.Update.Channel)
	configureUpdater(&uo, cfg)
	s.update = update.Start(ctx, uo)
	applyUpdateChannel(s.settings, s.update)
	s.dictation = openDictation(log.With("store", "dictation"), p, s.bus, s.settings, nameSources{
		projects: s.project.Snapshot, threads: s.thread.Snapshot, files: s.files.Files, include: includeIgnored(s.settings),
	})
	s.ripgrep = ripgrep.NewEngine(nil)
	checkRipgrep(log, s.ripgrep)
	if s.skills, err = newSkillStore(p, s.db, s.bus, claude, log.With("store", "skill")); err != nil {
		return nil, err
	}
	return s, nil
}

// envDuration is the Go duration in the environment variable name, 0 when it is unset
// or invalid (logged).
func envDuration(log *slog.Logger, name string) time.Duration {
	v := os.Getenv(name)
	if v == "" {
		return 0
	}
	d, err := time.ParseDuration(v)
	if err != nil || d <= 0 {
		log.Warn("ignoring an invalid duration", "env", name, "value", v)
		return 0
	}
	log.Info("development setting from the environment", "env", name, "value", d.String())
	return d
}

// threadPlace is where thread id works, for the action runs it owns: its cwd's project
// and checkout, and every member's checkout that exists (a missing one is made at the
// thread's next start; checkouts is the thread store's CheckoutsOf).
func threadPlace(snap *thread.Snapshot, id string, checkouts func(thread.Thread) []thread.Checkout) (action.ThreadPlace, bool) {
	if snap == nil {
		return action.ThreadPlace{}, false
	}
	t, ok := snap.Thread(id)
	if !ok || t.WorktreePath == "" { // no cwd: its setup has not placed it
		return action.ThreadPlace{}, false
	}
	p := action.ThreadPlace{ProjectID: t.ProjectID, Worktree: t.WorktreePath, Checkouts: map[string]string{}}
	for _, c := range checkouts(t) {
		if c.Registered && !c.Missing && c.Path != "" {
			p.Checkouts[c.ProjectID] = c.Path
		}
	}
	return p, true
}

// worktreeThreads lists the threads that own their cwd, for the cleanup rule: every
// thread but an archived one, whatever its state (a stopped thread looks like any other
// in the GUI and a message starts it again in the same worktree; a snoozed one comes
// back to it).
func worktreeThreads(snap *thread.Snapshot) []holder {
	var out []holder
	if snap == nil {
		return nil
	}
	for _, s := range snap.Threads {
		if s.ArchivedAt.IsZero() {
			out = append(out, holder{ID: s.ID, Name: s.Name, Cwd: s.WorktreePath})
		}
	}
	return out
}

// close stops the stores in reverse order of start, then closes the database.
func (s *stores) close() error {
	var errs []error
	if s.update != nil {
		s.update.Close()
	}
	if s.dictation != nil {
		s.dictation.Close()
	}
	if s.stopShells != nil {
		s.stopShells()
	}
	if s.stopThreadFocus != nil {
		s.stopThreadFocus()
	}
	if s.layoutGlue != nil {
		s.layoutGlue.stop()
	}
	if s.stopThreadLook != nil {
		s.stopThreadLook()
	}
	if s.stopGitHubNotifications != nil {
		s.stopGitHubNotifications()
	}
	if s.stopNotificationThreads != nil {
		s.stopNotificationThreads()
	}
	if s.notification != nil {
		s.notification.Close()
	}
	if s.stopActions != nil {
		s.stopActions()
	}
	if s.stopEditorApps != nil {
		s.stopEditorApps()
	}
	if s.stopWake != nil {
		s.stopWake()
	}
	if s.stopWakePRs != nil {
		s.stopWakePRs()
	}
	if s.stopProjectLook != nil {
		s.stopProjectLook()
	}
	if s.stopProjectActivity != nil {
		s.stopProjectActivity()
	}
	if s.stopWorkspaceProjects != nil {
		s.stopWorkspaceProjects()
	}
	if s.stopLayoutPlaces != nil {
		s.stopLayoutPlaces()
	}
	if s.stopWorkspaceContents != nil {
		s.stopWorkspaceContents()
	}
	if s.stopBranchLinks != nil {
		s.stopBranchLinks()
	}
	for _, stop := range []func(){s.stopOpenedPRs, s.stopPushedHeads, s.stopMergedFetches} {
		if stop != nil {
			stop()
		}
	}
	if s.search != nil {
		s.search.Close()
	}
	if s.ember != nil {
		s.ember.Close()
	}
	if s.action != nil {
		closeCtx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
		errs = append(errs, s.action.Close(closeCtx))
		cancel()
	}
	if s.thread != nil {
		closeCtx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
		errs = append(errs, s.thread.Shutdown(closeCtx))
		cancel()
	}
	if s.archived != nil {
		s.archived.stop()
	}
	if s.terminal != nil {
		closeCtx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
		errs = append(errs, s.terminal.Close(closeCtx))
		cancel()
	}
	if s.gitops != nil {
		errs = append(errs, s.gitops.Close())
	}
	if s.desktop != nil {
		errs = append(errs, s.desktop.Close())
	}
	if s.stopGh != nil {
		s.stopGh()
	}
	if s.stopFileIndexWatch != nil {
		s.stopFileIndexWatch()
	}
	if s.project != nil {
		errs = append(errs, s.project.Close())
	}
	if s.layout != nil {
		closeCtx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
		errs = append(errs, s.layout.Close(closeCtx))
		cancel()
	}
	if s.db != nil {
		errs = append(errs, s.db.Close())
	}
	if s.settings != nil {
		errs = append(errs, s.settings.Close())
	}
	return errors.Join(errs...)
}

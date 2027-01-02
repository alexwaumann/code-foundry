// Package daemon bootstraps the code-foundry daemon: single-instance lock, logging, and
// three listeners: two serving the same Connect handlers, and the pages listener.
//
//   - A Unix socket ($HOME/daemon.sock, 0600) for the CLI and the Wails host. Access is
//     controlled by filesystem permissions.
//   - A loopback TCP listener (127.0.0.1, random port) for the GUI frontend, guarded by
//     a bearer token. The port and token are written to daemon.port and daemon.token
//     (0600) once both listeners are up, and removed on shutdown.
//   - A second loopback TCP listener for the HTML pages the model shows (pages.go): the
//     preview route and /cf/ only, nothing behind the token. Its port is written to
//     pages.port and kept, so the next start can take it again, and page grants' ids are
//     derived from the secret in pages.key, so pages keep their origin.
//
// The loopback listener also carries the GUI's streams over WebSockets (internal/wstunnel).
//
// Every listener speaks HTTP/1.1 and HTTP/2 with prior knowledge (h2c), so Connect
// streaming works over either of the two that serve it.
package daemon

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"maps"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strconv"
	"syscall"
	"time"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/appwindow"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/childproc"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/all"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/netpath"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/pluginscaffold"
	"github.com/alexwaumann/code-foundry/internal/presence"
	"github.com/alexwaumann/code-foundry/internal/preview"
	"github.com/alexwaumann/code-foundry/internal/proxyfetch"
	"github.com/alexwaumann/code-foundry/internal/shot"
	"github.com/alexwaumann/code-foundry/internal/sidebar"
	"github.com/alexwaumann/code-foundry/internal/skills"
	"github.com/alexwaumann/code-foundry/internal/store/artifact"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/page"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
	"github.com/alexwaumann/code-foundry/internal/theme"
	"github.com/alexwaumann/code-foundry/internal/version"
	"github.com/alexwaumann/code-foundry/internal/windowdialog"
	packages "github.com/alexwaumann/code-foundry/plugins"
)

// shutdownTimeout bounds graceful shutdown; open streams are cut after it.
const shutdownTimeout = 5 * time.Second

// restartDelay is how long app.restart and daemon.stop wait before shutting down, so its response
// is delivered.
const restartDelay = 250 * time.Millisecond

// promptSettle is how long a new shell must stay quiet after its first output before
// terminal.new --run types into it: a startup file printing ahead of the prompt, or a
// prompt drawn in pieces, gets that long to finish.
const promptSettle = 150 * time.Millisecond

// errRestartRequested is the shutdown cause for app.restart, errStopRequested for daemon.stop.
var (
	errRestartRequested = errors.New("app.restart requested")
	errStopRequested    = errors.New("daemon.stop requested")
)

// Options configures Run.
type Options struct {
	Paths   paths.Paths
	Version version.Info
	// Dev also logs text at debug level to Stderr.
	Dev bool
	// DevOrigins are the loopback origins (canonical, ParseDevOrigins) whose pages may
	// call the API: the dev frontend in a browser. `daemon --dev` sets them; nil allows
	// none, only the Wails webview.
	DevOrigins []string
	Stderr     io.Writer
	// LockWait is how long to wait for the lock while the daemon holding it does not
	// answer (it is still shutting down): auto-started daemons (daemon --wait-lock).
	// Zero fails at once with ErrAlreadyRunning.
	LockWait time.Duration
	// LockBusy is called when that wait begins, for a test that holds the lock until then.
	LockBusy func()
	// GitHub changes how GitHub is asked, for a test: it answers itself, and needs no pauses.
	GitHub func(*gh.Options)
	// Reads is given what the commands of the reads read, for a test that reads a resource as
	// the user does with no command's flags in between (internal/daemon/daemontest).
	Reads func(api.DataSource)
	// Trash moves what the user deletes to the Trash, for a test: a Trash of its own. Nil is
	// the user's (internal/trash), which a test may not use.
	Trash func(path string) (string, error)
	// HomeLook is how often the daemon looks whether its home is still there, for a test that
	// deletes it: zero is homeLookEvery (homewatch.go).
	HomeLook time.Duration
}

// Run starts the daemon and blocks until ctx is cancelled or the process receives
// SIGINT or SIGTERM, then shuts down gracefully. It returns ErrAlreadyRunning if
// another daemon owns the same config home.
func Run(ctx context.Context, opts Options) (retErr error) {
	if opts.Stderr == nil {
		opts.Stderr = os.Stderr
	}
	p := opts.Paths
	if err := p.Ensure(); err != nil {
		return err
	}
	lock, waited, err := acquireLock(ctx, p.Lock(), p.Socket(), opts.LockWait, opts.LockBusy)
	if err != nil {
		return err
	}
	defer func() { _ = lock.release() }()
	// The home and the lock as the daemon started with them, to end it when they are gone.
	home, err := newHomeWatch(p.Home(), lock.f, opts.HomeLook)
	if err != nil {
		return err
	}
	// A daemon that runs is started: what daemon.stop left for the clients goes.
	if err := os.Remove(p.Stopped()); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("daemon: %w", err)
	}

	log, logLevel, logFile, err := newLogger(p.DaemonLog(), opts.Dev, opts.Stderr)
	if err != nil {
		return err
	}
	defer func() { _ = logFile.Close() }()
	if waited.busy {
		log.Info("the previous daemon was still shutting down; waited for its lock",
			"pid", waited.holder, "waited", waited.waited.Round(time.Millisecond).String())
	}
	// Runs after every other deferred close (the stores, the plugins), so the line
	// says when the daemon really let go, and how long closing took.
	var started, stopping time.Time
	defer func() {
		switch {
		case !stopping.IsZero():
			log.Info("daemon stopped", "uptime", time.Since(started).Round(time.Millisecond).String(),
				"shutdown", time.Since(stopping).Round(time.Millisecond).String())
		case retErr != nil:
			// In the log file too: an auto-started daemon's stderr goes nowhere a user
			// looks (db.ErrNewerSchema, say, after reinstalling an older build), and
			// client.Connect reports this line when the daemon it started exits.
			log.Error("daemon cannot start", "err", retErr)
		}
	}()

	// Before any store starts a process: children must not inherit an enclosing
	// Claude Code session's variables, or another daemon's endpoint, and they find
	// the CLI on PATH.
	scrubClaudeEnv(log)
	scrubEndpointEnv(log)
	addCLIToPath(log)

	ctx, stop := signal.NotifyContext(ctx, os.Interrupt, syscall.SIGTERM)
	defer stop()
	// app.restart shuts down exactly like SIGTERM; the next client auto-starts the binary
	// installed by then. daemon.stop too, and leaves a mark that no client starts it again.
	ctx, restart := context.WithCancelCause(ctx)
	defer restart(nil)

	// Before any store opens, and so before any thread can start: what a daemon that died
	// left running stops first, its Claude above all, which works on in the thread the
	// next message (or restart wake) resumes.
	children := childproc.NewLedger(p.Children(), log.With("component", "children"))
	children.StopLeft(ctx)

	// The loopback listener and its tokens exist before the stores: every Claude
	// thread gets the listener and a token of its own in its environment (threadEnv), so
	// the CLI inside a thread reaches this daemon over TCP. Sandboxed threads cannot use
	// the Unix socket. This token is the window's: the host reads it from its file.
	token, err := newToken()
	if err != nil {
		return err
	}
	// The pages listener binds first, so its last port cannot have gone to the API.
	pagesLn, err := listenPages(log, p.PagesPort())
	if err != nil {
		return err
	}
	defer func() { _ = pagesLn.Close() }()
	pagesPort := pagesLn.Addr().(*net.TCPAddr).Port
	tcpLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return fmt.Errorf("listen loopback: %w", err)
	}
	defer func() { _ = tcpLn.Close() }() // no-op once the server has shut it down
	port := tcpLn.Addr().(*net.TCPAddr).Port

	// The GUI clients of EventService.Watch write the daemon's presence (internal/presence):
	// whether a window is visible paces the GitHub poll, whether one is visible and key
	// decides whether an open thread view counts as seen. The stores subscribe below, before
	// any server starts, so before any stream can join.
	pres := presence.New()
	clients := api.NewClients(pres)
	// What each window's sidebar draws, for thread.next; a window that goes takes its own.
	orders := sidebar.New(clients)
	defer clients.OnChange(orders.Prune)()
	// The save dialogs of file.write --save-as and the app's dialogs that a call with ask or pick
	// opens, in the window in front, each until the user answers; a window that goes ends its own.
	dialogs := windowdialog.New[string](clients, command.SaveDialogWords)
	defer clients.OnChange(dialogs.Prune)()
	appDialogs := windowdialog.New[command.DialogAnswer](clients, command.DialogWords)
	defer clients.OnChange(appDialogs.Prune)()
	// The plugins' questions wait for a window, and go back in line when theirs goes.
	questions := command.NewQuestions(clients)
	defer clients.OnChange(questions.Changed)()
	// The threads' tokens, and the scoped ones (agent search's runs), which the loopback
	// listener accepts beside token.
	caps := capability.NewRegistry(nil)
	github := opts.GitHub
	if github == nil && tryGitHub != nil {
		github = tryGitHub(p)
	}
	trash := opts.Trash
	if trash == nil && tryTrash != nil {
		trash = tryTrash(p)
	}
	st, err := openStores(ctx, log, p, children, loopbackURL(port), caps, pres, github, trash)
	if err != nil {
		return err
	}
	defer func() { _ = st.close() }() // after the servers have shut down
	// The layout lays panes out in the pane area of a visible window when one reported it.
	st.layout.SetWindowVisible(clients.Visible)
	pres.Subscribe(func(from, to presence.State) {
		if from.Kind != to.Kind {
			st.gh.PresenceChanged(from.Kind, to.Kind)
		}
	})
	pres.Subscribe(func(from, to presence.State) {
		if from.Attended != to.Attended {
			st.thread.AttendedChanged(to.Attended)
		}
	})
	// Whether the Mac is online, as macOS says (app.status). What goes on by itself and needs
	// the network waits while it is offline, and goes on when it is back: GitHub's polling, the
	// projects' fetches, the update check and the registries that ride it. What the user asks
	// for is always tried. A state macOS has not given yet counts as online.
	network := netpath.Start()
	defer network.Close()
	online := func() bool { return network.State() != netpath.Offline }
	defer network.Changed(func() {
		on := online()
		st.gh.SetOnline(on)
		st.project.SetOnline(on)
		st.update.SetOnline(on)
	})()

	started = time.Now()
	events := st.bus
	projectAPI := api.NewProject(st.project, events).WithGitHub(st.gh, st.cloner).WithNewProjects(st.newProjects, st.gh).WithStacked(st.gh).
		WithCleanupHold(func(w project.Worktree) string {
			return cleanupHold(w.Path, checkoutThreads(st.thread.Snapshot(), st.thread.CheckoutsOf), st.terminal.List(context.Background()))
		}).
		// Not worktree.delete's: removing one that an undo holds is the user's decision.
		WithCleanupKept(func(w project.Worktree) string { return st.holds.why(w.Path) }).
		WithCleanupAbandoned(abandonedBy(st.thread), beforeRemoval(log, st.thread.RememberHead)).
		WithWorktreeRemoved(st.thread.RememberHead).
		WithBaseFromOrigin(baseFromOrigin(st.settings)).
		WithRemoval(&projectRemoval{
			log: log, projects: st.project, actions: st.action, workspaces: st.workspace, cleanNow: st.archived.unregistering,
			holders:   st.archived.holders,
			removing:  beforeRemoval(log, st.thread.RememberHead),
			terminals: func() []terminal.Terminal { return st.terminal.List(context.Background()) },
			deletes:   st.newProjects,
			held:      st.held,
		})
	// Before anything can locate a project; a move stored before a stop follows now.
	if err := st.project.FollowMoves(ctx, folderMoved(log, st.thread, st.layout)); err != nil {
		log.Warn("follow the moves stored before a stop", "err", err)
	}
	terminalAPI := api.NewTerminal(st.terminal)
	// A page's cf.fetch: never to the daemon's own listeners.
	pageFetch := proxyfetch.New(proxyfetch.Options{UserAgent: "code-foundry/" + opts.Version.Version, OwnPorts: []int{port, pagesPort},
		Log: log.With("component", "page-fetch")})
	defer pageFetch.Close()
	// The file viewer also reads the temp folders, where agents write; nothing else does.
	tempRoots := fsx.TempRoots(st.home)
	// What pages read, and what a page or a thread attaches by path.
	pageFiles := preview.PageFiles(st.home, p, tempRoots)
	// What of those the user showed to a plugin's view of one File tab all the same.
	shown := openFileGrants(ctx, st.home, p, tempRoots, pageFiles, st.layout, st.settings, events, log.With("store", "filegrant"))
	threadAPI := api.NewThread(st.thread, events).WithFiles(pageFiles)
	gitopsAPI := api.NewGitOps(st.gitops, st.prs, st.desktop)
	ghAPI := api.NewGh(st.gh)
	settingsAPI := api.NewSettings(st.settings).WithBackdrops(st.backdrops)
	updateAPI := api.NewUpdate(st.update, events)
	workspaceAPI := api.NewWorkspace(st.workspace)
	actionAPI := api.NewAction(st.action)
	dictationAPI := api.NewDictation(st.dictation, events)
	searchAPI := api.NewSearch(st.search)
	key, err := pagesKey(log, p.PagesKey())
	if err != nil {
		return err
	}
	grants := preview.NewGrants(preview.NewFloor(st.home, p).WithTemp(tempRoots)).WithKey(key)
	// The GUI's active theme, published for pages the model writes (GET /cf/v1/theme.css),
	// and its contrast reports on the user's themes (theme save, theme list).
	liveTheme, themeReports := theme.NewLive(), theme.NewReports()
	// Shots of plugin surfaces (plugin check --shot): the app's host draws them.
	shots := shot.New()
	// Terminals answer color queries from the theme; dark until the GUI publishes one.
	st.terminal.SetColors(ctx, terminalColors(theme.DefaultFrame(theme.SchemeDark)))
	// Who owns each page, the user's answers for pages no thread owns and every page's
	// storage. The preview's floor is theirs too:
	// a file the preview refuses never gets an owner or an answer.
	pages, err := page.New(ctx, page.Options{
		Services:    pageFetch,
		Credentials: pluginSecrets(p, pluginKeychainService(p)+"-artifact"), CredentialMaxBytes: plugin.MaxSecretBytes,
		DB: st.db, Home: st.home, PagesRoot: p.Artifacts(), StorageRoot: p.PageFileStorage(), Guarded: grants.Guarded,
		ThreadExists: func(id string) bool { _, ok := st.thread.Snapshot().Thread(id); return ok },
		Log:          log.With("store", "page"), Bus: events,
	})
	if err != nil {
		return err
	}
	st.thread.SetPageRecorder(pages)
	grants.WithVerifiedHTML(func(ctx context.Context, path, id string) ([]byte, error) {
		access, html, err := pages.OpenArtifact(ctx, path, id)
		if err != nil {
			return nil, err
		}
		// SDK documents must use the isolated package renderer. They never
		// acquire a preview origin or neighboring files by changing a URL.
		if !access.DirectPreview || access.Path != path {
			return nil, page.ErrUnverifiedArtifact
		}
		return html, nil
	})
	filesystemAPI := api.NewFilesystem(st.home, st.project, grants).WithFileIndex(st.files).WithTemp(tempRoots).WithPagesPort(pagesPort).
		WithIncludeIgnored(includeIgnored(st.settings)).WithRipgrep(st.ripgrep).WithPages(pages).WithWritten(st.project.FileWritten)
	commands := command.NewRegistry()
	commands.SetLogger(log)
	requests, err := openRequests(ctx, log, st, commands, caps.ThreadToken, p.Output())
	if err != nil {
		return err
	}
	defer requests.Close()
	facts := pluginFacts{thread: st.thread, project: st.project, workspace: st.workspace, gh: st.gh}
	// Plugins start once every command is registered (below), so a starting plugin's
	// host/invoke finds them; they stop before the stores close (defers run in reverse),
	// so a last host/invoke still has a registry and stores behind it.
	pluginEmitter := command.BusEmitter{Bus: events, CountWindows: clients.Windows}
	// The intents of the app's commands and pages' questions: a window that was away when its
	// dialog closed is told again when it comes back, as a resumed stream replays no intent.
	emitter, stopMissed := api.NewMissedCloses(clients, pluginEmitter)
	defer stopMissed()
	artifacts, err := openArtifacts(ctx, log, p, st, pageFiles, pages, events)
	if err != nil {
		return err
	}
	openedByUser := func(ctx context.Context, threadID, path string) {
		artifacts.Opened(ctx, threadID, path, artifact.ByUser)
	}
	pageLinks := preview.NewPageLinks(pageFiles, "http://"+tcpLn.Addr().String(), log.With("component", "page-files"))
	healthAPI := api.NewHealth(started, opts.Version, skills.WelcomePath(p.Artifacts()))
	notificationAPI, skillAPI := api.NewNotification(st.notification), api.NewSkill(st.skills)
	var pluginReads pageop.Plugins // set below: the plugin store takes the providers that read it
	pageReads, err := pageProviders(events, ghAPI, st.project, pageFiles, pageLinks, filesystemAPI, st.thread, threadAPI, projectAPI, workspaceAPI, st.desktop, facts, appServices{
		settings: settingsAPI, update: updateAPI, notification: notificationAPI, skill: skillAPI, health: healthAPI, themes: st.themes, reports: themeReports,
		appSkills: p.Claude(),
		process: &pageop.AppProcess{
			PID: os.Getpid(), Started: started, Home: p.Home(), Socket: p.Socket(),
			Presence: pres.Current, Windows: clients.Windows, WindowsChanged: clients.OnChange,
			Network: network,
		},
		plugins:  func() pageop.Plugins { return pluginReads },
		commands: commands,
	}, ownData{ember: st.ember, memory: st.memory, search: st.search, dictation: st.dictation, artifacts: artifacts, workspaces: st.workspace, actions: st.action, terminals: st.terminal, holds: cleanupHolders(st.thread, st.terminal), kept: st.holds.look, operations: st.operations, requests: requests, unsaved: st.unsaved, undos: st.undo})
	if err != nil {
		return fmt.Errorf("plugins: %w", err)
	}
	plugins, err := plugin.New(plugin.Options{
		CaughtUp: st.layoutGlue.caughtUp,
		Services: pageFetch,
		Bundled:  packages.Bundled,
		Dir:      p.Plugins(), DataDir: p.PluginData(), LogDir: p.PluginLogs(), Children: children,
		DB: st.db, Commands: settingsCommandHost{Registry: commands, settings: st.settings}, Bus: events, Log: log.With("component", "plugins"),
		Home: st.home, HostVersion: opts.Version.Version,
		Providers: pageReads, FileRefused: pageFiles.Refused, FileGrants: shown, WriteRefused: grants.KeptFromThreads,
		Facts: facts, Emitter: pluginEmitter, Tabs: pluginTabs{layout: st.layout, opened: openedByUser}, TabOf: pluginTabs{layout: st.layout}.tab,
		Companions: &pluginCompanions{emitter: pluginEmitter, layout: st.layout, terminals: st.terminal, threads: st.thread.Snapshot},
		// Wake sources: the thread store keeps the subscriptions (plugin_wakes.go).
		Wakes: pluginWakeSink{threads: st.thread},
		// Their notifications are the bell's, under source = the plugin's name
		// (plugin_notifications.go).
		Notifications: pluginNotifications{store: st.notification},
		Threads:       pluginThreads{threads: st.thread, settings: st.settings}, Terminals: pluginTerminals{terminals: st.terminal},
		Registry: pluginRegistryClient(p, st.settings.Settings(), log.With("component", "plugin-registry")),
		Secrets:  pluginSecrets(p, pluginKeychainService(p)),
		// The enabled plugins' skills go beside the daemon's own (skills.go).
		SkillsDir: filepath.Join(p.Claude(), skills.SkillsDir), SkillChoices: p.PluginSkills(),
		SkillsChanged: st.thread.PluginSkillsChanged,
		TurnedOff:     st.settings.ForgetPluginViews,
		UserRan:       questions.UserRan,
	})
	if err != nil {
		return err
	}
	defer func() { _ = plugins.Close() }()
	shown.plugins.Store(plugins)
	// A command of a plugin that does not run says what the plugin needs (plugin/absent.go).
	commands.SetAbsences(plugins)
	dataAPI := api.NewData(plugins)
	if opts.Reads != nil {
		opts.Reads(plugins)
	}
	pluginAPI := api.NewPlugin(plugins).WithSurfaces(plugins).WithFetch(pageFetch).WithShots(shots).WithDirs(p.Plugins(), p.PluginData())
	pluginReads = pageop.Plugins{PluginService: pluginAPI, Store: plugins}
	// Every claude spawn gets the plugins' session environments (plugin_hooks.go), and
	// so does every new shell, without the add-dirs (plugin_env.go).
	st.thread.SetSpawnExtras(pluginSpawnExtras(plugins))
	// Subscriptions to the plugins' wake sources resolve their args with the plugin store
	// and tell the plugins as they come and go (plugin_wakes.go).
	st.thread.SetPluginWakes(threadPluginWakes{plugins: plugins})
	st.terminal.SetSpawnExtras(pluginShellExtras(plugins, st.thread))
	eventsAPI := api.NewEvents(api.EventsDeps{Bus: events, Project: st.project, Terminal: st.terminal, Thread: st.thread, Gh: st.gh, Operations: st.operations, Settings: st.settings, Update: st.update, Workspace: st.workspace, Action: st.action, Plugin: plugins, Skill: st.skills, Memory: st.memory, Themes: st.themes, Search: st.search, Layout: st.layout, Notification: st.notification, Pages: pages, Undos: st.undo, UndoLog: log.With("store", "undo"), Done: ctx.Done(), Clients: clients, Sidebar: orders,
		Standing: []api.Standing{command.HeldIntents(st.staged)}})
	// page.check renders a page in the app's hidden shot window.
	pageAPI := api.NewPage(pages, st.home, pageFetch).WithPlugins(pluginAPI).WithChecks(shots).WithResources(plugins).WithArtifactActions(plugins, liveThread(st.thread)).
		WithWindows(clients.Kept, emitter)
	// A page's question ends with the window that shows it, when it does not come back (Clients.Kept).
	defer clients.OnChange(pageAPI.PruneQuestions)()
	pluginAPI.WithPages(pageAPI)
	if err := all.Register(commands, all.Deps{
		Sidebar:     orders,
		SaveDialogs: dialogs,
		Dialogs:     appDialogs,
		Questions:   questions,
		Daemon: command.DaemonInfo{
			PID: os.Getpid(), Version: opts.Version, Started: started, Home: p.Home(), Socket: p.Socket(),
		},
		Emitter: emitter,
		// The same presence the thread store's Options.Attended reads (openStores).
		Presence: command.PresenceDeps{Viewed: st.thread.Viewed},
		Terminal: terminalAPI,
		IsShellTerminal: func(id string) bool {
			t, err := st.terminal.Get(context.Background(), id)
			return err == nil && termlabel.IsPanel(t.Labels)
		},
		AwaitTerminalOutput: func(ctx context.Context, id string) error {
			return terminal.AwaitOutput(ctx, st.terminal, id, promptSettle)
		},
		TerminalBracketedPaste: st.terminal.BracketedPaste,
		TerminalAtPrompt:       st.terminal.AtPrompt,
		Project:                projectAPI,
		Clone:                  projectAPI.CloneRef,
		NewProjects: command.NewProjectDeps{
			Backend:  projectAPI,
			Removals: projectAPI,
			HasOrigin: func(c command.Context) bool {
				r, ok := st.project.Snapshot().Owner(c.ActiveProjectID, c.ActiveWorktreePath)
				return ok && slices.Contains(r.Remotes, "origin")
			},
			Deletable: func(c command.Context) bool {
				r, ok := st.project.Snapshot().Owner(c.ActiveProjectID, c.ActiveWorktreePath)
				return ok && st.newProjects.Deletable(r.Path)
			},
			Folder: func(_ context.Context, id string) string {
				r, ok := st.project.Snapshot().Owner(id, "")
				if !ok {
					return ""
				}
				return r.Path
			},
		},
		// Resolved like GitHubSlug and LocalOnly (the longest worktree containing the path),
		// so a git or pr command run from a subdirectory of a non-git project says it is not
		// a git repository rather than that it has no remote or is not on GitHub.
		NotGit: func(c command.Context) bool {
			r, ok := st.gitops.ProjectFor(c.ActiveProjectID, c.ActiveWorktreePath)
			return ok && !r.Git
		},
		Thread: threadAPI,
		GitOps: command.GitOpsDeps{
			Backend:    gitopsAPI,
			GitHubSlug: func(c command.Context) string { return st.gitops.GitHubSlug(c.ActiveProjectID, c.ActiveWorktreePath) },
			LocalOnly:  func(c command.Context) bool { return st.gitops.LocalOnly(c.ActiveProjectID, c.ActiveWorktreePath) },
			// The same resolver, by path alone: the CLI sends its working directory, and one
			// no registered worktree contains is outside every project, whatever it holds.
			Outside: func(c command.Context) bool {
				if c.ActiveWorktreePath == "" {
					return false
				}
				_, ok := st.gitops.ProjectFor("", c.ActiveWorktreePath)
				return !ok
			},
		},
		Gh:                 ghAPI,
		Files:              filesystemAPI,
		FileEdits:          filesystemAPI,
		FileWrites:         filesystemAPI,
		FileShows:          shower{shown.Store},
		Unsaved:            st.unsaved,
		Composer:           st.staged,
		FileExports:        filesystemAPI,
		FileDiffs:          projectAPI,
		Settings:           settingsAPI,
		Backdrops:          settingsAPI,
		Update:             updateAPI,
		Requests:           requests,
		Undos:              st.undo,
		UndoLines:          st.thread,
		Workspace:          workspaceAPI,
		Action:             actionAPI,
		Plugin:             pluginAPI,
		PluginSurface:      pluginAPI,
		Data:               dataAPI,
		PluginRegistry:     pluginAPI,
		PullRequests:       ghAPI,
		PullRequestRecords: ghAPI,
		Skills:             st.skills,
		Ember:              st.ember,
		Dictation:          dictationAPI,
		DictationStatus:    dictationAPI.Status,
		Search:             searchAPI,
		SearchWait:         searchAPI.Wait,
		Memory:             st.memory,
		Notification:       st.notification,
		Themes:             st.themes,
		ThemeReports:       themeReports,
		ThemeShowing: func() (string, bool) {
			f, ok := liveTheme.Current()
			return f.Scheme, ok
		},
		Layout:             st.layout,
		LayoutWhole:        api.LayoutMessage(st.layout),
		Pages:              pages,
		Artifacts:          artifacts,
		Attach:             threadAPI,
		PageCheck:          pageAPI,
		PagesRoot:          p.Artifacts(),
		PageInBrowser:      pageInBrowser(filesystemAPI, st.desktop),
		PageExport:         pageExporter(filesystemAPI, pagesHandler(newPageRoutes(grants, liveTheme, log), grantHost(grants, liveTheme, log))),
		TakesSelfContained: pages.TakesSelfContained,
		PageShown: func(ctx context.Context, id, path string) {
			if err := pages.Record(ctx, id, path, page.Shown); err != nil {
				log.Debug("a page's owner not recorded", "thread", id, "path", path, "err", err)
			}
		},
		// plugin new pins the SDK as the plugin skill does (skills.go), and writes nothing in the
		// config home but its checkouts and artifacts: a thread may have chosen the folder.
		PluginScaffolder: pluginscaffold.Scaffolder{
			Home: st.home, Refused: grants.KeptFromThreads, Pin: skills.SDKPin(opts.Version.Commit, opts.Version.PluginSDKTag), Go: pluginscaffold.ShellGo,
		},
		Restart: func() {
			// A restart comes back: daemon.stopped, left while this daemon ran (a daemon.stop
			// that found it not answering), would keep the window's relaunch and every client
			// from starting the next one (client.Connect).
			if err := os.Remove(p.Stopped()); err != nil && !errors.Is(err, fs.ErrNotExist) {
				log.Warn("app.restart: daemon.stopped stays; the next daemon starts with daemon start", "err", err)
			}
			// Let the command's response reach the caller first.
			time.AfterFunc(restartDelay, func() { restart(errRestartRequested) })
		},
		Stop: func() error {
			// No client starts it again by itself, the window's neither (client.Connect). Not
			// client.MarkStopped: the client's tests run this daemon.
			if err := os.WriteFile(p.Stopped(), []byte("stopped with daemon.stop\n"), 0o600); err != nil {
				return fmt.Errorf("daemon stop: %w", err)
			}
			time.AfterFunc(restartDelay, func() { restart(errStopRequested) })
			return nil
		},
		OpenWindow: func() (string, error) {
			bin, _, err := appwindow.Start()
			return bin, err
		},
	}); err != nil {
		return fmt.Errorf("register commands: %w", err)
	}
	applySettings(st.settings, commands, logLevel, opts.Dev)
	// What a crash left half done is settled before anybody can take an undo (undo.go).
	st.undo.SetRules(commands.UndoRules())
	defer startUndoFollow(ctx, log.With("store", "undo"), events, st.undo, st.thread)()
	st.undo.Settle(ctx)
	sweepHeld(ctx, log.With("store", "held"), st.undo, st.held)
	defer startUndoSweep(ctx, st.undo)()
	if err := plugins.Start(ctx); err != nil {
		log.Error("plugins did not start", "err", err)
	}
	// What is put in the plugins folder, or taken out, is seen without a rescan being asked for.
	plugins.WatchFolder(ctx)
	applyPluginRegistries(st.settings, plugins)
	defer startPluginUpdateChecks(ctx, log.With("component", "plugins"), events, st.update, online, plugins)()
	defer startSkills(ctx, log.With("store", "skill"), events, st.update, online, st.skills)()
	defer startSkillSetupExits(ctx, log.With("store", "skill"), st.terminal, st.skills)()
	defer startPluginContexts(ctx, events, plugins)()
	defer startPluginEnvWatch(ctx, events, st.thread)()
	defer startPluginChecks(ctx, events, plugins)()
	defer startPluginTerminalExits(ctx, log.With("component", "plugins"), st.terminal, plugins)()
	// A plugin that failed for good or that the daemon turned off has a card in the bell
	// until it runs again (plugin_health.go).
	defer startPluginHealth(ctx, log.With("component", "plugins"), events, st.notification, plugins.Snapshot, nil)()
	// Idle threads saved for later and saved ones archived, each after the user's setting
	// (auto_tidy.go); off by default.
	defer startAutoTidy(ctx, autoTidyOptions{
		Log: log.With("component", "auto-tidy"), Threads: st.thread, Notes: st.notification,
		Settings: func() tidySettings {
			t := st.settings.Settings().Threads
			return tidySettings{SaveAfter: t.AutoSaveAfter, ArchiveAfter: t.AutoArchiveAfter}
		},
		Day: devTidyDay(log, opts.Dev),
	})()
	commandAPI := api.NewCommand(commands).WithData(plugins).WithPageReads(pageAPI)
	installSkills(ctx, log.With("component", "skills"), p.Claude(), p.Artifacts(), opts.Version, commandAPI, settingsAPI, st.settings)
	// The install carried the plugins' skills over; one whose name a skill of this build
	// takes now is reported on its plugin.
	plugins.SyncSkills()
	placeWelcome(ctx, log.With("component", "skills"), p.Artifacts(), pages)
	routes := []api.Route{
		healthAPI.Route(),
		commandAPI.Route(),
		api.NewUI(events, liveTheme).WithShots(shots).WithThemePublished(publishTerminalColors(st.terminal)).Route(),
		terminalAPI.Route(),
		threadAPI.Route(),
		projectAPI.Route(),
		ghAPI.Route(),
		pluginAPI.Route(),
		api.NewEmber(st.ember, events).Route(),
		dictationAPI.Route(),
		filesystemAPI.Route(),
		pageAPI.Route(),
		api.NewPageData(pageAPI, pluginAPI).Route(),
		api.NewLayout(st.layout).WithOpened(openedByUser).WithShown(shown.opened).Route(),
		eventsAPI.Route(),
	}
	mux := http.NewServeMux()
	for _, r := range routes {
		mux.Handle(r.Path, r.Handler)
	}

	// What waited for the user when the daemon stopped is there again before anybody can look.
	requests.Restore(ctx)

	// We hold the lock, so any socket file left behind is from a dead daemon.
	if err := os.Remove(p.Socket()); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("remove stale socket: %w", err)
	}
	unixLn, err := net.Listen("unix", p.Socket())
	if err != nil {
		return fmt.Errorf("listen %s: %w", p.Socket(), err)
	}
	// The home dir is 0700 already; tighten the socket itself too.
	if err := os.Chmod(p.Socket(), 0o600); err != nil {
		_ = unixLn.Close()
		return fmt.Errorf("chmod socket: %w", err)
	}

	// The socket file too goes with removeRuntimeFiles, not with the listener, which would
	// remove whatever is at its path.
	unixLn.(*net.UnixListener).SetUnlinkOnClose(false)
	defer func() {
		// Not in a home that is gone or another folder now: what is at these paths is nothing,
		// or another daemon's, which would not answer without them.
		if state, _ := home.check(); state != homeLost {
			removeRuntimeFiles(log, p)
		}
	}()
	if err := writeFileAtomic(p.Token(), []byte(token+"\n"), 0o600); err != nil {
		_ = unixLn.Close()
		return err
	}
	if err := writeFileAtomic(p.Port(), []byte(strconv.Itoa(port)+"\n"), 0o600); err != nil {
		_ = unixLn.Close()
		return err
	}
	if err := writeFileAtomic(p.PagesPort(), []byte(strconv.Itoa(pagesPort)+"\n"), 0o600); err != nil {
		_ = unixLn.Close()
		return err
	}

	// Request contexts derive from reqCtx, cancelled before Shutdown, so long-lived
	// server streams (Watch, Attach) return instead of holding shutdown for its timeout.
	reqCtx, cancelRequests := context.WithCancel(ctx)
	defer cancelRequests()
	unixSrv := newServer(reqCtx, log, "unix", logRequests(log, "unix", nameThread(caps, mux)))
	unixSrv.ConnContext = peerContext(kernel{}, func(id string) bool {
		_, err := st.thread.Get(ctx, id)
		return err == nil
	})
	pageRoutes := newPageRoutes(grants, liveTheme, log)
	tunnel := newTunnel(log.With("component", "wstunnel"), token, caps, pagesPort, opts.DevOrigins, mux)
	tcpSrv := newServer(reqCtx, log, "loopback", logRequests(log, "loopback",
		loopbackHost(port, withMedia(preview.MediaHandler(grants, log.With("component", "media")), pageLinks,
			loopbackHandler(token, caps, slices.Collect(maps.Keys(pageRoutes)), pagesPort, opts.DevOrigins, mux, tunnel)))))
	pagesSrv := newServer(reqCtx, log, "pages", logRequests(log, "pages", pagesHost(pagesPort, pagesHandler(pageRoutes, grantHost(grants, liveTheme, log)))))

	errc := make(chan error, 3)
	go func() { errc <- serve(unixSrv, unixLn) }()
	go func() { errc <- serve(tcpSrv, tcpLn) }()
	go func() { errc <- serve(pagesSrv, pagesLn) }()

	log.Info("daemon started",
		"pid", os.Getpid(), "version", opts.Version.Version, "commit", opts.Version.Commit,
		"socket", p.Socket(), "port", port, "pages_port", pagesPort, "home", p.Home(), "dev_origins", opts.DevOrigins)
	// Up: the wakes the last stop owes its orchestrators (interrupted children, a
	// restart notice) can start their threads now.
	st.thread.DeliverRestartWakes()
	requests.Deliver()
	// A home deleted under the daemon ends it, the normal way (homewatch.go).
	go watchHome(ctx, home, restart)

	var runErr error
	select {
	case <-ctx.Done():
		log.Info("shutting down", "cause", context.Cause(ctx))
	case runErr = <-errc:
		log.Error("listener failed, shutting down", "err", runErr)
	}

	stopping = time.Now()
	cancelRequests()
	shutdownCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), shutdownTimeout)
	defer cancel()
	for _, s := range []*http.Server{unixSrv, tcpSrv, pagesSrv} {
		if err := s.Shutdown(shutdownCtx); err != nil {
			log.Warn("graceful shutdown incomplete", "err", err)
			_ = s.Close()
		}
	}
	// Shutdown does not wait for hijacked connections, and a tunnel's handler reads the stores.
	if err := tunnel.Drain(shutdownCtx); err != nil {
		log.Warn("graceful shutdown incomplete", "err", err)
	}
	log.Info("listeners closed, closing stores")
	return runErr
}

func newServer(ctx context.Context, log *slog.Logger, name string, h http.Handler) *http.Server {
	var protocols http.Protocols
	protocols.SetHTTP1(true)
	protocols.SetUnencryptedHTTP2(true)
	return &http.Server{
		BaseContext:       func(net.Listener) context.Context { return ctx },
		Handler:           h,
		Protocols:         &protocols,
		ReadHeaderTimeout: 10 * time.Second,
		ErrorLog:          slog.NewLogLogger(log.With("listener", name).Handler(), slog.LevelWarn),
	}
}

func serve(s *http.Server, ln net.Listener) error {
	if err := s.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return fmt.Errorf("serve %s: %w", ln.Addr(), err)
	}
	return nil
}

// removeRuntimeFiles removes what only a running daemon means. pages.port stays: it is
// the port the next start tries first (pages.go), and nothing reads it to connect.
func removeRuntimeFiles(log *slog.Logger, p paths.Paths) {
	for _, f := range []string{p.Port(), p.Token(), p.Socket()} {
		if err := os.Remove(f); err != nil && !errors.Is(err, os.ErrNotExist) {
			log.Warn("remove runtime file", "path", f, "err", err)
		}
	}
}

// pluginKeychainService is the Keychain service of this config home's plugin secrets:
// the plain one for ~/.code-foundry, a per-home one for any other CODE_FOUNDRY_HOME.
func pluginKeychainService(p paths.Paths) string {
	def := ""
	if u, err := os.UserHomeDir(); err == nil {
		def = filepath.Join(u, paths.DirName)
	}
	return plugin.KeychainServiceFor(p.Home(), def)
}

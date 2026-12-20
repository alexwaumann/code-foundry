// Package desktop hands folders, files and URLs to other apps on this Mac: an editor,
// Finder and the default browser. It also finds the installed editors and their icons.
//
// Launches run on workers of their own (operation.Executor), so nothing the daemon does
// elsewhere, a Git operation above all, keeps one waiting. Each is recorded as an
// operation in the journal every store shares, so a client sees it beside the others.
//
// What may be opened is checked here, whoever asks: a file only under Options.Root, and
// only http(s) URLs.
package desktop

import (
	"context"
	"log/slog"
	"maps"
	"time"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// Launcher opens things in other apps: all a command or another store needs. Each method
// waits for the launch and returns its operation; one that failed to open is an op with
// State Failed, not an error.
type Launcher interface {
	// OpenEditor opens a folder, or one file of it, in the configured editor or o.App.
	OpenEditor(ctx context.Context, o OpenOptions) (operation.Op, error)
	// Reveal selects a folder, or one file of it, in Finder.
	Reveal(ctx context.Context, o OpenOptions) (operation.Op, error)
	// OpenURL opens an http(s) URL in the default browser.
	OpenURL(ctx context.Context, url string) (operation.Op, error)
}

// Store is the desktop store. The daemon's implementation is *Manager; a fake lives in
// desktop/desktoptest.
type Store interface {
	Launcher
	// EditorApps lists the known editors installed as app bundles (cached; refresh
	// detects again).
	EditorApps(ctx context.Context, refresh bool) []EditorApp
	// AppIcons returns the icons of Finder (FinderBundleID) and the detected editors by
	// bundle id, as AppIconSize PNGs read from the installed bundles. An unknown id, or an
	// app whose icon cannot be read, is absent.
	AppIcons(ctx context.Context, bundleIDs []string) map[string][]byte
}

// OpenOptions names what OpenEditor and Reveal open: a folder, or one file.
type OpenOptions struct {
	// Dir is any existing absolute directory: a registered worktree, or a folder no
	// project registers (a workspace's).
	Dir string
	// File is absolute or relative to Dir, and must be under Options.Root; empty opens
	// the folder.
	File string
	// Line is 1-based (OpenEditor only); 0 for none. An editor that takes no line opens
	// the file without it.
	Line int
	// App (OpenEditor only) is the bundle id of a detected editor (EditorApps) to open
	// with (`open -b`) instead of the configured editor; Line is then ignored.
	App string
}

// DefaultTimeouts bound each kind of launch, from start to finish.
var DefaultTimeouts = map[operation.Kind]time.Duration{
	operation.KindOpenEditor: 20 * time.Second,
	operation.KindReveal:     10 * time.Second,
	operation.KindOpenURL:    10 * time.Second,
}

// Projects is the part of the project store desktop reads: which project a folder is in.
type Projects interface {
	Snapshot() *project.Snapshot
}

// Options configures New.
type Options struct {
	// Journal records the launches. Required.
	Journal *operation.Journal
	// Projects names the project and branch of a folder in its operation. May be nil.
	Projects Projects
	Log      *slog.Logger
	// Runner runs processes. Default operation.ExecRunner, keeping the apps it starts.
	Runner operation.Runner
	// Workers bounds launches running at once. Default operation.DefaultWorkers.
	Workers int
	// Timeouts override DefaultTimeouts per kind.
	Timeouts map[operation.Kind]time.Duration
	// Editor returns the editor command setting: shell-style words, optionally with
	// PathPlaceholder; "" means detect (see resolveEditor). Read on every open, so a
	// settings store can feed it live. Nil means "".
	Editor func() string
	// Open is the open(1) executable. Default /usr/bin/open.
	Open string
	// Root bounds the files OpenEditor and Reveal accept: a symlink-resolved directory
	// (fsx.ResolveRoot). Default the home directory (fsx.HomeRoot).
	Root string

	editorEnv *editorEnv // tests
	appEnv    *appEnv    // tests
	iconEnv   *iconEnv   // tests
}

// Manager is the daemon's Store.
type Manager struct {
	opts  Options
	log   *slog.Logger
	exec  *operation.Executor
	apps  editorApps // EditorApps' cache
	icons appIcons   // AppIcons' cache
}

var _ Store = (*Manager)(nil)

// New returns a Manager. Close stops it.
func New(o Options) *Manager {
	if o.Log == nil {
		o.Log = slog.New(slog.DiscardHandler)
	}
	if o.Editor == nil {
		o.Editor = func() string { return "" }
	}
	if o.Open == "" {
		o.Open = "/usr/bin/open"
	}
	if o.Root == "" {
		if r, err := fsx.HomeRoot(); err == nil {
			o.Root = r
		} else {
			o.Log.Warn("no home directory: opening files is refused", "err", err)
		}
	}
	if o.Runner == nil {
		o.Runner = operation.ExecRunner{KeepChildren: true}
	}
	timeouts := maps.Clone(DefaultTimeouts)
	maps.Copy(timeouts, o.Timeouts)
	return &Manager{opts: o, log: o.Log, exec: operation.NewExecutor(operation.ExecutorOptions{
		Journal: o.Journal, Log: o.Log, Runner: o.Runner, Workers: o.Workers, Timeouts: timeouts,
	})}
}

// Close rejects new launches, kills the launchers still running (not the apps they
// opened), and waits for all of them to finish.
func (m *Manager) Close() error {
	m.exec.Close()
	return nil
}

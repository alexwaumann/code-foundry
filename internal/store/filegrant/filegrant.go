// Package filegrant holds the files that the user showed to a plugin's view of a File tab though
// pages may not read them, such as ~/.npmrc (preview.Floor.Showable): one grant for one tab, for
// the view that draws File tabs. The user shows a file by opening it from the window's own
// controls, or with the Show button that the window draws in place of the view; a thread, a page,
// a plugin or the CLI that opens it shows nothing (internal/command file.show).
//
// A grant lets that tab's page alone read that file, by its identity (Grant.Covers), and nothing
// beside it (internal/store/plugin). It ends when the tab closes or goes to another file, when
// another view draws File tabs, and when the view's plugin is turned off, updated or removed. It
// is kept in memory only, so a restarted daemon has none, and the tab asks again.
package filegrant

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

var (
	// ErrNotFound: there is no File tab of that id.
	ErrNotFound = errors.New("no such File tab")
	// ErrNotShowable: nobody may show the tab's file to a page, whoever asks
	// (preview.Floor.Showable).
	ErrNotShowable = errors.New("this file is never shown to a plugin's view")
)

// Options are a Store's dependencies.
type Options struct {
	// Home is the user's home folder, where a File tab's "~/" starts.
	Home   string
	Layout layoutstore.Store
	// Settings are the settings now: Plugins.Views says which surface draws File tabs.
	Settings func() *settings.Snapshot
	// Plugin is the plugin called name, as the plugin store has it now.
	Plugin func(name string) (plugin.Plugin, bool)
	// Refused reports whether pages may not read the file at path (preview.PageFiles).
	Refused func(path string) bool
	// Showable reports whether the user may show it to a view all the same
	// (preview.Floor.Showable).
	Showable func(path string) bool
	Bus      *bus.Bus
	Log      *slog.Logger
}

// Store is the grants. Run ends them as the layout, the settings and the plugins change.
type Store struct {
	opts Options

	mu    sync.Mutex
	byTab map[string]*Grant
}

// New returns a Store with no grants.
func New(opts Options) *Store {
	if opts.Log == nil {
		opts.Log = slog.Default()
	}
	return &Store{opts: opts, byTab: map[string]*Grant{}}
}

// Grant is one file shown in one tab, to the surface that drew File tabs then (kind).
type Grant struct {
	tab, kind, plugin string
	// release is the plugin's package then (releaseOf): another one is an update.
	release string
	// file is the tab's file, absolute, and real is where it led then: the granted file's own name.
	file, real string
	// layoutRev and settingsRev are the revisions the grant was made at: what an event of an
	// earlier one says is no news to it.
	layoutRev, settingsRev uint64
	ended                  atomic.Bool
}

// Covers implements fsx.Grant: path leads to the file that the user showed, which is still a
// file of its own at the name it had. A link put there, or a second name for another file, leads
// to what the user did not show.
func (g *Grant) Covers(path string) bool {
	if g.ended.Load() {
		return false
	}
	named, err := os.Lstat(g.real)
	if err != nil || !named.Mode().IsRegular() || fsx.LinkCount(named) != 1 {
		return false
	}
	fi, err := os.Stat(path)
	return err == nil && os.SameFile(named, fi)
}

// Show lets the surface that draws File tabs read the file of the File tab called tab, which
// the user showed there: file, as the window named it to them. Nothing is granted for a file that
// pages may read, or while the app's own view draws File tabs. ErrNotFound for no File tab, or
// one that shows another file now; ErrNotShowable for a file nobody may show.
func (s *Store) Show(tab, file string) error {
	snap := s.opts.Layout.Snapshot()
	if now, ok := s.fileOf(snap.State, tab); ok && !sameFile(now, file) {
		return fmt.Errorf("%w: the tab shows %s now", ErrNotFound, now)
	}
	return s.ShowIn(snap.State, snap.Rev, tab)
}

// sameFile reports whether a and b are one file: one path, or two that lead to it.
func sameFile(a, b string) bool {
	if a == b {
		return true
	}
	fa, errA := os.Stat(a)
	fb, errB := os.Stat(b)
	return errA == nil && errB == nil && os.SameFile(fa, fb)
}

// ShowIn is Show in the layout st at rev: one that a commit makes, before it is published, so
// that the window never finds its new tab without its grant.
func (s *Store) ShowIn(st *core.State, rev uint64, tab string) error {
	file, ok := s.fileOf(st, tab)
	if !ok {
		return fmt.Errorf("%w: %s", ErrNotFound, tab)
	}
	set := s.opts.Settings()
	kind := set.Settings.Plugins.Views[hostkit.ViewFile]
	name, ok := pluginOf(kind)
	if !ok || !s.opts.Refused(file) {
		return nil
	}
	p, ok := s.opts.Plugin(name)
	if !ok || !p.Enabled {
		return nil
	}
	if !s.opts.Showable(file) {
		return fmt.Errorf("%w: %s", ErrNotShowable, file)
	}
	g := &Grant{tab: tab, kind: kind, plugin: name, release: releaseOf(p), file: file, real: fsx.RealPath(file),
		layoutRev: rev, settingsRev: set.Revision}
	s.mu.Lock()
	defer s.mu.Unlock()
	if old := s.byTab[tab]; old != nil && !old.ended.Load() {
		if old.kind == g.kind && old.release == g.release && old.file == g.file && old.real == g.real {
			// The same grant: what was read under it stays its own.
			old.layoutRev, old.settingsRev = max(old.layoutRev, rev), max(old.settingsRev, set.Revision)
			return nil
		}
		old.ended.Store(true)
	}
	s.byTab[tab] = g
	s.opts.Log.Debug("file shown to a view", "tab", tab, "view", kind)
	return nil
}

// Grant is what the page of the surface kind in the File tab called tab may read of the file at
// path beside what pages may: the grant, while it holds, or nil.
func (s *Store) Grant(tab, kind, path string) fsx.Grant {
	if tab == "" || kind == "" {
		return nil
	}
	s.mu.Lock()
	g := s.byTab[tab]
	s.mu.Unlock()
	if g == nil || g.kind != kind || !s.holds(g) || !g.Covers(path) {
		return nil
	}
	return g
}

// Showable reports whether the user may show the file at path to a view of a File tab, though
// pages may not read it: then the tab shows the Show button in its place.
func (s *Store) Showable(path string) bool { return s.opts.Showable(path) }

// holds checks g against what is now, for a change whose event Run has not had yet, and ends it
// when that is another.
func (s *Store) holds(g *Grant) bool {
	if g.ended.Load() {
		return false
	}
	file, ok := s.fileOf(s.opts.Layout.Snapshot().State, g.tab)
	p, there := s.opts.Plugin(g.plugin)
	if ok && file == g.file && s.opts.Settings().Settings.Plugins.Views[hostkit.ViewFile] == g.kind &&
		there && p.Enabled && releaseOf(p) == g.release {
		return true
	}
	s.end(func(o *Grant) bool { return o == g })
	return false
}

// Run ends grants as what they were made for changes, until ctx ends. An event that its
// subscription dropped ends them all: the user shows the files again.
func (s *Store) Run(ctx context.Context) {
	tabs := bus.Subscribe[layoutstore.Event](s.opts.Bus, 256)
	set := bus.Subscribe[settings.Changed](s.opts.Bus, 64)
	plugins := bus.Subscribe[plugin.Event](s.opts.Bus, 256)
	defer tabs.Close()
	defer set.Close()
	defer plugins.Close()
	all := func(*Grant) bool { return true }
	for {
		select {
		case <-ctx.Done():
			return
		case ev := <-tabs.C():
			if tabs.Missed() {
				s.end(all)
				continue
			}
			s.end(func(g *Grant) bool {
				file, ok := s.fileOf(ev.State, g.tab)
				return ev.Rev > g.layoutRev && (!ok || file != g.file)
			})
		case ev := <-set.C():
			if set.Missed() {
				s.end(all)
				continue
			}
			kind := ev.Snapshot.Settings.Plugins.Views[hostkit.ViewFile]
			s.end(func(g *Grant) bool { return ev.Snapshot.Revision > g.settingsRev && kind != g.kind })
		case ev := <-plugins.C():
			if plugins.Missed() {
				s.end(all)
				continue
			}
			s.end(func(g *Grant) bool { return pluginEnds(ev, g) })
		}
	}
}

// pluginEnds reports whether ev ends g: its plugin was turned off, updated or removed.
func pluginEnds(ev plugin.Event, g *Grant) bool {
	gone := func(p plugin.Plugin, ok bool) bool { return !ok || !p.Enabled || releaseOf(p) != g.release }
	switch e := ev.(type) {
	case plugin.Changed:
		return e.Plugin.Name == g.plugin && gone(e.Plugin, true)
	case plugin.Removed:
		return e.Name == g.plugin
	case *plugin.Snapshot:
		return gone(e.Plugin(g.plugin))
	}
	return false
}

// end ends the grants that match.
func (s *Store) end(match func(*Grant) bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for tab, g := range s.byTab {
		if match(g) {
			g.ended.Store(true)
			delete(s.byTab, tab)
		}
	}
}

// fileOf is the file of the File tab called tab in st, absolute.
func (s *Store) fileOf(st *core.State, tab string) (string, bool) {
	if st == nil {
		return "", false
	}
	_, _, t := st.FindTab(tab)
	if t == nil || t.Kind != "file" {
		return "", false
	}
	p, err := fsx.ResolveReadPath(s.opts.Home, t.Params["base"], t.Params["path"])
	return p, err == nil
}

// pluginOf is the plugin of a surface kind (plugin.SurfaceKind).
func pluginOf(kind string) (string, bool) {
	rest, ok := strings.CutPrefix(kind, "plugin.")
	name, _, ok2 := strings.Cut(rest, ".")
	return name, ok && ok2 && name != ""
}

// releaseOf is what tells one package of a plugin from another: an update is another one.
func releaseOf(p plugin.Plugin) string {
	r := p.Dir + "\x00" + p.Manifest.Version
	if i := p.Installed; i != nil {
		r += "\x00" + i.Version + "\x00" + i.SHA256
	}
	return r
}

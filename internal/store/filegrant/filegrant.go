// Package filegrant holds the files that the user showed to a plugin's view of a File tab though
// pages may not read them, such as ~/.npmrc (preview.Floor.Showable): one grant for one tab, for
// the view that draws File tabs then (plugin.Snapshot.DrawnBy). The user shows a file by opening
// it from the window's own controls, or with the Show button that the window draws in place of
// the view; a thread, a page, a plugin or the CLI that opens it shows nothing (internal/command
// file.show).
//
// A grant lets that tab's page alone read that file, by its identity (grant.covers), and nothing
// beside it (internal/store/plugin). It ends when the tab closes or goes to another file, and when
// something else takes the file's name. It is the view's while the settings choose that view and
// its plugin stays on and the same: once another view is chosen, or the plugin is turned off,
// updated or removed, the view's part of it ends. The built-in view of File tabs, which is the
// app's own, reads what the user showed in its tab whichever view it was shown to, and so keeps a
// file shown when it stands in for another view. What the built-in was shown
// is its alone: another plugin that draws the tab asks again. A grant is kept in memory only, so
// a restarted daemon has none, and the tab asks again.
package filegrant

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"sync"
	"sync/atomic"
	"time"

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
	// ErrNoFile: there is nothing at the tab's path yet, where the user may show a file once there
	// is one (preview.Floor.ShowablePlace).
	ErrNoFile = errors.New("there is no such file")
)

// Options are a Store's dependencies.
type Options struct {
	// Home is the user's home folder, where a File tab's "~/" starts.
	Home   string
	Layout layoutstore.Store
	// Settings are the settings now: Plugins.Views says which surface the user chose for File tabs.
	Settings func() *settings.Snapshot
	// Plugins are the plugins as the plugin store has them now: nil for none yet.
	Plugins func() *plugin.Snapshot
	// Refused reports whether pages may not read the file at path (preview.PageFiles).
	Refused func(path string) bool
	// Showable reports whether the user may show it to a view all the same
	// (preview.Floor.Showable).
	Showable func(path string) bool
	// ShowablePlace reports whether a file at path would be one that the user may show, whatever
	// is there now (preview.Floor.ShowablePlace).
	ShowablePlace func(path string) bool
	// Lapsed is told of a tab whose grant the store ended because something else took its file's name,
	// such as a link to another file: the views open in that tab are refused from then on, and
	// the window asks the user again (plugin.Manager.ReattachTab). Nil tells nobody.
	Lapsed func(tab string)
	// Every is how often the store looks at the names of the shown files whose tabs are on
	// screen (Store.Watch), and only while there is one (default time.Second).
	Every time.Duration
	Bus   *bus.Bus
	Log   *slog.Logger
}

// Store is the grants. Once started, it ends them as the layout, the settings, the plugins and the
// files change.
type Store struct {
	opts Options

	mu    sync.Mutex
	byTab map[string]*grant
	// watched counts the views on screen of each tab (Watch).
	watched map[string]int
	// changed tells run that a grant was made or a tab came on screen or went: it may have
	// names to look at now, or none.
	changed chan struct{}
}

// New returns a Store with no grants.
func New(opts Options) *Store {
	if opts.Log == nil {
		opts.Log = slog.Default()
	}
	if opts.Every <= 0 {
		opts.Every = time.Second
	}
	return &Store{opts: opts, byTab: map[string]*grant{}, watched: map[string]int{}, changed: make(chan struct{}, 1)}
}

// Watch says that the window shows a view of the File tab called tab, until stop: the name of
// a file shown there is looked at while it does (Options.Lapsed). A tab that comes back on
// screen opens its view again, which the grant is checked for then.
func (s *Store) Watch(tab string) (stop func()) {
	s.mu.Lock()
	s.watched[tab]++
	s.mu.Unlock()
	s.poke()
	var once sync.Once
	return func() {
		once.Do(func() {
			s.mu.Lock()
			if s.watched[tab]--; s.watched[tab] <= 0 {
				delete(s.watched, tab)
			}
			s.mu.Unlock()
			s.poke()
		})
	}
}

// poke tells run that what it looks at may have changed.
func (s *Store) poke() {
	select {
	case s.changed <- struct{}{}:
	default:
	}
}

// onScreen reports whether a tab with a grant is on screen: whether there are names to look at.
func (s *Store) onScreen() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for tab := range s.byTab {
		if s.watched[tab] > 0 {
			return true
		}
	}
	return false
}

// grant is one file shown in one tab, to the surface that drew File tabs then (kind).
type grant struct {
	tab, kind, plugin string
	// builtIn: kind is the built-in view of File tabs, whose part of a grant ends with the tab's.
	builtIn bool
	// release is the plugin's package then (releaseOf): another one is an update.
	release string
	// file is the tab's file, absolute, and real is where it led then: the granted file's own name.
	file, real string
	// layoutRev is the layout's revision the grant was made at: what an event of an earlier one
	// says is no news to it.
	layoutRev uint64
	// moved: the view it was shown to no longer draws File tabs, and reads nothing under it.
	// ended: nobody does.
	moved, ended atomic.Bool
	// toView and toBuiltIn are what Store.Grant gives the view and the built-in: each the same
	// for as long as the grant lasts, as what a page reads under one is kept for it alone.
	toView, toBuiltIn access
}

// access is a grant as one view holds it.
type access struct {
	g       *grant
	builtIn bool
}

// Covers implements fsx.Grant: the view still reads under the grant (grant.covers).
func (a *access) Covers(path string) bool {
	return (a.builtIn || !a.g.moved.Load()) && a.g.covers(path)
}

// covers reports whether path leads to the file that the user showed, which is still a file of
// its own at the name it had. A link put there, or a second name for another file, leads to what
// the user did not show.
func (g *grant) covers(path string) bool {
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
// pages may read, or while no surface draws File tabs. ErrNotFound for no File tab, or one that
// shows another file now; ErrNotShowable for a file nobody may show; ErrNoFile for nothing there
// yet, where a file may be shown once it is.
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
	set, plugins := s.opts.Settings(), s.plugins()
	kind := plugins.DrawnBy(hostkit.ViewFile, set.Settings.Plugins.Views[hostkit.ViewFile], file)
	if kind == "" || !s.opts.Refused(file) {
		return nil
	}
	// The place first, which the tab offered Show by.
	if !s.opts.ShowablePlace(file) {
		return fmt.Errorf("%w: %s", ErrNotShowable, file)
	}
	if _, err := os.Stat(file); errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("%w: %s", ErrNoFile, file)
	}
	if !s.opts.Showable(file) {
		return fmt.Errorf("%w: %s", ErrNotShowable, file)
	}
	name, _, _ := plugin.SurfaceOfKind(kind)
	p, _ := plugins.Plugin(name)
	g := &grant{tab: tab, kind: kind, plugin: name, builtIn: kind == plugins.BuiltInOf(hostkit.ViewFile), release: releaseOf(p),
		file: file, real: fsx.RealPath(file), layoutRev: rev}
	g.toView, g.toBuiltIn = access{g: g}, access{g: g, builtIn: true}
	s.mu.Lock()
	defer s.mu.Unlock()
	if old := s.byTab[tab]; old != nil && !old.ended.Load() {
		oneFile := old.file == g.file && old.real == g.real
		if oneFile && !old.moved.Load() && old.kind == g.kind && old.release == g.release {
			// The same grant: what was read under it stays its own.
			old.layoutRev = max(old.layoutRev, rev)
			return nil
		}
		if oneFile && g.builtIn {
			// The built-in reads under any grant of its tab, and a chosen view that it stands in
			// for keeps its part when it draws again.
			old.layoutRev = max(old.layoutRev, rev)
			return nil
		}
		old.ended.Store(true)
	}
	s.byTab[tab] = g
	s.opts.Log.Debug("file shown to a view", "tab", tab, "view", kind)
	s.poke()
	return nil
}

// Grant is what the page of the surface kind in the File tab called tab may read of the file at
// path beside what pages may: the grant, while it holds for that view, or nil.
func (s *Store) Grant(tab, kind, path string) fsx.Grant {
	if tab == "" || kind == "" {
		return nil
	}
	g := s.current(tab)
	if g == nil {
		return nil
	}
	var a *access
	switch {
	case kind == s.plugins().BuiltInOf(hostkit.ViewFile):
		a = &g.toBuiltIn
	case kind == g.kind:
		a = &g.toView
	default:
		return nil
	}
	if !a.Covers(path) {
		return nil
	}
	return a
}

// ShowablePlace reports whether a file at path would be one that the user may show to a view of
// a File tab, though pages may not read it, whatever is there now: then the tab shows the Show
// button in its place.
func (s *Store) ShowablePlace(path string) bool { return s.opts.ShowablePlace(path) }

// current is the grant of tab, checked against what is now for a change whose event run has not
// had yet: nil once it has ended.
func (s *Store) current(tab string) *grant {
	s.mu.Lock()
	g := s.byTab[tab]
	s.mu.Unlock()
	if g == nil || g.ended.Load() {
		return nil
	}
	if file, ok := s.fileOf(s.opts.Layout.Snapshot().State, tab); !ok || file != g.file {
		s.end(func(o *grant) bool { return o == g })
		return nil
	}
	if !s.viewHolds(g, s.opts.Settings(), s.plugins()) {
		s.move(func(o *grant) bool { return o == g })
	}
	if g.ended.Load() {
		return nil
	}
	return g
}

// Start ends grants as what they were made for changes, from its return until ctx ends. An event
// that its subscription dropped ends them all: the user shows the files again.
func (s *Store) Start(ctx context.Context) {
	tabs := bus.Subscribe[layoutstore.Event](s.opts.Bus, 256)
	set := bus.Subscribe[settings.Changed](s.opts.Bus, 64)
	plugins := bus.Subscribe[plugin.Event](s.opts.Bus, 256)
	go s.run(ctx, tabs, set, plugins)
}

func (s *Store) run(ctx context.Context, tabs *bus.Subscription[layoutstore.Event], set *bus.Subscription[settings.Changed], plugins *bus.Subscription[plugin.Event]) {
	defer tabs.Close()
	defer set.Close()
	defer plugins.Close()
	// names ticks only while a tab with a grant is on screen, so that an idle app does not wake.
	var names *time.Ticker
	defer func() {
		if names != nil {
			names.Stop()
		}
	}()
	all := func(*grant) bool { return true }
	for {
		var tick <-chan time.Time
		switch on := s.onScreen(); {
		case on && names == nil:
			names = time.NewTicker(s.opts.Every)
		case !on && names != nil:
			names.Stop()
			names = nil
		}
		if names != nil {
			tick = names.C
		}
		select {
		case <-ctx.Done():
			return
		case ev := <-tabs.C():
			if tabs.Missed() {
				s.end(all)
				continue
			}
			s.end(func(g *grant) bool {
				file, ok := s.fileOf(ev.State, g.tab)
				return ev.Rev > g.layoutRev && (!ok || file != g.file)
			})
		case <-set.C():
			if set.Missed() {
				s.end(all)
				continue
			}
			s.recheck()
		case <-plugins.C():
			if plugins.Missed() {
				s.end(all)
				continue
			}
			s.recheck()
		case <-s.changed:
		case <-tick:
			s.lapse()
		}
	}
}

// viewHolds reports whether the view that g was shown to may still read under it: the settings
// choose it, and its plugin is on and the same package. The built-in's own grant has no such part.
func (s *Store) viewHolds(g *grant, set *settings.Snapshot, plugins *plugin.Snapshot) bool {
	if g.builtIn || g.moved.Load() {
		return true
	}
	p, there := plugins.Plugin(g.plugin)
	return set.Settings.Plugins.Views[hostkit.ViewFile] == g.kind && there && p.Enabled && releaseOf(p) == g.release
}

// recheck ends the view's part of the grants whose view no longer holds them, after a change of
// the settings or the plugins. It looks at them as they are now, which an event that comes late
// does not undo.
func (s *Store) recheck() {
	set, plugins := s.opts.Settings(), s.plugins()
	s.move(func(g *grant) bool { return !s.viewHolds(g, set, plugins) })
}

// move ends the view's part of the grants that match: the built-in's goes on, and with no
// built-in the grant ends. The built-in's own grants have no other part.
func (s *Store) move(match func(*grant) bool) {
	keep := s.plugins().BuiltInOf(hostkit.ViewFile) != ""
	s.mu.Lock()
	defer s.mu.Unlock()
	for tab, g := range s.byTab {
		if g.builtIn || g.moved.Load() || !match(g) {
			continue
		}
		g.moved.Store(true)
		if !keep {
			g.ended.Store(true)
			delete(s.byTab, tab)
		}
	}
}

// lapse ends the grants of the tabs on screen whose file's name leads to another file now, and
// says so (Lapsed). A name with nothing at it is one being saved anew, or a file the tab shows as
// gone.
func (s *Store) lapse() {
	var lapsed []string
	s.end(func(g *grant) bool {
		if s.watched[g.tab] == 0 {
			return false
		}
		if _, err := os.Lstat(g.file); err != nil || g.covers(g.file) {
			return false
		}
		lapsed = append(lapsed, g.tab)
		return true
	})
	for _, tab := range lapsed {
		s.opts.Log.Debug("a shown file's name leads to another file", "tab", tab)
		if s.opts.Lapsed != nil {
			s.opts.Lapsed(tab)
		}
	}
}

// end ends the grants that match.
func (s *Store) end(match func(*grant) bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for tab, g := range s.byTab {
		if match(g) {
			g.ended.Store(true)
			delete(s.byTab, tab)
		}
	}
}

// plugins are the plugins now.
func (s *Store) plugins() *plugin.Snapshot {
	if s.opts.Plugins == nil {
		return nil
	}
	return s.opts.Plugins()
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

// releaseOf is what tells one package of a plugin from another: an update is another one.
func releaseOf(p plugin.Plugin) string {
	r := p.Dir + "\x00" + p.Manifest.Version
	if i := p.Installed; i != nil {
		r += "\x00" + i.Version + "\x00" + i.SHA256
	}
	return r
}

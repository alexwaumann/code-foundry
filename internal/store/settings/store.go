package settings

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/fsnotify/fsnotify"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/theme"
)

// DefaultDebounce coalesces the burst of fs events one save produces.
const DefaultDebounce = 100 * time.Millisecond

// ErrFileInvalid is returned by Update while the file has a syntax error: rewriting it
// would throw away the user's unparsed edits.
var ErrFileInvalid = errors.New("settings file has a syntax error")

// ValidationError rejects an Update. Issues has one entry per rejected key.
type ValidationError struct {
	Issues []Issue
}

func (e *ValidationError) Error() string {
	msgs := make([]string, len(e.Issues))
	for i, is := range e.Issues {
		msgs[i] = is.Key + ": " + is.Message
	}
	return "invalid settings: " + strings.Join(msgs, "; ")
}

// Service is the settings store as the API and commands see it. *Store implements it;
// settingstest.Fake is the in-memory fake.
type Service interface {
	// Snapshot returns the current snapshot. Never nil.
	Snapshot() *Snapshot
	// Fields returns every field in display order, including one keybinding field per
	// bindable command once SetCommands has been called.
	Fields() []Field
	// Pages returns the settings page's pages and sections in display order; the
	// keybindings page has one section per command category once SetCommands has been
	// called.
	Pages() []Page
	// Update applies a partial change (key -> string-encoded value; "" resets the key).
	// It fails with *ValidationError or ErrFileInvalid and then changes nothing. Values
	// already in the file that the app cannot use stay in it and in the returned
	// snapshot's Issues.
	Update(ctx context.Context, partial map[string]string) (*Snapshot, error)
}

// Options configures Open.
type Options struct {
	// Path is the settings file. Required.
	Path string
	// Bus receives Changed. Default: a private bus.
	Bus *bus.Bus
	Log *slog.Logger
	// Debounce coalesces file events. Default DefaultDebounce.
	Debounce time.Duration
	// BackdropsDir is the backdrops directory (paths.Backdrops). Update refuses
	// appearance.backdrop = custom unless appearance.backdrop_file names a file in it.
	// Empty: only an empty appearance.backdrop_file is refused.
	BackdropsDir string
	// Themes are the themes appearance.theme_dark / theme_light can name at Open: the
	// user's (store/usertheme) and the catalog. The zero Set is the catalog alone.
	// SetThemes changes it.
	Themes theme.Set
}

// Store is the file-backed settings store. Methods are safe for concurrent use.
type Store struct {
	opts Options
	log  *slog.Logger

	// mu guards everything below and serializes recompute+publish, so snapshots are
	// published in revision order and hooks see every change in order.
	mu      sync.Mutex
	raw     map[string]string
	cmds    []CommandInfo
	themes  theme.Set
	loadErr string
	startup map[string]string // Restart fields' values at Open
	hooks   []func(*Snapshot)

	snap atomic.Pointer[Snapshot]
	// lastGood is what lastGoodPath holds as far as this store wrote it.
	lastGood []byte
	// cleared are the once clears that are done (once.go), and the default changes' steps
	// (defaultchange.go).
	cleared map[string]bool
	// held are old defaults a default change could not write to the file this run
	// (defaultchange.go): each applies while the file does not set its key. Never written.
	held map[string]string

	watcher *fsnotify.Watcher
	stop    chan struct{}
	wg      sync.WaitGroup
}

var _ Service = (*Store)(nil)

// LastGoodSuffix names the copy of the last settings file that parsed, kept beside it
// (settings.toml.lastgood): when the file does not parse at Open, its values apply
// instead of the defaults.
const LastGoodSuffix = ".lastgood"

// Open loads the settings file (creating it with every default commented out if it
// does not exist) and starts watching it. A file that does not parse is reported in
// Snapshot.LoadError and the values of the last file that parsed apply (the
// settings.toml.lastgood copy every successful load and save refreshes), else the
// defaults; Open fails only on I/O errors. Close stops the watcher.
func Open(ctx context.Context, opts Options) (*Store, error) {
	if opts.Path == "" {
		return nil, errors.New("settings: Options.Path is required")
	}
	if opts.Bus == nil {
		opts.Bus = bus.New()
	}
	if opts.Log == nil {
		opts.Log = slog.Default()
	}
	if opts.Debounce <= 0 {
		opts.Debounce = DefaultDebounce
	}
	s := &Store{opts: opts, log: opts.Log, raw: map[string]string{}, themes: opts.Themes, stop: make(chan struct{})}
	s.readCleared()

	data, err := os.ReadFile(opts.Path)
	switch {
	case errors.Is(err, os.ErrNotExist):
		if err := writeAtomic(opts.Path, render(nil, nil)); err != nil {
			return nil, err
		}
		s.applyOnceClears(s.raw, nil, true)
	case err != nil:
		return nil, fmt.Errorf("settings: read %s: %w", opts.Path, err)
	default:
		if raw, written, err := decodeWritten(data); err != nil {
			s.loadErr = err.Error()
			if good, goodWritten, ok := s.readLastGood(); ok {
				s.raw = good
				s.applyOnceClears(s.raw, goodWritten, false)
				s.log.Warn("settings file does not parse; using the last one that did", "path", opts.Path, "err", err, "copy", s.lastGoodPath())
			} else {
				s.log.Warn("settings file does not parse; using defaults", "path", opts.Path, "err", err)
			}
		} else {
			s.raw = raw
			s.applyOnceClears(s.raw, written, true)
			s.saveLastGood(data)
		}
	}
	r := resolveThemes(s.raw, nil, s.themes)
	s.startup = map[string]string{}
	for _, f := range staticFields {
		if f.Restart {
			s.startup[f.Key] = r.values[f.Key]
		}
	}
	s.snap.Store(s.build(r, 1))
	for _, is := range r.issues {
		s.log.Warn("settings: value ignored", "key", is.Key, "reason", is.Message)
	}

	if err := s.startWatcher(ctx); err != nil {
		// Live reload is a convenience; the store works without it.
		s.log.Warn("settings: not watching the file for changes", "err", err)
	}
	return s, nil
}

// Close stops the watcher. It returns once fsnotify's reader goroutine has ended:
// fsnotify's kqueue Close (v1.10.1) closes every watch's fd while that reader can be
// dropping the watch of a file a save just renamed, and the reader then closes the same
// fd number again after Close returned. By then the number can be a file the caller
// opened since (a test's TempDir cleanup failed with "fdopendir: bad file descriptor").
// The reader closes Events as it ends, after its last close of a watch.
func (s *Store) Close() error {
	select {
	case <-s.stop:
		return nil
	default:
	}
	close(s.stop)
	var err error
	if s.watcher != nil {
		err = s.watcher.Close()
		for range s.watcher.Events { // drained until the reader ends
		}
	}
	s.wg.Wait()
	return err
}

// Snapshot returns the current snapshot.
func (s *Store) Snapshot() *Snapshot { return s.snap.Load() }

// Settings returns the current typed settings.
func (s *Store) Settings() Settings { return s.Snapshot().Settings }

// Fields returns every field in display order.
func (s *Store) Fields() []Field {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append(fieldsFor(s.themes), keybindingFields(s.cmds)...)
}

// Pages returns the pages and sections in display order.
func (s *Store) Pages() []Page {
	s.mu.Lock()
	defer s.mu.Unlock()
	return pages(s.cmds)
}

// SetCommands tells the store which commands exist, which enables the keybinding
// fields and full validation of keybinding overrides (unknown commands, collisions).
func (s *Store) SetCommands(cmds []CommandInfo) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.cmds = slices.Clone(cmds)
	if s.cmds == nil {
		s.cmds = []CommandInfo{}
	}
	r := resolveThemes(s.withHeld(s.raw), s.cmds, s.themes)
	// The plugin store calls this whenever plugins' commands come or go: log only what
	// is new.
	for _, is := range r.issues {
		if isKeybindingKey(is.Key) && !slices.Contains(s.Snapshot().Issues, is) {
			s.log.Warn("settings: keybinding ignored", "key", is.Key, "reason", is.Message)
		}
	}
	s.publishLocked(r)
}

// SetThemes tells the store which themes the theme slots can name (the user theme
// store calls it on every change of its directory, before it publishes). A slot whose
// user theme went away now shows its fallback; the issue is logged once.
func (s *Store) SetThemes(themes theme.Set) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.themes = themes
	r := resolveThemes(s.withHeld(s.raw), s.cmds, s.themes)
	for _, is := range r.issues {
		if (is.Key == KeyThemeDark || is.Key == KeyThemeLight) && !slices.Contains(s.Snapshot().Issues, is) {
			s.log.Warn("settings: value ignored", "key", is.Key, "reason", is.Message)
		}
	}
	s.publishLocked(r)
}

// OnChange registers fn to run synchronously on every published change, before the
// bus event, and runs it once now with the current snapshot. Consumers that must be up
// to date by the time clients see the event (the command registry's keybindings) use
// it. fn must not call Update or SetCommands.
func (s *Store) OnChange(fn func(*Snapshot)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.hooks = append(s.hooks, fn)
	fn(s.Snapshot())
}

// Update applies a partial change, validates the result, writes the file atomically,
// and publishes. Unknown keys and invalid values in partial are rejected with
// *ValidationError; those already in the file are kept in it (resolved.fileValues).
func (s *Store) Update(_ context.Context, partial map[string]string) (*Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.loadErr != "" {
		return nil, fmt.Errorf("%w: %s; fix %s by hand first", ErrFileInvalid, s.loadErr, s.opts.Path)
	}
	known := map[string]bool{}
	for _, f := range append(fieldsFor(s.themes), keybindingFields(s.cmds)...) {
		known[f.Key] = true
	}
	var bad []Issue
	next := maps.Clone(s.raw)
	for k, v := range partial {
		if !known[k] && !(s.cmds == nil && isKeybindingKey(k)) {
			bad = append(bad, Issue{k, "unknown setting"})
			continue
		}
		if v == "" {
			delete(next, k)
		} else {
			next[k] = v
		}
	}
	r := resolveThemes(next, s.cmds, s.themes)
	for _, is := range r.issues {
		if _, ok := partial[is.Key]; ok {
			bad = append(bad, is)
		}
	}
	bad = append(bad, crossIssues(s.opts, partial, r.values)...)
	if len(bad) > 0 {
		slices.SortFunc(bad, func(a, b Issue) int { return strings.Compare(a.Key, b.Key) })
		return nil, &ValidationError{Issues: dedupeIssues(bad)}
	}
	keep, dropped := r.fileValues(next)
	data := render(keep, r.issues)
	if err := writeAtomic(s.opts.Path, data); err != nil {
		return nil, err
	}
	s.saveLastGood(data)
	s.markPendingCleared()
	for _, k := range dropped {
		s.log.Warn("settings: value dropped from the file; its name is also a table", "key", k)
	}
	// The file now holds exactly these values; keeping raw equal to it makes the
	// watcher's reload of our own write a no-op.
	s.raw = keep
	s.publishLocked(resolveThemes(s.withHeld(s.raw), s.cmds, s.themes))
	return s.Snapshot(), nil
}

// readFile is os.ReadFile; tests replace it to pause a reload mid-read.
var readFile = os.ReadFile

// reload re-reads the file after an fs event. The read happens under s.mu: read
// outside it, a reload could read the file just before an Update wrote it and then
// publish those stale bytes after the Update had returned.
func (s *Store) reload() {
	s.mu.Lock()
	defer s.mu.Unlock()
	data, err := readFile(s.opts.Path)
	switch {
	case errors.Is(err, os.ErrNotExist):
		s.raw, s.loadErr = map[string]string{}, ""
		s.applyOnceClears(s.raw, nil, true)
	case err != nil:
		s.log.Warn("settings: reload failed", "err", err)
		return
	default:
		raw, written, derr := decodeWritten(data)
		if derr != nil {
			if s.loadErr != derr.Error() {
				s.log.Warn("settings file does not parse; keeping the previous values", "err", derr)
			}
			s.loadErr = derr.Error()
		} else {
			s.raw, s.loadErr = raw, ""
			s.applyOnceClears(s.raw, written, true)
			s.saveLastGood(data)
		}
	}
	s.publishLocked(resolveThemes(s.withHeld(s.raw), s.cmds, s.themes))
}

// lastGoodPath is the copy of the last settings file that parsed.
func (s *Store) lastGoodPath() string { return s.opts.Path + LastGoodSuffix }

// readLastGood decodes the last-good copy, if there is one that parses.
func (s *Store) readLastGood() (raw, written map[string]string, ok bool) {
	data, err := os.ReadFile(s.lastGoodPath())
	if err != nil {
		return nil, nil, false
	}
	raw, written, err = decodeWritten(data)
	if err != nil {
		return nil, nil, false
	}
	s.lastGood = data
	return raw, written, true
}

// saveLastGood refreshes the last-good copy with data, a file that parsed. A failure
// only costs the fallback, so it is logged. s.mu held (or Open).
func (s *Store) saveLastGood(data []byte) {
	if bytes.Equal(data, s.lastGood) {
		return
	}
	if err := writeAtomic(s.lastGoodPath(), data); err != nil {
		s.log.Warn("settings: could not keep a copy of the file", "err", err)
		return
	}
	s.lastGood = slices.Clone(data)
}

// publishLocked publishes r if it changes anything observable. s.mu must be held.
func (s *Store) publishLocked(r resolved) {
	cur := s.Snapshot()
	next := s.build(r, cur.Revision+1)
	if sameState(cur, next) {
		return
	}
	s.snap.Store(next)
	for _, fn := range s.hooks {
		fn(next)
	}
	bus.Publish(s.opts.Bus, Changed{Snapshot: next})
}

func (s *Store) build(r resolved, rev uint64) *Snapshot {
	var pending []string
	for _, f := range staticFields {
		if f.Restart && r.values[f.Key] != s.startup[f.Key] {
			pending = append(pending, f.Key)
		}
	}
	return &Snapshot{
		Settings: r.settings, Values: r.values, Path: s.opts.Path, Revision: rev,
		LoadError: s.loadErr, Issues: r.issues, RestartPending: pending,
	}
}

// startWatcher watches the file's directory (an atomic save replaces the file, which
// would end a watch on the file itself) and reloads after a quiet period. When the file
// is a symlink (a dotfiles repo), the target's directory is watched too, so edits made
// there are picked up.
func (s *Store) startWatcher(ctx context.Context) error {
	w, err := fsnotify.NewWatcher()
	if err != nil {
		return err
	}
	names := map[string]bool{filepath.Clean(s.opts.Path): true}
	if err := w.Add(filepath.Dir(s.opts.Path)); err != nil {
		_ = w.Close()
		return err
	}
	if target := resolveLink(s.opts.Path); target != s.opts.Path {
		names[filepath.Clean(target)] = true
		if filepath.Dir(target) != filepath.Dir(s.opts.Path) {
			if err := w.Add(filepath.Dir(target)); err != nil {
				s.log.Warn("settings: not watching the settings file's link target", "target", target, "err", err)
			}
		}
	}
	s.watcher = w
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		var (
			timer *time.Timer
			fire  <-chan time.Time
		)
		for {
			select {
			case <-ctx.Done():
				return
			case <-s.stop:
				return
			case ev, ok := <-w.Events:
				if !ok {
					return
				}
				if !names[filepath.Clean(ev.Name)] {
					continue
				}
				if timer == nil {
					timer = time.NewTimer(s.opts.Debounce)
				} else {
					timer.Reset(s.opts.Debounce)
				}
				fire = timer.C
			case err, ok := <-w.Errors:
				if !ok {
					return
				}
				s.log.Warn("settings: watcher error", "err", err)
			case <-fire:
				fire = nil
				s.reload()
			}
		}
	}()
	return nil
}

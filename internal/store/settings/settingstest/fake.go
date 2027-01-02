// Package settingstest provides a settings.Service for tests of consumers (API
// handlers, commands): a real Store on a test directory that records Update calls, so
// validation never drifts from production.
package settingstest

import (
	"context"
	"log/slog"
	"maps"
	"path/filepath"
	"sync"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
	"github.com/alexwaumann/code-foundry/internal/theme"
)

// Fake is a settings.Service backed by a real Store in a test directory.
type Fake struct {
	mu    sync.Mutex
	store *settings.Store
	// Updates records every partial passed to Update, accepted or not.
	Updates []map[string]string
}

var _ settings.Service = (*Fake)(nil)

// New returns a Fake whose file lives in dir (use t.TempDir()), with the backdrops
// directory at dir/backdrops as in a real home. b receives settings.Changed; nil uses a
// private bus.
func New(ctx context.Context, dir string, b *bus.Bus, cmds []settings.CommandInfo) (*Fake, error) {
	s, err := settings.Open(ctx, settings.Options{
		Path: filepath.Join(dir, settings.FileName), Bus: b, Log: slog.New(slog.DiscardHandler),
		BackdropsDir: filepath.Join(dir, "backdrops"),
	})
	if err != nil {
		return nil, err
	}
	if cmds != nil {
		s.SetCommands(cmds)
	}
	return &Fake{store: s}, nil
}

// Close stops the underlying store.
func (f *Fake) Close() error { return f.store.Close() }

// Snapshot implements settings.Service.
func (f *Fake) Snapshot() *settings.Snapshot { return f.store.Snapshot() }

// Fields implements settings.Service.
func (f *Fake) Fields() []settings.Field { return f.store.Fields() }

// Pages implements settings.Service.
func (f *Fake) Pages() []settings.Page { return f.store.Pages() }

// Update implements settings.Service and records the call.
func (f *Fake) Update(ctx context.Context, partial map[string]string) (*settings.Snapshot, error) {
	f.mu.Lock()
	f.Updates = append(f.Updates, maps.Clone(partial))
	f.mu.Unlock()
	return f.store.Update(ctx, partial)
}

// UpdateIf implements settings.Service; it records the write in Updates, as Update does.
func (f *Fake) UpdateIf(ctx context.Context, key, want, value string) (*settings.Snapshot, error) {
	f.mu.Lock()
	f.Updates = append(f.Updates, map[string]string{key: value})
	f.mu.Unlock()
	return f.store.UpdateIf(ctx, key, want, value)
}

// SetThemes tells the store which themes the theme slots can name (as the user theme
// store does in the daemon).
func (f *Fake) SetThemes(themes theme.Set) { f.store.SetThemes(themes) }

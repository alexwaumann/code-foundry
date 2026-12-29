package daemon

import (
	"context"
	"errors"
	"log/slog"
	"sync/atomic"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/preview"
	"github.com/alexwaumann/code-foundry/internal/store/filegrant"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
)

// fileGrants are the files that the user showed to a plugin's view of a File tab, though pages
// may not read them (internal/store/filegrant). The plugin store, which reads them, is made after
// them, and is set once it is (plugins).
type fileGrants struct {
	*filegrant.Store
	plugins atomic.Pointer[plugin.Manager]
}

// openFileGrants makes the grants and ends them, as what they were made for changes, until ctx ends.
func openFileGrants(ctx context.Context, home string, p paths.Paths, temps []string, pages *fsx.Reader,
	layout layoutstore.Store, set *settings.Store, events *bus.Bus, log *slog.Logger) *fileGrants {
	g := &fileGrants{}
	floor := preview.NewFloor(home, p).WithTemp(temps)
	g.Store = filegrant.New(filegrant.Options{
		Home: home, Layout: layout, Settings: set.Snapshot,
		Plugins: func() *plugin.Snapshot {
			if m := g.plugins.Load(); m != nil {
				return m.Snapshot()
			}
			return nil
		},
		Refused: pages.Refused, Showable: floor.Showable, ShowablePlace: floor.ShowablePlace,
		Lapsed: func(tab string) {
			if m := g.plugins.Load(); m != nil {
				m.ReattachTab(tab)
			}
		},
		Bus: events, Log: log,
	})
	g.Start(ctx)
	return g
}

// opened shows the file of a File tab that the window opened (api.Layout.WithShown). One that
// nobody may show, or that is not there yet, is not: its tab says so, or offers Show.
func (g *fileGrants) opened(st *core.State, rev uint64, tab string) { _ = g.ShowIn(st, rev, tab) }

// shower is file.show's: the store's refusals with their codes.
type shower struct{ grants *filegrant.Store }

func (s shower) Show(tab, file string) error {
	err := s.grants.Show(tab, file)
	switch {
	case errors.Is(err, filegrant.ErrNotFound), errors.Is(err, filegrant.ErrNoFile):
		return connect.NewError(connect.CodeNotFound, err)
	case errors.Is(err, filegrant.ErrNotShowable):
		return connect.NewError(connect.CodePermissionDenied, err)
	}
	return err
}

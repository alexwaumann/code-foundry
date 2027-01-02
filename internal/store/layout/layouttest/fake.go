// Package layouttest provides an in-memory layout.Store for tests of code that reads or
// changes the layout (API handlers, commands, daemon glue). It runs the real operations of
// internal/layout with the test case ids (core.SeqIDs: "p-n1", "t-n1", ...) and publishes
// the same events as the real store, with nothing persisted and no write throttle.
package layouttest

import (
	"context"
	"database/sql"
	"slices"
	"sync"

	"github.com/alexwaumann/code-foundry/internal/bus"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// Fake implements layout.Store.
type Fake struct {
	bus *bus.Bus
	// Err, when set, is returned by every Apply and SetViewport.
	Err error
	// Mode is the setting layout.threads_open_as the ops run under ("": tabs). Set it before
	// the fake is used.
	Mode core.Mode
	// Creators is the thread-to-creator map the ops run with (core.Options.Creators). Set it
	// before the fake is used.
	Creators map[string]string
	// DB, when set, is where a commit records the undo of its call (ApplyOptions.Parts), as
	// the store's save does.
	DB *sql.DB

	mu    sync.Mutex
	ids   core.SeqIDs
	snap  *layout.Snapshot
	ops   []string
	vp    layout.Viewport
	vpSet bool
}

var _ layout.Store = (*Fake)(nil)

// New returns a fake with one empty space "sp-main" called "Main", publishing on b (a
// private bus if nil).
func New(b *bus.Bus) *Fake {
	if b == nil {
		b = bus.New()
	}
	return &Fake{bus: b, snap: &layout.Snapshot{State: core.NewState("sp-main", layout.FirstSpaceName)}}
}

// Bus returns the bus the fake publishes on.
func (f *Fake) Bus() *bus.Bus { return f.bus }

// Put replaces the whole state (it must be in normal form, as a JSON test case's) and
// publishes it as one commit.
func (f *Fake) Put(st *core.State) uint64 {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.commit(st, "", "", "", core.Result{})
}

// Ops lists the names of the ops applied so far, failed ones too.
func (f *Fake) Ops() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.ops)
}

// Snapshot implements layout.Store.
func (f *Fake) Snapshot() *layout.Snapshot {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.snap
}

// Apply implements layout.Store.
func (f *Fake) Apply(ctx context.Context, op core.Op, opts layout.ApplyOptions) (layout.Commit, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.ops = append(f.ops, op.OpName())
	if f.Err != nil {
		return layout.Commit{}, f.Err
	}
	if opts.Stands != nil {
		if err := opts.Stands(f.snap.State); err != nil {
			return layout.Commit{}, err
		}
	}
	vp := f.viewport()
	core.WithArea(op, vp.Width, vp.Height)
	next, res, err := core.ApplyWith(f.snap.State, op, &f.ids, core.Options{KeepFocus: opts.KeepFocus, Mode: f.Mode, W: vp.Width, H: vp.Height, Creators: f.Creators})
	if err != nil {
		return layout.Commit{}, err
	}
	if layout.Unchanged(f.snap.State, next) {
		return layout.Commit{Rev: f.snap.Rev, Result: res}, nil
	}
	if f.DB != nil && opts.Parts != nil {
		tx, err := f.DB.BeginTx(ctx, nil)
		if err != nil {
			return layout.Commit{}, err
		}
		if err := undo.Record(ctx, tx, opts.Parts(f.snap.State, next)...); err != nil {
			_ = tx.Rollback()
			return layout.Commit{}, err
		}
		if err := tx.Commit(); err != nil {
			return layout.Commit{}, err
		}
	}
	if opts.Committed != nil {
		opts.Committed(next, f.snap.Rev+1, res)
	}
	return layout.Commit{Rev: f.commit(next, opts.ClientID, layout.KeyboardTab(next, opts), op.OpName(), res), Changed: true, Result: res}, nil
}

// commit swaps in next and publishes it. Callers hold f.mu.
func (f *Fake) commit(next *core.State, client, keyboard, op string, res core.Result) uint64 {
	prev := f.snap
	rev := prev.Rev + 1
	f.snap = &layout.Snapshot{Rev: rev, State: next}
	bus.Publish(f.bus, layout.Event{Rev: rev, ClientID: client, Keyboard: keyboard, Delta: layout.Diff(prev.State, next), Op: op, Result: res, State: next})
	return rev
}

// SetViewport implements layout.Store.
func (f *Fake) SetViewport(_ string, v layout.Viewport) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.Err != nil {
		return f.Err
	}
	if err := layout.CheckViewport(v); err != nil {
		return err
	}
	f.vp, f.vpSet = v, true
	return nil
}

// Viewport implements layout.Store.
func (f *Fake) Viewport() layout.Viewport {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.viewport()
}

// viewport is Viewport; callers hold f.mu.
func (f *Fake) viewport() layout.Viewport {
	if !f.vpSet {
		return layout.DefaultViewport
	}
	return f.vp
}

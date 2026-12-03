package layout

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	core "github.com/alexwaumann/code-foundry/internal/layout"
)

// FirstSpaceName is the name of the space a new database starts with (internal/layout's
// Sanitize gives a state with no space one of that name).
const FirstSpaceName = "Main"

// Options configures a Manager. DB is required.
type Options struct {
	DB  *sql.DB
	Bus *bus.Bus     // default: a private bus
	Log *slog.Logger // default: slog.Default()
	Now func() time.Time
	// IDs makes new ids; default core.RandomIDs.
	IDs core.IDs
	// FocusDelay is how long a focus-only change waits before it is written (structural
	// changes are written at once, with any focus change still waiting). Default 1s.
	FocusDelay time.Duration
	// SmartSwap reports the setting layout.smart_swap, read at every op; nil: on.
	SmartSwap func() bool
	// SmartPlacement reports the setting layout.smart_placement, read at every op; nil: on.
	SmartPlacement func() bool
	// ThreadsOpenAs reports the setting layout.threads_open_as (core.Mode), read at every op
	// and when the layout loads (a layout stored under another mode is converted then); nil
	// or an unknown value: tabs.
	ThreadsOpenAs func() string
	// Creators maps each thread to the thread that created it, for threads whose creator still
	// exists (core.Options.Creators: linked tabs close with their thread's creators too), read
	// at every op; nil: every thread is its own lead. The caller keeps it cheap (the daemon
	// builds it once per thread snapshot). Never mutated.
	Creators func() map[string]string
}

// Manager is the Store backed by SQLite.
type Manager struct {
	opts Options
	log  *slog.Logger

	// mu serialises Apply, the focus write and Close. Reads use snap.
	mu    sync.Mutex
	state *core.State
	rev   uint64
	// imported is the import mark (metaLegacyImport): "" until ImportLegacy ran.
	imported string
	// windowTabs are, until the import, the thread tabs a window's command opened
	// (window.go, core.TrackWindowTabs).
	windowTabs []string
	// disk is the state the tables hold (at diskRev); nil: they must be rewritten whole.
	disk    *core.State
	diskRev uint64
	// timer writes a waiting focus-only change; nil when none waits.
	timer  *time.Timer
	closed bool

	vps Viewports

	snap atomic.Pointer[Snapshot]

	// newer is what in the stored layout a newer build wrote (a document of a newer version,
	// a tab or node this build does not know). While it is set nothing is written: the
	// layout is shown and changed as far as this build understands it, in memory only, and
	// the tables keep the newer build's layout for when it runs again.
	newer []string
}

var _ Store = (*Manager)(nil)

// New loads the layout. Every document is repaired into normal form (a corrupt one is
// dropped to an empty one) and the repairs are logged; a new database gets one space,
// FirstSpaceName. Only a database error fails.
func New(ctx context.Context, opts Options) (*Manager, error) {
	if opts.DB == nil {
		return nil, errors.New("layout: Options.DB is required")
	}
	if opts.Bus == nil {
		opts.Bus = bus.New()
	}
	if opts.Log == nil {
		opts.Log = slog.Default()
	}
	if opts.Now == nil {
		opts.Now = time.Now
	}
	if opts.IDs == nil {
		opts.IDs = core.RandomIDs()
	}
	if opts.FocusDelay <= 0 {
		opts.FocusDelay = time.Second
	}
	m := &Manager{opts: opts, log: opts.Log}
	got, err := load(ctx, opts.DB)
	if err != nil {
		return nil, err
	}
	st := got.state
	m.newer = append(got.newer, core.FromNewerBuild(st)...)
	repairs := append(got.repairs, core.Sanitize(st, opts.IDs)...)
	if err := core.Check(st); err != nil {
		// Sanitize always ends in normal form; this is a bug, never a reason not to start.
		m.log.Error("layout: repaired layout is not in normal form; starting over with one space", "err", err)
		st = core.NewState(opts.IDs.NewID("sp-"), FirstSpaceName)
		repairs = append(repairs, "started over")
	}
	// A layout stored under another mode (the settings file edited while the daemon was
	// down) is converted now, as a change of the setting converts it (core.Conform).
	if mode := m.mode(); mode.Panes() && len(m.newer) == 0 {
		vp := m.Viewport()
		if next, res, err := core.ApplyWith(st, &core.Conform{W: vp.Width, H: vp.Height}, opts.IDs, m.coreOptions(ApplyOptions{})); err != nil {
			m.log.Error("layout: converting the stored layout to threads open as "+string(mode), "err", err)
		} else if res.Conformed != nil {
			st = next
			repairs = append(repairs, fmt.Sprintf("converted to threads open as %s: %d thread tabs and %d composers closed, %d panes closed, %d tabs moved",
				mode, res.Conformed.ThreadTabs, res.Conformed.Composers, res.Conformed.Panes, res.Conformed.Moved))
		}
	}
	switch {
	case got.fresh:
		m.log.Info("layout: first space", "space", st.Spaces[0].ID)
	case len(m.newer) > 0:
		m.log.Warn("layout: a newer build wrote the stored layout; it is shown as far as this build understands it, and no change is saved",
			"newer", m.newer, "repairs", repairs)
	case len(repairs) > 0:
		m.log.Warn("layout: repaired the stored layout", "repairs", repairs)
	}
	m.state, m.rev, m.imported, m.windowTabs = st, got.rev, got.imported, got.windowTabs
	if m.imported != "" {
		m.windowTabs = nil
	}
	if got.fresh || len(repairs) > 0 {
		if err := m.save(ctx, nil, st, m.rev, m.marks()); err != nil {
			return nil, err
		}
	}
	m.disk, m.diskRev = st, m.rev
	m.snap.Store(m.snapshot())
	return m, nil
}

// Bus returns the bus events are published on.
func (m *Manager) Bus() *bus.Bus { return m.opts.Bus }

// Snapshot implements Store.
func (m *Manager) Snapshot() *Snapshot { return m.snap.Load() }

// Apply implements Store. The op runs on the current state; a structural change is
// written before it is published, a focus-only one within FocusDelay.
func (m *Manager) Apply(ctx context.Context, op core.Op, opts ApplyOptions) (Commit, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return Commit{}, ErrClosed
	}
	prev := m.state
	vp := m.Viewport()
	core.WithArea(op, vp.Width, vp.Height)
	next, res, err := core.ApplyWith(prev, op, m.opts.IDs, m.coreOptions(opts))
	if err != nil {
		return Commit{}, err
	}
	marked := m.windowTabs
	if m.imported == "" {
		marked = core.TrackWindowTabs(m.windowTabs, prev, next, res, IsWindowCall(ctx))
	}
	if Unchanged(prev, next) {
		if !slices.Equal(marked, m.windowTabs) {
			// Someone else acted on a tab a window opened: it is arranged now, and kept.
			m.windowTabs = marked
			if err := m.flushMarks(context.WithoutCancel(ctx)); err != nil {
				return Commit{}, err
			}
		}
		return Commit{Rev: m.rev, Result: res}, nil
	}
	m.windowTabs = marked
	rev := m.rev + 1
	if FocusOnly(prev, next) {
		m.later()
	} else {
		if err := m.save(context.WithoutCancel(ctx), m.disk, next, rev, m.marks()); err != nil {
			return Commit{}, err
		}
		m.disk, m.diskRev = next, rev
		m.stopTimer()
	}
	m.state, m.rev = next, rev
	m.snap.Store(m.snapshot())
	m.publish(prev, opts.ClientID, op.OpName(), res)
	return Commit{Rev: rev, Changed: true, Result: res}, nil
}

// mode is the setting layout.threads_open_as now; Tabs when unknown.
func (m *Manager) mode() core.Mode {
	if m.opts.ThreadsOpenAs == nil {
		return core.ModeTabs
	}
	mode, err := core.ParseMode(m.opts.ThreadsOpenAs())
	if err != nil {
		return core.ModeTabs
	}
	return mode
}

// coreOptions are the settings an op runs with, read now.
func (m *Manager) coreOptions(opts ApplyOptions) core.Options {
	vp := m.Viewport()
	return core.Options{KeepFocus: opts.KeepFocus,
		NoSmartSwap:      m.opts.SmartSwap != nil && !m.opts.SmartSwap(),
		NoSmartPlacement: m.opts.SmartPlacement != nil && !m.opts.SmartPlacement(),
		Mode:             m.mode(), W: vp.Width, H: vp.Height, Creators: m.creators()}
}

// creators is Options.Creators now; nil without one.
func (m *Manager) creators() map[string]string {
	if m.opts.Creators == nil {
		return nil
	}
	return m.opts.Creators()
}

// ImportLegacy implements Store.
func (m *Manager) ImportLegacy(ctx context.Context, in core.LegacyInput, opts ApplyOptions) (ImportCommit, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return ImportCommit{}, ErrClosed
	}
	if m.imported != "" {
		return ImportCommit{Rev: m.rev}, nil
	}
	prev := m.state
	in.WindowTabs = slices.Clone(m.windowTabs)
	next, res, err := core.ImportLegacy(prev, in, m.opts.IDs)
	if err != nil {
		return ImportCommit{}, err
	}
	rev := m.rev + 1
	imported := fmt.Sprintf("done:%d", m.opts.Now().UnixMilli())
	if err := m.save(context.WithoutCancel(ctx), m.disk, next, rev, marks{imported: imported}); err != nil {
		return ImportCommit{}, err
	}
	m.stopTimer()
	m.disk, m.diskRev = next, rev
	m.state, m.rev, m.imported, m.windowTabs = next, rev, imported, nil
	m.snap.Store(m.snapshot())
	m.publish(prev, opts.ClientID, ImportOp, core.Result{})
	return ImportCommit{Rev: rev, Imported: true, Result: res}, nil
}

// snapshot is the state now as a Snapshot. Callers hold m.mu (or own m, in New).
func (m *Manager) snapshot() *Snapshot {
	return &Snapshot{Rev: m.rev, State: m.state, LegacyImported: m.imported != "", Newer: m.newer}
}

// publish announces the commit that took prev to the state now. Callers hold m.mu.
func (m *Manager) publish(prev *core.State, client, op string, res core.Result) {
	d := Diff(prev, m.state)
	d.LegacyImported = m.imported != ""
	bus.Publish(m.opts.Bus, Event{Rev: m.rev, ClientID: client, Delta: d, Op: op, Result: res, State: m.state})
}

// later makes sure a write of the state is coming. Callers hold m.mu.
func (m *Manager) later() {
	if m.timer == nil {
		m.timer = time.AfterFunc(m.opts.FocusDelay, m.flushLater)
	}
}

func (m *Manager) stopTimer() {
	if m.timer != nil {
		m.timer.Stop()
		m.timer = nil
	}
}

func (m *Manager) flushLater() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.timer = nil
	if m.closed {
		return
	}
	if err := m.flush(context.Background()); err != nil {
		m.log.Warn("layout: writing focus", "err", err)
	}
}

// flush writes the state when the tables are behind it. Callers hold m.mu.
func (m *Manager) flush(ctx context.Context) error {
	if m.disk == m.state && m.diskRev == m.rev {
		return nil
	}
	return m.flushMarks(ctx)
}

// flushMarks writes the state and the import's marks. Callers hold m.mu.
func (m *Manager) flushMarks(ctx context.Context) error {
	if err := m.save(ctx, m.disk, m.state, m.rev, m.marks()); err != nil {
		return err
	}
	m.disk, m.diskRev = m.state, m.rev
	return nil
}

// save writes what changed from prev to next (db.go save), unless a newer build wrote the
// stored layout: then nothing is written over it.
func (m *Manager) save(ctx context.Context, prev, next *core.State, rev uint64, mk marks) error {
	if len(m.newer) > 0 {
		return nil
	}
	return save(ctx, m.opts.DB, prev, next, rev, mk, m.opts.Now())
}

// marks are the import's keys as they are now. Callers hold m.mu.
func (m *Manager) marks() marks { return marks{imported: m.imported, windowTabs: m.windowTabs} }

// Close writes a focus change still waiting and refuses later Applies.
func (m *Manager) Close(ctx context.Context) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return nil
	}
	m.closed = true
	m.stopTimer()
	if err := m.flush(ctx); err != nil {
		return fmt.Errorf("layout: close: %w", err)
	}
	return nil
}

// SetViewport implements Store.
func (m *Manager) SetViewport(clientID string, v Viewport) error {
	return m.vps.Set(clientID, v)
}

// SetWindowVisible sets how the store tells whether a window (by client id) is visible:
// the newest report of a visible window is the viewport (Viewports).
func (m *Manager) SetWindowVisible(f func(clientID string) bool) { m.vps.SetVisible(f) }

// Viewport implements Store.
func (m *Manager) Viewport() Viewport {
	return m.vps.Current()
}

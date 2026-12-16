// Package terminaltest provides an in-memory terminal.Store for tests of code that
// consumes terminals (API handlers, the thread store). No PTYs or emulators are
// involved: tests drive output, titles, and exits explicitly.
package terminaltest

import (
	"bytes"
	"cmp"
	"context"
	"fmt"
	"maps"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
)

// Fake implements terminal.Store. The snapshot of a fake terminal is simply all output
// emitted so far.
type Fake struct {
	bus *bus.Bus
	// Now is the clock used for StartedAt/ExitedAt.
	Now func() time.Time
	// IDPrefix starts every id Create hands out (IDPrefix + "fake-N"): a second fake standing in
	// for a restarted daemon's store must not reuse the first one's ids.
	IDPrefix string

	mu sync.Mutex
	// obsMu serializes Observer calls. Attach/detach notifications take it before
	// releasing mu, so they reach the Observer before any event caused afterwards
	// (the real store orders everything on the actor).
	obsMu sync.Mutex
	next  int
	terms map[string]*fakeTerm
}

type fakeTerm struct {
	info    terminal.Terminal
	spec    terminal.Spec
	output  []byte
	written []byte
	paste   bool // mode 2004, from the last ESC[?2004h/l emitted
	subs    map[chan terminal.AttachEvent]struct{}
}

var _ terminal.Store = (*Fake)(nil)

// New returns an empty fake publishing on b (a private bus if nil).
func New(b *bus.Bus) *Fake {
	if b == nil {
		b = bus.New()
	}
	return &Fake{bus: b, Now: time.Now, terms: map[string]*fakeTerm{}}
}

// Bus returns the bus the fake publishes on.
func (f *Fake) Bus() *bus.Bus { return f.bus }

// Create records spec and returns a running terminal with id IDPrefix + "fake-N".
func (f *Fake) Create(_ context.Context, spec terminal.Spec) (terminal.Terminal, error) {
	if len(spec.Argv) == 0 {
		return terminal.Terminal{}, fmt.Errorf("%w: empty argv", terminal.ErrInvalidSpec)
	}
	cols, rows := spec.Cols, spec.Rows
	if cols == 0 {
		cols = 80
	}
	if rows == 0 {
		rows = 24
	}
	f.mu.Lock()
	f.next++
	t := &fakeTerm{
		info: terminal.Terminal{
			ID:        fmt.Sprintf("%sfake-%d", f.IDPrefix, f.next),
			Argv:      slices.Clone(spec.Argv),
			Cwd:       spec.Cwd,
			LiveCwd:   spec.Cwd,
			Pid:       10000 + f.next,
			Cols:      cols,
			Rows:      rows,
			State:     terminal.StateRunning,
			StartedAt: f.Now(),
			Labels:    maps.Clone(spec.Labels),
		},
		spec: spec,
		subs: map[chan terminal.AttachEvent]struct{}{},
	}
	f.terms[t.info.ID] = t
	info := t.info
	f.mu.Unlock()
	bus.Publish(f.bus, terminal.TerminalUpdated{Terminal: info})
	return info, nil
}

func (f *Fake) get(id string) (*fakeTerm, error) {
	t, ok := f.terms[id]
	if !ok {
		return nil, fmt.Errorf("%w: %s", terminal.ErrNotFound, id)
	}
	return t, nil
}

// List returns all terminals in creation order.
func (f *Fake) List(context.Context) []terminal.Terminal {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]terminal.Terminal, 0, len(f.terms))
	for _, t := range f.terms {
		out = append(out, t.info)
	}
	slices.SortFunc(out, func(a, b terminal.Terminal) int { return a.Pid - b.Pid })
	return out
}

// Get returns one terminal.
func (f *Fake) Get(_ context.Context, id string) (terminal.Terminal, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	t, err := f.get(id)
	if err != nil {
		return terminal.Terminal{}, err
	}
	return t.info, nil
}

// Write records input; see Written.
func (f *Fake) Write(_ context.Context, id string, data []byte) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	t, err := f.get(id)
	if err != nil {
		return err
	}
	if t.info.State == terminal.StateExited {
		return terminal.ErrExited
	}
	t.written = append(t.written, data...)
	return nil
}

// Resize updates the size and notifies subscribers.
func (f *Fake) Resize(_ context.Context, id string, cols, rows uint16) error {
	if cols == 0 || rows == 0 {
		return fmt.Errorf("%w: size %dx%d", terminal.ErrInvalidSpec, cols, rows)
	}
	return f.update(id, func(t *fakeTerm) []terminal.AttachEvent {
		t.info.Cols, t.info.Rows = cols, rows
		return []terminal.AttachEvent{{Resized: &terminal.Size{Cols: cols, Rows: rows}}}
	})
}

// Kill exits a running terminal with code 129 (SIGHUP).
func (f *Fake) Kill(_ context.Context, id string) error {
	f.mu.Lock()
	t, err := f.get(id)
	running := err == nil && t.info.State == terminal.StateRunning
	f.mu.Unlock()
	if err != nil || !running {
		return err
	}
	return f.Exit(id, 128+1)
}

// Remove forgets an exited terminal.
func (f *Fake) Remove(_ context.Context, id string) error {
	f.mu.Lock()
	t, err := f.get(id)
	if err != nil {
		f.mu.Unlock()
		return err
	}
	if t.info.State == terminal.StateRunning {
		f.mu.Unlock()
		return terminal.ErrRunning
	}
	for ch := range t.subs {
		close(ch)
	}
	t.subs = map[chan terminal.AttachEvent]struct{}{}
	delete(f.terms, id)
	f.mu.Unlock()
	bus.Publish(f.bus, terminal.TerminalRemoved{ID: id})
	return nil
}

// Attach sends a snapshot (all output so far) and then live events. Channels hold 1024
// events; like the real store, a subscriber that falls that far behind is dropped.
// The Observer sees the subscriber count after each attach and detach (while the
// terminal is running), as with the real store.
func (f *Fake) Attach(ctx context.Context, id string) (<-chan terminal.AttachEvent, error) {
	f.mu.Lock()
	t, err := f.get(id)
	if err != nil {
		f.mu.Unlock()
		return nil, err
	}
	ch := make(chan terminal.AttachEvent, 1024)
	ch <- terminal.AttachEvent{Snapshot: &terminal.Snapshot{
		Data: slices.Clone(t.output), Cols: t.info.Cols, Rows: t.info.Rows, AltScreen: t.info.AltScreen,
	}}
	if t.info.State == terminal.StateExited {
		ch <- terminal.AttachEvent{Exited: &terminal.Exit{Code: t.info.ExitCode}}
	}
	t.subs[ch] = struct{}{}
	f.unlockObservingAttached(t, true)
	go func() {
		<-ctx.Done()
		f.mu.Lock()
		_, ok := t.subs[ch]
		if ok {
			delete(t.subs, ch)
			close(ch)
		}
		f.unlockObservingAttached(t, ok)
	}()
	return ch, nil
}

// Attached returns the number of Attach subscribers of a terminal.
func (f *Fake) Attached(id string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	if t, ok := f.terms[id]; ok {
		return len(t.subs)
	}
	return 0
}

// ScreenText returns all output so far.
func (f *Fake) ScreenText(_ context.Context, id string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	t, err := f.get(id)
	if err != nil {
		return "", err
	}
	return string(t.output), nil
}

// ScrollbackText returns all output so far.
func (f *Fake) ScrollbackText(_ context.Context, id string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	t, err := f.get(id)
	if err != nil {
		return "", err
	}
	return string(t.output), nil
}

// Text returns lines of all output so far, each as one row.
func (f *Fake) Text(_ context.Context, id string, o terminal.TextOptions) (terminal.Text, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	t, err := f.get(id)
	if err != nil {
		return terminal.Text{}, err
	}
	rows := strings.Split(strings.ReplaceAll(string(t.output), "\r\n", "\n"), "\n")
	out := terminal.Text{End: len(rows), Total: len(rows)}
	if o.Before > 0 {
		out.End = min(o.Before, len(rows))
	}
	out.Start = max(out.End-cmp.Or(o.Rows, int(t.info.Rows)), 0)
	out.Text = strings.TrimRight(strings.Join(rows[out.Start:out.End], "\n"), "\n")
	return out, nil
}

// BracketedPaste reports mode 2004 as the last ESC[?2004h or ESC[?2004l Emit sent left it.
func (f *Fake) BracketedPaste(_ context.Context, id string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	t, err := f.get(id)
	if err != nil {
		return false, err
	}
	return t.paste, nil
}

// AtPrompt reports a running terminal with no Foreground (SetFacts) as at its prompt.
func (f *Fake) AtPrompt(_ context.Context, id string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	t, err := f.get(id)
	if err != nil {
		return false, err
	}
	return t.info.State == terminal.StateRunning && t.info.Foreground == "", nil
}

// Watch merges bus events like the real store.
func (f *Fake) Watch(ctx context.Context) (<-chan terminal.Event, error) {
	return terminal.WatchBus(ctx, f.bus), nil
}

// ---- test controls ----

// Emit appends program output, forwards it to attached subscribers, and then calls
// the terminal's Observer (if any) with the chunk. TextChanged is published at once.
func (f *Fake) Emit(id string, data []byte) error {
	data = slices.Clone(data)
	if err := f.apply(id, false, func(t *fakeTerm) []terminal.AttachEvent {
		t.output = append(t.output, data...)
		on, off := bytes.LastIndex(data, []byte("\x1b[?2004h")), bytes.LastIndex(data, []byte("\x1b[?2004l"))
		if on != off {
			t.paste = on > off
		}
		return []terminal.AttachEvent{{Output: data}}
	}); err != nil {
		return err
	}
	bus.Publish(f.bus, terminal.TextChanged{ID: id})
	f.observe(id, terminal.ObserveEvent{Output: data})
	return nil
}

// SetTitle sets the title, publishes an update, and notifies the Observer.
func (f *Fake) SetTitle(id, title string) error {
	if err := f.update(id, func(t *fakeTerm) []terminal.AttachEvent { t.info.Title = title; return nil }); err != nil {
		return err
	}
	f.observe(id, terminal.ObserveEvent{Title: &title})
	return nil
}

// SetLabels implements terminal.Store.
func (f *Fake) SetLabels(_ context.Context, id string, labels map[string]string) (terminal.Terminal, error) {
	if err := f.update(id, func(t *fakeTerm) []terminal.AttachEvent { t.info.Labels = maps.Clone(labels); return nil }); err != nil {
		return terminal.Terminal{}, err
	}
	return f.Get(context.Background(), id)
}

// SetFacts sets what the terminal's process is doing (Terminal.LiveCwd, Foreground,
// LastCommand), as the real store reads it from the process table, and publishes it.
func (f *Fake) SetFacts(id, liveCwd, foreground, lastCommand string) error {
	return f.update(id, func(t *fakeTerm) []terminal.AttachEvent {
		t.info.LiveCwd, t.info.Foreground, t.info.LastCommand = liveCwd, foreground, lastCommand
		return nil
	})
}

// Exit marks a terminal exited with code and notifies the Observer.
func (f *Fake) Exit(id string, code int) error {
	if err := f.update(id, func(t *fakeTerm) []terminal.AttachEvent {
		t.info.State = terminal.StateExited
		t.info.ExitCode = code
		t.info.ExitedAt = f.Now()
		return []terminal.AttachEvent{{Exited: &terminal.Exit{Code: code}}}
	}); err != nil {
		return err
	}
	f.observe(id, terminal.ObserveEvent{Exited: &terminal.Exit{Code: code}})
	return nil
}

// observe calls the terminal's Observer outside the lock, like the real store calls
// it on the actor goroutine.
func (f *Fake) observe(id string, ev terminal.ObserveEvent) {
	f.mu.Lock()
	t, ok := f.terms[id]
	var obs terminal.Observer
	if ok {
		obs = t.spec.Observer
	}
	f.mu.Unlock()
	if obs != nil {
		f.obsMu.Lock()
		defer f.obsMu.Unlock()
		obs(id, ev)
	}
}

// unlockObservingAttached releases f.mu (held by the caller) and, if changed and the
// terminal is still running, tells its Observer the subscriber count. The count is
// taken and the observer slot reserved before mu is released, so a later event cannot
// overtake the notification.
func (f *Fake) unlockObservingAttached(t *fakeTerm, changed bool) {
	obs := t.spec.Observer
	if !changed || obs == nil || t.info.State != terminal.StateRunning {
		f.mu.Unlock()
		return
	}
	n, id := len(t.subs), t.info.ID
	f.obsMu.Lock()
	f.mu.Unlock()
	defer f.obsMu.Unlock()
	obs(id, terminal.ObserveEvent{Attached: &n})
}

// Written returns all input written to a terminal.
func (f *Fake) Written(id string) []byte {
	f.mu.Lock()
	defer f.mu.Unlock()
	if t, ok := f.terms[id]; ok {
		return slices.Clone(t.written)
	}
	return nil
}

// Spec returns the spec a terminal was created with.
func (f *Fake) Spec(id string) (terminal.Spec, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	t, ok := f.terms[id]
	if !ok {
		return terminal.Spec{}, false
	}
	return t.spec, true
}

func (f *Fake) update(id string, fn func(*fakeTerm) []terminal.AttachEvent) error {
	return f.apply(id, true, fn)
}

// apply runs fn under the lock, delivers its events like the real store (a subscriber
// whose buffer is nearly full gets Dropped and is closed), and optionally publishes.
func (f *Fake) apply(id string, publish bool, fn func(*fakeTerm) []terminal.AttachEvent) error {
	f.mu.Lock()
	t, err := f.get(id)
	if err != nil {
		f.mu.Unlock()
		return err
	}
	dropped := false
	for _, ev := range fn(t) {
		for ch := range t.subs {
			if len(ch) >= cap(ch)-1 {
				ch <- terminal.AttachEvent{Dropped: true}
				close(ch)
				delete(t.subs, ch)
				dropped = true
				continue
			}
			ch <- ev
		}
	}
	info := t.info
	f.unlockObservingAttached(t, dropped)
	if publish {
		bus.Publish(f.bus, terminal.TerminalUpdated{Terminal: info})
	}
	return nil
}

package undo

import (
	"cmp"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// Rules are what the commands say of their own undos, for what the store does by itself: the
// sweep and the start. internal/command's registry has them, by the undo's command.
type Rules interface {
	// Stands is how the thing of p stands now, beside the change that u took, with what
	// changed it when it Moved.
	Stands(ctx context.Context, u Undo, p Part) (Where, string)
	// Finish does to the thing of p what the change would have done at once, had it had no
	// undo, once u ends unused: only where the thing still stands as the change left it.
	Finish(ctx context.Context, u Undo, p Part)
}

// Options configure a Manager.
type Options struct {
	DB  *sql.DB
	Bus *bus.Bus
	Log *slog.Logger
	// Now is the clock; nil for time.Now.
	Now func() time.Time
}

// Manager keeps the undos, in the daemon's database.
type Manager struct {
	opts Options
	log  *slog.Logger
	// mu orders what changes a state, so that a row is read and written in one step.
	mu    sync.Mutex
	rules Rules
}

// New returns a Manager over o.DB, whose migrations made the undos table.
func New(o Options) *Manager {
	log := o.Log
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	return &Manager{opts: o, log: log}
}

// SetRules gives the store the commands' rules. Call it before Settle.
func (m *Manager) SetRules(r Rules) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.rules = r
}

func (m *Manager) now() time.Time { return m.opts.Now() }

func (m *Manager) changed(u Undo) {
	if m.opts.Bus != nil {
		bus.Publish(m.opts.Bus, Changed{ID: u.ID, Principal: u.Principal})
	}
}

// Plan is what a call will record once its act writes: all of an Undo but its id and parts.
type Plan struct {
	Command, Principal   string
	Class                Class
	Action, Label, Loses string
	// For is how long it lives: 0 for For, below 0 for as long as what it puts back.
	For time.Duration
}

// Recorder is how one call records its undo (Record), which the registry hands its command's
// Run in the context (WithRecorder).
type Recorder struct {
	m    *Manager
	plan Plan
	mu   sync.Mutex
	// id is the undo written, "" before.
	id string
	// vouched: the call's question went because of this undo, so it may not go on without one.
	vouched bool
	warning string
}

// Recorder is a recorder of p for one call.
func (m *Manager) Recorder(p Plan) *Recorder {
	p.Action = cmp.Or(p.Action, "Undo")
	return &Recorder{m: m, plan: p}
}

// Vouch says that the call's question went because of this undo: parts too large to record
// then fail the act (ErrTooLarge) rather than let it go on without its question and its undo.
func (r *Recorder) Vouch() {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.vouched = true
	r.mu.Unlock()
}

// Class is the class of what r records.
func (r *Recorder) Class() Class { return r.plan.Class }

type recorderKey struct{}

// WithRecorder is ctx for a call that records its undo with r; nil for one that records none,
// which also hides an outer call's recorder from a call that a command makes.
func WithRecorder(ctx context.Context, r *Recorder) context.Context {
	return context.WithValue(ctx, recorderKey{}, r)
}

// From is the recorder of ctx's call, nil for none.
func From(ctx context.Context) *Recorder {
	r, _ := ctx.Value(recorderKey{}).(*Recorder)
	return r
}

// Record writes the undo of ctx's call in tx, the transaction of its act, with a part for each
// thing the act touched. A call that records none, or no parts, writes nothing. Parts over
// MaxParts write nothing, and the call goes on without an undo, with a warning (Made); for a
// call whose question went because of its undo (Vouch), it is ErrTooLarge, and the act fails.
func Record(ctx context.Context, tx *sql.Tx, parts ...Part) error {
	r := From(ctx)
	if r == nil || len(parts) == 0 {
		return nil
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.id != "" {
		return fmt.Errorf("undo: %s recorded twice in one call", r.plan.Command)
	}
	raw, err := json.Marshal(parts)
	if err != nil {
		return fmt.Errorf("undo: record %s: %w", r.plan.Command, err)
	}
	if len(raw) > MaxParts {
		if r.vouched {
			return fmt.Errorf("%w: what it changes is over %d KiB, so it asks first: run it again and answer its question", ErrTooLarge, MaxParts>>10)
		}
		r.warning = "this cannot be undone: too large to record"
		return nil
	}
	now := r.m.now()
	var expires int64
	switch {
	case r.plan.For == 0:
		expires = now.Add(For).UnixMilli()
	case r.plan.For > 0:
		expires = now.Add(r.plan.For).UnixMilli()
	}
	id := newID()
	if _, err := tx.ExecContext(ctx, `INSERT INTO undos (id, command, principal, class, action, label, loses, parts, state, created_at, expires_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, r.plan.Command, r.plan.Principal, string(r.plan.Class), r.plan.Action, r.plan.Label,
		r.plan.Loses, string(raw), string(Live), now.UnixMilli(), expires); err != nil {
		return fmt.Errorf("undo: record %s: %w", r.plan.Command, err)
	}
	r.id = id
	return nil
}

// Warn says why the call goes on without an undo, such as a Prepare that failed.
func (r *Recorder) Warn(w string) {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.warning = w
	r.mu.Unlock()
}

// Made is the undo that the call recorded, once its act committed, or nil; and a warning for
// the caller, "" for none. It is announced, and the oldest live undos of its principal past
// MaxLive end as if their time had run out.
func (r *Recorder) Made(ctx context.Context) (*Undo, string) {
	if r == nil {
		return nil, ""
	}
	r.mu.Lock()
	id, warning := r.id, r.warning
	r.mu.Unlock()
	if id == "" {
		return nil, warning
	}
	m := r.m
	m.mu.Lock()
	u, err := m.get(ctx, id)
	if err != nil { // the act's transaction did not commit after all
		m.mu.Unlock()
		return nil, warning
	}
	over := m.overBound(ctx, u.Principal)
	m.mu.Unlock()
	m.changed(u)
	for _, o := range over {
		m.expire(ctx, o)
	}
	return &u, warning
}

// overBound is the live undos of principal past MaxLive, the oldest first. m.mu is held.
func (m *Manager) overBound(ctx context.Context, principal string) []Undo {
	all, err := m.query(ctx, `WHERE state = ? AND principal = ? ORDER BY created_at DESC, rowid DESC`, string(Live), principal)
	if err != nil {
		m.log.Warn("undo: list for the bound", "principal", principal, "err", err)
		return nil
	}
	if len(all) <= MaxLive {
		return nil
	}
	over := all[MaxLive:]
	slices.Reverse(over)
	return over
}

// Get is the live undo id, when by may use it (May).
func (m *Manager) Get(ctx context.Context, id, by string) (Undo, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	u, err := m.get(ctx, id)
	if err != nil {
		return Undo{}, err
	}
	return u, m.usable(u, by)
}

// usable is why by may not use u now, nil when it may.
func (m *Manager) usable(u Undo, by string) error {
	switch {
	case !May(by, u.Principal):
		return ErrNotFound // the same as none, so that a thread learns nothing of others' undos
	case u.State == Used || u.State == Running:
		return ErrUsed
	case u.State == Expired || u.State == Live && !u.ExpiresAt.IsZero() && !m.now().Before(u.ExpiresAt):
		return &ExpiredError{At: ranOut(u)}
	case u.State != Live:
		return ErrNotFound
	}
	return nil
}

// List is the live undos that by may use, the newest first.
func (m *Manager) List(ctx context.Context, by string) ([]Undo, error) {
	if by == "" {
		return nil, nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	where, args := `WHERE state = ?`, []any{string(Live)}
	if by != User {
		where, args = where+` AND principal = ?`, append(args, by)
	}
	all, err := m.query(ctx, where+` ORDER BY created_at DESC, rowid DESC`, args...)
	if err != nil {
		return nil, err
	}
	now := m.now()
	return slices.DeleteFunc(all, func(u Undo) bool { return !u.ExpiresAt.IsZero() && !now.Before(u.ExpiresAt) }), nil
}

// Take moves the live undo id to running for by, in the step that checks it: a second press,
// or two at once, gets ErrUsed. End says how it ended.
func (m *Manager) Take(ctx context.Context, id, by string) (Undo, error) {
	m.mu.Lock()
	u, err := m.get(ctx, id)
	if err == nil {
		err = m.usable(u, by)
	}
	if err == nil {
		err = m.move(ctx, u.ID, Live, Running, false)
	}
	m.mu.Unlock()
	if err != nil {
		return Undo{}, err
	}
	u.State = Running
	m.changed(u)
	return u, nil
}

// End ends the undo id that Take took: live again with left, the parts that are still to put
// back (refused for a reason that may pass), where there are any; used else. One whose time ran
// out meanwhile is used all the same.
func (m *Manager) End(ctx context.Context, id string, left []Part) error {
	m.mu.Lock()
	u, err := m.get(ctx, id)
	if err == nil {
		to := Used
		if len(left) > 0 && (u.ExpiresAt.IsZero() || m.now().Before(u.ExpiresAt)) {
			to = Live
		}
		if to == Live && len(left) != len(u.Parts) {
			err = m.keep(ctx, id, left)
		}
		if err == nil {
			err = m.move(ctx, id, Running, to, to == Used)
		}
		u.State = to
	}
	m.mu.Unlock()
	if err != nil {
		return err
	}
	m.changed(u)
	return nil
}

// Sweep ends the live undos whose time ran out, finishing what they held (Rules.Finish), and
// forgets the ones that ended more than a day ago. The daemon runs it at start and each minute.
func (m *Manager) Sweep(ctx context.Context) {
	m.mu.Lock()
	now := m.now().UnixMilli()
	due, err := m.query(ctx, `WHERE state = ? AND expires_at > 0 AND expires_at <= ? ORDER BY created_at`, string(Live), now)
	if err != nil {
		m.log.Warn("undo: sweep", "err", err)
	}
	if _, err := m.opts.DB.ExecContext(ctx, `DELETE FROM undos WHERE state IN (?, ?) AND ended_at > 0 AND ended_at <= ?`,
		string(Used), string(Expired), m.now().Add(-kept).UnixMilli()); err != nil {
		m.log.Warn("undo: forget the ended", "err", err)
	}
	m.mu.Unlock()
	for _, u := range due {
		m.expire(ctx, u)
	}
}

// expire ends u unused: its state first, so that no press can take it meanwhile, then what it
// held is finished where it still stands as the change left it.
func (m *Manager) expire(ctx context.Context, u Undo) {
	m.mu.Lock()
	err := m.move(ctx, u.ID, Live, Expired, true)
	rules := m.rules
	m.mu.Unlock()
	if err != nil {
		return // taken meanwhile
	}
	u.State = Expired
	m.finish(ctx, rules, u)
	m.changed(u)
}

func (m *Manager) finish(ctx context.Context, rules Rules, u Undo) {
	if rules == nil {
		return
	}
	for _, p := range u.Parts {
		if w, _ := rules.Stands(ctx, u, p); w == AsLeft {
			rules.Finish(ctx, u, p)
		}
	}
}

// Settle puts right what a crash left, before the daemon serves anything:
//   - A pending undo keeps the parts whose act happened (the thing stands as the act leaves
//     it), and becomes live; one with none left goes.
//   - A running undo is done for the parts that are back as before, live again for those
//     still as the change left them, and refused for the rest. It is live again while a part
//     is; else used.
//
// Then it sweeps, so that one whose time ran out meanwhile ends as any other does: a crash
// gives no undo more time, and what it holds is finished.
func (m *Manager) Settle(ctx context.Context) {
	m.mu.Lock()
	rules := m.rules
	open, err := m.query(ctx, `WHERE state IN (?, ?) ORDER BY created_at`, string(Pending), string(Running))
	m.mu.Unlock()
	if err != nil {
		m.log.Warn("undo: settle", "err", err)
	}
	for _, u := range open {
		var left []Part
		for _, p := range u.Parts {
			w, why := AsLeft, ""
			if rules != nil {
				w, why = rules.Stands(ctx, u, p)
			}
			switch w {
			case AsLeft:
				left = append(left, p)
			case AsBefore: // pending: the act did not happen; running: it was put back
			default:
				m.log.Warn("undo: a part that a crash left is neither as before nor as left", "undo", u.ID, "command", u.Command, "part", p.ID, "state", u.State, "found", why)
			}
		}
		m.settled(ctx, u, left)
	}
	m.Sweep(ctx)
}

// settled writes what Settle found for u: left are its parts that are still to put back.
func (m *Manager) settled(ctx context.Context, u Undo, left []Part) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var err error
	switch {
	case len(left) == 0 && u.State == Pending:
		_, err = m.opts.DB.ExecContext(ctx, `DELETE FROM undos WHERE id = ?`, u.ID)
	case len(left) == 0:
		_, err = m.opts.DB.ExecContext(ctx, `UPDATE undos SET state = ?, ended_at = ? WHERE id = ?`, string(Used), m.now().UnixMilli(), u.ID)
	default:
		raw, _ := json.Marshal(left)
		_, err = m.opts.DB.ExecContext(ctx, `UPDATE undos SET state = ?, parts = ? WHERE id = ?`, string(Live), string(raw), u.ID)
	}
	if err != nil {
		m.log.Warn("undo: settle", "undo", u.ID, "err", err)
	}
}

// keep makes left the parts of the running undo id. m.mu is held.
func (m *Manager) keep(ctx context.Context, id string, left []Part) error {
	raw, err := json.Marshal(left)
	if err != nil {
		return fmt.Errorf("undo: keep %s: %w", id, err)
	}
	if _, err := m.opts.DB.ExecContext(ctx, `UPDATE undos SET parts = ? WHERE id = ? AND state = ?`, string(raw), id, string(Running)); err != nil {
		return fmt.Errorf("undo: keep %s: %w", id, err)
	}
	return nil
}

// move changes id's state from from to to, refusing (ErrUsed) when it is not in from. ended
// stamps the time it ended. m.mu is held.
func (m *Manager) move(ctx context.Context, id string, from, to State, ended bool) error {
	q, args := `UPDATE undos SET state = ? WHERE id = ? AND state = ?`, []any{string(to), id, string(from)}
	if ended {
		q, args = `UPDATE undos SET state = ?, ended_at = ? WHERE id = ? AND state = ?`, []any{string(to), m.now().UnixMilli(), id, string(from)}
	}
	res, err := m.opts.DB.ExecContext(ctx, q, args...)
	if err != nil {
		return fmt.Errorf("undo: %s to %s: %w", id, to, err)
	}
	if n, err := res.RowsAffected(); err != nil || n != 1 {
		return ErrUsed
	}
	return nil
}

// get is the undo id in any state. m.mu is held.
func (m *Manager) get(ctx context.Context, id string) (Undo, error) {
	all, err := m.query(ctx, `WHERE id = ?`, id)
	if err != nil {
		return Undo{}, err
	}
	if len(all) == 0 {
		return Undo{}, ErrNotFound
	}
	return all[0], nil
}

func (m *Manager) query(ctx context.Context, where string, args ...any) ([]Undo, error) {
	rows, err := m.opts.DB.QueryContext(ctx, `SELECT id, command, principal, class, action, label, loses, parts, state, created_at, expires_at, ended_at FROM undos `+where, args...)
	if err != nil {
		return nil, fmt.Errorf("undo: read: %w", err)
	}
	defer rows.Close()
	var out []Undo
	for rows.Next() {
		var (
			u                         Undo
			class, state, parts       string
			created, expires, endedAt int64
		)
		if err := rows.Scan(&u.ID, &u.Command, &u.Principal, &class, &u.Action, &u.Label, &u.Loses, &parts, &state, &created, &expires, &endedAt); err != nil {
			return nil, fmt.Errorf("undo: read: %w", err)
		}
		u.Class, u.State = Class(class), State(state)
		u.CreatedAt = time.UnixMilli(created)
		if expires > 0 {
			u.ExpiresAt = time.UnixMilli(expires)
		}
		if endedAt > 0 {
			u.EndedAt = time.UnixMilli(endedAt)
		}
		if err := json.Unmarshal([]byte(parts), &u.Parts); err != nil {
			m.log.Warn("undo: parts do not read", "undo", u.ID, "err", err)
			continue
		}
		out = append(out, u)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("undo: read: %w", err)
	}
	return out, nil
}

// newID is a new undo's id: "u-" and 12 hex digits, random, so that no undo's id is another's later.
func newID() string {
	var b [6]byte
	_, _ = rand.Read(b[:]) // never fails (crypto/rand)
	return "u-" + hex.EncodeToString(b[:])
}

// IsGone reports whether err says that an undo cannot be used any more, or never could.
func IsGone(err error) bool {
	return errors.Is(err, ErrNotFound) || errors.Is(err, ErrUsed) || errors.Is(err, ErrExpired)
}

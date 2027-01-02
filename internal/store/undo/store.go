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
	// undo, once u ends with p not put back: it ran out, was pushed out by newer ones, or was
	// used and p refused for good or kept until its time ran out. Only where the thing still
	// stands as the change left it. It must be safe to run twice: a crash after it and before
	// the undo's parts are erased has Settle run it again.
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
	// onUndone is told of an undo that ended with everything back (OnUndone).
	onUndone func(ctx context.Context, u Undo)
	// stands is where each live undo without an expiry stood at the last Recheck, by id.
	standsMu sync.Mutex
	stands   map[string]Standing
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
	// pending: it was written before its act (RecordPending), and Happened has not made it live.
	pending bool
	// failed: its act happened, but it could not be made live: no undo is offered, and Settle
	// looks at it at the next start.
	failed bool
	// vouched: the call's question went because of this undo, so it may not go on without one.
	vouched bool
	// dropped: a later write's parts took the undo over MaxParts, and it was deleted: the call
	// records no more, as an undo of only some of what it did would mislead.
	dropped bool
	// unkept are the parts handed to Record that no undo keeps (too large): what they hold back
	// is finished once the act ends (Made), as it would have been at once without an undo.
	unkept  []Part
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

// Vouched reports whether the call's question went because of this undo (Vouch): an act that
// finds more to take than its undo was prepared for then refuses rather than take it unasked.
func (r *Recorder) Vouched() bool {
	if r == nil {
		return false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.vouched
}

// Holds reports whether ctx's call has written its pending undo (RecordPending) and not ended
// it yet: what the act holds back for that undo, rather than do at once, it may hold only then.
func Holds(ctx context.Context) bool {
	r := From(ctx)
	if r == nil {
		return false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.pending
}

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

// Recorded is the id of the undo that ctx's call wrote, pending or live; "" for none. For a change
// that shows its own undo, as a theme card does, before the call's answer carries it.
func Recorded(ctx context.Context) string {
	r := From(ctx)
	if r == nil {
		return ""
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.id
}

// Record writes the undo of ctx's call in tx, the transaction of its act, with a part for each
// thing the act touched. A call that records none, or no parts, writes nothing. Parts over
// MaxParts write nothing, and the call goes on without an undo, with a warning (Made); for a
// call whose question went because of its undo (Vouch), it is ErrTooLarge, and the act fails.
//
// A call whose act is several writes (thread.edit's fields, a move of several threads) records
// in each write's transaction: a later Record adds its parts to the undo that an earlier one
// wrote, so that the call has one undo, of what it did so far, whatever stops it.
func Record(ctx context.Context, tx *sql.Tx, parts ...Part) error {
	r := From(ctx)
	if r == nil || len(parts) == 0 {
		return nil
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.dropped {
		r.unkept = append(r.unkept, parts...)
		return nil
	}
	if r.id == "" || r.pending {
		return r.write(ctx, tx, Live, parts)
	}
	var raw string
	switch err := tx.QueryRowContext(ctx, `SELECT parts FROM undos WHERE id = ? AND state = ?`, r.id, string(Live)).Scan(&raw); {
	case errors.Is(err, sql.ErrNoRows):
		// The earlier write did not commit, or the undo was taken meanwhile: this one starts anew.
		r.id = ""
		return r.write(ctx, tx, Live, parts)
	case err != nil:
		return fmt.Errorf("undo: record %s: %w", r.plan.Command, err)
	}
	var before []Part
	if err := json.Unmarshal([]byte(raw), &before); err != nil {
		return fmt.Errorf("undo: record %s: %w", r.plan.Command, err)
	}
	all, err := json.Marshal(append(before, parts...))
	if err != nil {
		return fmt.Errorf("undo: record %s: %w", r.plan.Command, err)
	}
	if len(all) > MaxParts {
		if r.vouched {
			return fmt.Errorf("%w: what it changes is over %d KiB, so it asks first: run it again and answer its question", ErrTooLarge, MaxParts>>10)
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM undos WHERE id = ?`, r.id); err != nil {
			return fmt.Errorf("undo: record %s: %w", r.plan.Command, err)
		}
		r.dropped = true
		r.unkept = append(append(r.unkept, before...), parts...)
		r.warning = "this cannot be undone: too large to record"
		return nil
	}
	if _, err := tx.ExecContext(ctx, `UPDATE undos SET parts = ? WHERE id = ?`, string(all), r.id); err != nil {
		return fmt.Errorf("undo: record %s: %w", r.plan.Command, err)
	}
	return nil
}

// RecordPending writes the undo of ctx's call before an act that touches the disk or GitHub, which
// no transaction of the daemon's database can hold, with a part for each thing the act is
// about to touch. It is written pending, in a transaction of its own, so that a crash during
// the act leaves a record that Settle looks at. Happened ends it once the act ended. As Record,
// it writes nothing for a call that records none, or for parts over MaxParts.
//
// A pending undo is not listed, cannot be taken and does not count towards MaxLive.
func RecordPending(ctx context.Context, parts ...Part) error {
	r := From(ctx)
	if r == nil || len(parts) == 0 {
		return nil
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := r.write(ctx, r.m.opts.DB, Pending, parts); err != nil || r.id == "" {
		return err
	}
	r.pending = true
	return nil
}

// Happened ends the pending undo of ctx's call (RecordPending) with the parts whose act happened, as
// Pending wrote them: an act on several things can end halfway. With none, nothing happened
// and the undo goes. With some, it is live with those, and its time runs from now.
//
// The act stands whatever this finds, and the call succeeds: an undo that cannot be made live
// is not offered (Made), and Settle looks at it at the next start.
func Happened(ctx context.Context, parts ...Part) {
	r := From(ctx)
	if r == nil {
		return
	}
	ctx = context.WithoutCancel(ctx) // the act happened, though its caller may have gone
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.pending {
		return
	}
	r.pending = false
	m := r.m
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(parts) == 0 {
		if _, err := m.opts.DB.ExecContext(ctx, `DELETE FROM undos WHERE id = ? AND state = ?`, r.id, string(Pending)); err != nil {
			m.log.Warn("undo: a pending undo whose act did not happen stays for the next start", "undo", r.id, "command", r.plan.Command, "err", err)
		}
		r.id = ""
		return
	}
	err := r.live(ctx, parts)
	if err != nil {
		m.log.Warn("undo: not made live after its act: the next start looks at it", "undo", r.id, "command", r.plan.Command, "err", err)
		r.failed = true
		r.warning = "this cannot be undone now: its record was not saved"
	}
}

// live makes the pending undo live with parts, its time from now. r.mu and m.mu are held.
func (r *Recorder) live(ctx context.Context, parts []Part) error {
	raw, err := json.Marshal(parts)
	if err != nil {
		return err
	}
	expires := r.expires(r.m.now())
	res, err := r.m.opts.DB.ExecContext(ctx, `UPDATE undos SET state = ?, parts = ?, expires_at = ? WHERE id = ? AND state = ?`,
		string(Live), string(raw), expires, r.id, string(Pending))
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n != 1 {
		return cmp.Or(err, errors.New("it is no longer pending"))
	}
	return nil
}

// expires is when an undo made at now runs out, as unix milliseconds; 0 for one that lasts as
// long as what it puts back.
func (r *Recorder) expires(now time.Time) int64 {
	switch {
	case r.plan.For == 0:
		return now.Add(For).UnixMilli()
	case r.plan.For > 0:
		return now.Add(r.plan.For).UnixMilli()
	}
	return 0
}

// execer is a transaction, or the database for a statement of its own.
type execer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

// write inserts the undo in state with parts. r.mu is held.
func (r *Recorder) write(ctx context.Context, db execer, state State, parts []Part) error {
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
		r.unkept = append(r.unkept, parts...)
		return nil
	}
	now := r.m.now()
	id := newID()
	// A pending undo's time is written too, for Settle: a crash gives no undo more time.
	if _, err := db.ExecContext(ctx, `INSERT INTO undos (id, command, principal, class, action, label, loses, parts, state, created_at, expires_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, r.plan.Command, r.plan.Principal, string(r.plan.Class), r.plan.Action, r.plan.Label,
		r.plan.Loses, string(raw), string(state), now.UnixMilli(), r.expires(now)); err != nil {
		return fmt.Errorf("undo: record %s: %w", r.plan.Command, err)
	}
	r.id = id
	return nil
}

// Forget deletes what the call recorded so far, for a command that put back all it had done
// itself (thread.edit, when one of its changes fails): nothing is left to take back. A call
// that put back only some keeps its undo.
func (r *Recorder) Forget(ctx context.Context) {
	if r == nil {
		return
	}
	r.mu.Lock()
	id := r.id
	r.id = ""
	r.mu.Unlock()
	if id == "" {
		return
	}
	m := r.m
	m.mu.Lock()
	_, err := m.opts.DB.ExecContext(context.WithoutCancel(ctx), `DELETE FROM undos WHERE id = ? AND state = ?`, id, string(Live))
	m.mu.Unlock()
	if err != nil {
		m.log.Warn("undo: forget", "undo", id, "err", err)
		return
	}
	m.changed(Undo{ID: id, Principal: r.plan.Principal})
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
	ctx = context.WithoutCancel(ctx) // the act happened: the bound holds though its caller went
	r.mu.Lock()
	id, warning, unkept := r.id, r.warning, r.unkept
	r.unkept = nil
	if r.pending || r.failed {
		id = "" // its act did not end, or it could not be made live
	}
	r.mu.Unlock()
	m := r.m
	if len(unkept) > 0 {
		m.mu.Lock()
		rules := m.rules
		m.mu.Unlock()
		m.finish(ctx, rules, Undo{Command: r.plan.Command, Principal: r.plan.Principal, Label: r.plan.Label, Parts: unkept})
	}
	if id == "" {
		return nil, warning
	}
	m.mu.Lock()
	u, err := m.get(ctx, id)
	if err != nil || u.State != Live { // the act's transaction did not commit after all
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

// overBound is the live undos of principal past MaxLive, the oldest first. Those with an expiry and
// those without are counted apart: one that lasts as long as what it puts back (a theme card's)
// never ends one of the principal's short ones, and they cannot pile up either. m.mu is held.
func (m *Manager) overBound(ctx context.Context, principal string) []Undo {
	var over []Undo
	for _, lasting := range []string{`expires_at > 0`, `expires_at = 0`} {
		all, err := m.query(ctx, `WHERE state = ? AND principal = ? AND `+lasting+` ORDER BY created_at DESC, rowid DESC`, string(Live), principal)
		if err != nil {
			m.log.Warn("undo: list for the bound", "principal", principal, "err", err)
			continue
		}
		if len(all) > MaxLive {
			over = append(over, all[MaxLive:]...)
		}
	}
	slices.SortFunc(over, func(a, b Undo) int { return a.CreatedAt.Compare(b.CreatedAt) })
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

// List is the live undos that by may use, the newest first. One without an expiry says where what
// it took stands (Undo.Stands).
func (m *Manager) List(ctx context.Context, by string) ([]Undo, error) {
	if by == "" {
		return nil, nil
	}
	m.mu.Lock()
	where, args := `WHERE state = ?`, []any{string(Live)}
	if by != User {
		where, args = where+` AND principal = ?`, append(args, by)
	}
	all, err := m.query(ctx, where+` ORDER BY created_at DESC, rowid DESC`, args...)
	rules := m.rules
	m.mu.Unlock()
	if err != nil {
		return nil, err
	}
	now := m.now()
	all = slices.DeleteFunc(all, func(u Undo) bool { return !u.ExpiresAt.IsZero() && !now.Before(u.ExpiresAt) })
	// Out of m.mu: a command's Stands reads its own store.
	for i := range all {
		if all[i].ExpiresAt.IsZero() {
			s := standing(ctx, rules, all[i])
			all[i].Stands = &s
		}
	}
	return all, nil
}

// Holding is every principal's undos that may still be taken back: the live ones, their time
// run out or not until the sweep ends them, and those running now. What they hold back, such
// as an archive's worktree, waits for their end.
func (m *Manager) Holding(ctx context.Context) ([]Undo, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.query(ctx, `WHERE state IN (?, ?)`, string(Live), string(Running))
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
// out meanwhile is used all the same. The parts that it neither put back nor keeps, refused for
// good or kept until its time ran out, are finished as at expiry where they still stand as the
// change left them: before a live one drops them, while it is still running and no press can take
// it (a crash in between leaves it running, and Settle makes it live with what still stands as
// left); after a used one ends (ended).
func (m *Manager) End(ctx context.Context, id string, left []Part) error {
	ctx = context.WithoutCancel(ctx) // the way back ran: what it did is written though its caller went
	m.mu.Lock()
	rules := m.rules
	u, err := m.get(ctx, id)
	to := Used
	if err == nil && len(left) > 0 && (u.ExpiresAt.IsZero() || m.now().Before(u.ExpiresAt)) {
		to = Live
	}
	m.mu.Unlock()
	if err != nil {
		return err
	}
	if to == Live && len(left) != len(u.Parts) {
		dropped := u
		dropped.Parts = slices.DeleteFunc(slices.Clone(u.Parts), func(p Part) bool {
			return slices.ContainsFunc(left, func(l Part) bool { return l.ID == p.ID })
		})
		m.finish(ctx, rules, dropped)
		m.mu.Lock()
		err = m.keep(ctx, id, left)
		m.mu.Unlock()
	}
	if err == nil {
		m.mu.Lock()
		err = m.move(ctx, id, Running, to, to == Used)
		m.mu.Unlock()
	}
	if err != nil {
		return err
	}
	u.State = to
	back := false
	if to == Used {
		back = allBack(ctx, rules, u)
		m.ended(ctx, rules, u)
	}
	if back {
		m.undone(ctx, u)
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
	lasting, err := m.query(ctx, `WHERE state = ? AND expires_at = 0 ORDER BY created_at`, string(Live))
	if err != nil {
		m.log.Warn("undo: sweep", "err", err)
	}
	rules := m.rules
	m.mu.Unlock()
	for _, u := range due {
		m.expire(ctx, u)
	}
	// One that lasts as long as what it puts back ends once that is gone: it cannot stand again.
	for _, u := range lasting {
		if s := standing(ctx, rules, u); s.Where == Gone {
			m.expire(ctx, u)
		}
	}
}

// Recheck works out again where each live undo without an expiry stands (Standing), and announces
// those whose answer changed since the last look (Changed), so that a window that shows them, as a
// theme card does, follows what it took. A store whose things such an undo takes calls it after a
// change. Undos with an expiry are checked only when they are used.
func (m *Manager) Recheck(ctx context.Context) {
	m.mu.Lock()
	lasting, err := m.query(ctx, `WHERE state = ? AND expires_at = 0`, string(Live))
	rules := m.rules
	m.mu.Unlock()
	if err != nil {
		m.log.Warn("undo: recheck", "err", err)
		return
	}
	seen := make(map[string]Standing, len(lasting))
	var moved []Undo
	for _, u := range lasting {
		s := standing(ctx, rules, u)
		seen[u.ID] = s
		m.standsMu.Lock()
		was, ok := m.stands[u.ID]
		m.standsMu.Unlock()
		if !ok || was != s { // unseen: the list may have shown it otherwise when it was made
			moved = append(moved, u)
		}
	}
	m.standsMu.Lock()
	m.stands = seen
	m.standsMu.Unlock()
	for _, u := range moved {
		m.changed(u)
	}
}

// standing is where the parts of u stand together: as left while one part does, as before when
// all are, moved while one is, else gone.
func standing(ctx context.Context, rules Rules, u Undo) Standing {
	if rules == nil || len(u.Parts) == 0 {
		return Standing{Where: AsLeft}
	}
	var before, moved, gone Standing
	nBefore := 0
	for _, p := range u.Parts {
		w, why := rules.Stands(ctx, u, p)
		switch w {
		case AsLeft:
			return Standing{Where: AsLeft}
		case AsBefore:
			nBefore++
			before = Standing{Where: AsBefore, Why: why}
		case Moved:
			if moved.Why == "" {
				moved = Standing{Where: Moved, Why: why}
			}
		default:
			gone = Standing{Where: Gone, Why: why}
		}
	}
	switch {
	case nBefore == len(u.Parts):
		return before
	case moved.Where == Moved:
		return moved
	case gone.Where == Gone:
		return gone
	}
	return before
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
	m.ended(ctx, rules, u)
	m.changed(u)
}

// ended finishes what u, which ended as used or expired, held for the parts that still stand as
// the change left it, and then erases its parts: one path for used, ran out and pushed out. A
// crash between the two leaves an ended undo with parts, which Settle ends again.
func (m *Manager) ended(ctx context.Context, rules Rules, u Undo) {
	ctx = context.WithoutCancel(ctx) // it ended: what it held goes though the caller went
	m.finish(ctx, rules, u)
	m.erase(ctx, u)
}

// erased is the parts of an undo that ended: what it put back or held, such as a line that the
// user wanted gone, is not kept for the day that the rest of the row is.
const erased = "[]"

// erase forgets the parts of u, which ended and whose Finish is done. An ended undo that still
// has parts is one that a crash kept from finishing: Settle finishes it.
func (m *Manager) erase(ctx context.Context, u Undo) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, err := m.opts.DB.ExecContext(ctx, `UPDATE undos SET parts = ? WHERE id = ? AND state = ?`, erased, u.ID, string(u.State)); err != nil {
		m.log.Warn("undo: erase the parts of an ended undo: the next start does", "undo", u.ID, "err", err)
	}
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
//   - An expired or used undo that still has its parts ended, and a crash came before what it
//     held was finished: it is finished now (Rules.Finish is safe to run twice).
//
// Then it sweeps, so that one whose time ran out meanwhile ends as any other does: a crash
// gives no undo more time, and what it holds is finished.
func (m *Manager) Settle(ctx context.Context) {
	m.mu.Lock()
	rules := m.rules
	open, err := m.query(ctx, `WHERE state IN (?, ?) OR state IN (?, ?) AND parts != ? ORDER BY created_at`,
		string(Pending), string(Running), string(Expired), string(Used), erased)
	m.mu.Unlock()
	if err != nil {
		m.log.Warn("undo: settle", "err", err)
	}
	for _, u := range open {
		if u.State == Expired || u.State == Used { // a crash came before what it held was finished
			m.ended(ctx, rules, u)
			continue
		}
		var left []Part
		back := rules != nil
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
				back = false
				m.log.Warn("undo: a part that a crash left is neither as before nor as left", "undo", u.ID, "command", u.Command, "part", p.ID, "state", u.State, "found", why)
			}
		}
		m.settled(ctx, u, left)
		if u.State == Running && len(left) == 0 && back {
			m.undone(ctx, u)
		}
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
		_, err = m.opts.DB.ExecContext(ctx, `UPDATE undos SET state = ?, ended_at = ?, parts = ? WHERE id = ?`, string(Used), m.now().UnixMilli(), erased, u.ID)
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
	if ended { // its parts stay until what it held is finished (Manager.ended)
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

// Package threadtest provides an in-memory thread.Store for tests of code that
// consumes threads (API handlers, commands, the events stream). No processes are
// involved: tests drive state changes with Put.
package threadtest

import (
	"cmp"
	"context"
	"database/sql"
	"fmt"
	"maps"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// Fake implements thread.Store. Every mutation publishes the same events as the real
// store on its bus.
type Fake struct {
	bus *bus.Bus
	// builtins is what BuiltinSlashCommands answers (PutBuiltinSlashCommands).
	builtins thread.BuiltinCommands
	// Now is the clock used for CreatedAt.
	Now func() time.Time
	// Err, when set, is returned by every mutating method.
	Err error
	// SubscribeWarnings are Subscribe's warnings.
	SubscribeWarnings []string
	// Events is what SnoozeEvents answers.
	Events thread.SnoozeEvents
	// KeptWorktrees is what CancelSetup answers, and SetupDraft what DiscardSetup does.
	KeptWorktrees []string
	SetupDraft    thread.SetupDraft
	// BeforeRespond, when set, runs at the start of Respond: a test resolves the request
	// there to stand for an answer landing between a caller's read and its own.
	BeforeRespond func()
	// DB, when set, is where a change of a thread's settings records the undo of its call
	// (undo.Record, thread.Changes), as the Manager's save does.
	DB      *sql.DB
	mu      sync.Mutex
	next    int
	staged  int
	byID    map[string]thread.Thread
	snap    *thread.Snapshot
	calls   []string
	retired []thread.UsageBucket
	items   map[string]*thread.ItemsSnapshot
	// bookkeeping is, per thread, the events of items that are no change of its conversation
	// (thread.ItemsSnapshot.ConversationSeq).
	bookkeeping map[string]uint64
	// Watchers counts WatchItems calls whose ctx has not ended, by thread.
	watchers map[string]int
	mcpErrs  map[string]string
	// subs are the wake subscriptions (subscriptions.go).
	subs    []thread.Subscription
	nextSub int
	// requests are CreateOnce's keys (creator NUL key) to thread ids.
	requests map[string]string
	// removed are Remove's tombstones, by id.
	removed map[string]thread.RemovedThread
	// createDefaults, residentTools, wakeNotes and gates are the resident hooks
	// (residenthooks.go).
	createDefaults thread.CreateDefaultsFunc
	residentTools  map[string]thread.ResidentTools
	wakeNotes      map[string]thread.WakeNoteFunc
	gates          map[string]thread.ResidentGateFunc
	// hints back CheckoutHints (checkouts.go).
	hints     []string
	placement *thread.PlacementReport
	// prompts back ListPrompts (prompts.go).
	prompts []thread.SentPrompt
	// search backs Search (search.go).
	search *thread.SearchResult
}

var _ thread.Store = (*Fake)(nil)

// New returns an empty fake publishing on b (a private bus if nil).
func New(b *bus.Bus) *Fake {
	if b == nil {
		b = bus.New()
	}
	return &Fake{bus: b, Now: time.Now, byID: map[string]thread.Thread{}, snap: &thread.Snapshot{},
		items: map[string]*thread.ItemsSnapshot{}, bookkeeping: map[string]uint64{}, watchers: map[string]int{}}
}

// Bus returns the bus the fake publishes on.
func (f *Fake) Bus() *bus.Bus { return f.bus }

// Calls returns the recorded method calls, e.g. "Create /w opus high", "Close s-1".
func (f *Fake) Calls() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.calls)
}

// Put inserts or replaces a thread and publishes Updated.
func (f *Fake) Put(s thread.Thread) {
	f.mu.Lock()
	f.byID[s.ID] = s
	f.rebuild()
	bus.Publish[thread.Event](f.bus, thread.Updated{Thread: s})
	f.mu.Unlock()
}

// rebuild makes the snapshot. The caller publishes before it unlocks, as the store does, so
// that nobody sees a change whose event is not out.
func (f *Fake) rebuild() {
	out := make([]thread.Thread, 0, len(f.byID))
	for _, s := range f.byID {
		out = append(out, s)
	}
	slices.SortFunc(out, func(a, b thread.Thread) int {
		if c := a.CreatedAt.Compare(b.CreatedAt); c != 0 {
			return c
		}
		return strings.Compare(a.ID, b.ID)
	})
	f.snap = &thread.Snapshot{Threads: out, RetiredUsage: f.retired}
}

func (f *Fake) record(call string) error {
	f.calls = append(f.calls, call)
	return f.Err
}

func (f *Fake) get(id string) (thread.Thread, error) {
	s, ok := f.byID[id]
	if r, gone := f.removed[id]; !ok && gone {
		return thread.Thread{}, &thread.RemovedError{Thread: r}
	}
	if !ok {
		return thread.Thread{}, fmt.Errorf("%w: %s", thread.ErrNotFound, id)
	}
	return s, nil
}

// mutate applies fn to thread id under the lock and publishes the result.
func (f *Fake) mutate(call, id string, fn func(*thread.Thread) error) (thread.Thread, error) {
	f.mu.Lock()
	if err := f.record(call); err != nil {
		f.mu.Unlock()
		return thread.Thread{}, err
	}
	s, err := f.get(id)
	if err == nil {
		err = fn(&s)
	}
	if err != nil {
		f.mu.Unlock()
		return thread.Thread{}, err
	}
	f.byID[id] = s
	f.rebuild()
	bus.Publish[thread.Event](f.bus, thread.Updated{Thread: s})
	f.mu.Unlock()
	return s, nil
}

// mutateFor is mutate for ctx's call: a way back (thread.Undoing) is refused, as the Manager
// refuses it, unless the thread stands as the change it takes back left it.
func (f *Fake) mutateFor(ctx context.Context, call, id string, fn func(*thread.Thread) error) (thread.Thread, error) {
	var before thread.Thread
	s, err := f.mutate(call, id, func(s *thread.Thread) error {
		if c, ok := thread.UndoingIn(ctx, id); ok {
			if w, why := thread.StandsIn(*s, true, c, nil); w != undo.AsLeft {
				return fmt.Errorf("%w: %s", undo.ErrMoved, cmp.Or(why, "it is as it was before already"))
			}
		}
		before = *s
		return fn(s)
	})
	if err == nil && f.DB != nil {
		err = recordUndo(ctx, f.DB, thread.Changes(before, s))
	}
	return s, err
}

// recordUndo records parts for ctx's call in a transaction of their own.
func recordUndo(ctx context.Context, db *sql.DB, parts []undo.Part) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	if err := undo.Record(ctx, tx, parts...); err != nil {
		_ = tx.Rollback()
		return err
	}
	return tx.Commit()
}

// Stands implements thread.Store.
func (f *Fake) Stands(c thread.Change) (undo.Where, string) {
	f.mu.Lock()
	s, ok := f.byID[c.Thread]
	f.mu.Unlock()
	return thread.StandsIn(s, ok, c, nil)
}

// WorkspaceName implements thread.Store: the fake has no workspace store, so ref itself.
func (f *Fake) WorkspaceName(ref string) string { return ref }

func (f *Fake) add(call string, s thread.Thread) (thread.Thread, error) {
	f.mu.Lock()
	if err := f.record(call); err != nil {
		f.mu.Unlock()
		return thread.Thread{}, err
	}
	f.next++
	s.ID = fmt.Sprintf("s-%d", f.next)
	s.State = thread.StateStarting
	s.CreatedAt = f.Now()
	s.LastActivityAt = s.CreatedAt
	f.byID[s.ID] = s
	f.rebuild()
	bus.Publish[thread.Event](f.bus, thread.Updated{Thread: s})
	f.mu.Unlock()
	return s, nil
}

// Create records the call and adds a STARTING thread ("s-N"). With NewWorktree the
// thread's worktree is /worktrees/cf-<N> on branch cf/<N>, the fallback when naming
// gives nothing (CreatedWorktree, BaseRef as requested); a NewWorktree.Branch with a
// slash is the branch, one without is chore/<it> (semantic mode without a model).
// WorkspaceID is copied as is; ProjectIDs ("<id>" or "<id>:<base ref>") make the project
// set, the first the primary when ProjectID is empty. With NoProject it runs in /home,
// or in Cwd. The call reads "Create <project> <path> <model> <effort>", then " perm=<n>",
// " new-worktree=<base>", " branch=<b>", " workspace=<id>", " projects=<a,b>",
// " like=<id>", " new-branch", " checkout-mode", " no-project", " cwd=<dir>",
// " owner=<id>", " prompt=<text>", " composer=<text>", " attachments=<a,b>",
// " created-by=<id>", " brief=<text>", " labels=<a,b>", " budget=<usd>", " notify" and
// " notify-repeat"
// when set.
func (f *Fake) Create(ctx context.Context, o thread.CreateOptions) (thread.Thread, error) {
	f.applyCreateDefaults(ctx, &o)
	call := fmt.Sprintf("Create %s %s %s %s", o.ProjectID, o.WorktreePath, o.Model, o.Effort)
	s := thread.Thread{
		ProjectID: o.ProjectID, WorktreePath: o.WorktreePath, Model: o.Model, Effort: o.Effort, Name: o.Name,
		PermissionMode: o.PermissionMode,
	}
	if s.PermissionMode == thread.PermissionDefault { // no mode named: auto, as the Manager
		s.PermissionMode = thread.PermissionAuto
	}
	if o.PermissionMode != thread.PermissionDefault {
		call += fmt.Sprintf(" perm=%d", o.PermissionMode)
	}
	if o.NewWorktree != nil {
		call += " new-worktree=" + o.NewWorktree.BaseRef
		f.mu.Lock()
		s.WorktreePath, s.Branch = fmt.Sprintf("/worktrees/cf-%d", f.next+1), fmt.Sprintf("cf/%d", f.next+1)
		f.mu.Unlock()
		if b := o.NewWorktree.Branch; b != "" {
			call += " branch=" + b
			s.Branch = b
			if !strings.Contains(b, "/") {
				s.Branch = "chore/" + b
			}
			s.WorktreePath = "/worktrees/" + strings.ReplaceAll(s.Branch, "/", "-")
		}
		s.CreatedWorktree, s.BaseRef = true, o.NewWorktree.BaseRef
	}
	if o.WorkspaceID != "" {
		call += " workspace=" + o.WorkspaceID
		s.WorkspaceID = o.WorkspaceID
	}
	if len(o.ProjectIDs) > 0 {
		call += " projects=" + strings.Join(o.ProjectIDs, ",")
		for _, p := range o.ProjectIDs {
			id, _, _ := strings.Cut(p, ":")
			s.ProjectIDs = append(s.ProjectIDs, id)
		}
		if s.ProjectID == "" {
			s.ProjectID = s.ProjectIDs[0]
		}
	}
	if o.Like != "" {
		call += " like=" + o.Like
	}
	if o.NewBranch {
		call += " new-branch"
	}
	if o.CheckoutMode {
		call += " checkout-mode"
	}
	if o.NoProject {
		call += " no-project"
		s.WorktreePath = "/home"
		if o.Cwd != "" {
			call += " cwd=" + o.Cwd
			s.WorktreePath = o.Cwd
		}
	}
	if o.Owner != "" {
		call += " owner=" + o.Owner
		s.Owner = o.Owner
	}
	s.SpawnEnv, s.SpawnAddDirs = slices.Clone(o.Env), slices.Clone(o.AddDirs)
	if o.InitialPrompt != "" {
		call += " prompt=" + o.InitialPrompt
	}
	if o.ComposerPrompt != "" {
		call += " composer=" + o.ComposerPrompt
	}
	if len(o.Attachments) > 0 {
		call += " attachments=" + strings.Join(o.Attachments, ",")
	}
	s.ProjectIDs = thread.CleanProjectIDs(s.ProjectID, s.ProjectIDs)
	if err := f.createMetadata(&s, o, &call); err != nil {
		return thread.Thread{}, err
	}
	if o.Notify {
		if s.CreatedBy == "" {
			return thread.Thread{}, fmt.Errorf("%w: notify needs created-by", thread.ErrInvalidArgument)
		}
		call += " notify"
		if o.NotifyRepeat {
			call += " notify-repeat"
		}
	}
	s, err := f.add(call, s)
	if err == nil && o.Notify {
		// The store's args: the group, and "until": "finished" unless it repeats until
		// archived (subscriptions_until.go).
		var args map[string]string
		if o.NotifyGroup != "" {
			args = map[string]string{"group": o.NotifyGroup}
		}
		if !o.NotifyRepeat {
			if args == nil {
				args = map[string]string{}
			}
			args["until"] = "finished"
		}
		f.mu.Lock()
		f.nextSub++
		f.subs = append(f.subs, thread.Subscription{ID: fmt.Sprintf("sub-%d", f.nextSub), SubscriberID: s.CreatedBy,
			TargetKind: thread.TargetThread, TargetID: s.ID, Condition: thread.CondSettled, Args: args, Repeat: true, CreatedAt: f.Now()})
		f.mu.Unlock()
	}
	return s, err
}

// CreateOnce is Create keyed by requestID (validated like the store's): a key its
// creator used before returns that thread, reused, and records nothing. Keys never
// expire in the fake.
func (f *Fake) CreateOnce(ctx context.Context, requestID string, o thread.CreateOptions) (thread.Thread, bool, error) {
	key, err := thread.CleanRequestID(requestID)
	if err != nil {
		return thread.Thread{}, false, err
	}
	slot := strings.TrimSpace(o.CreatedBy) + "\x00" + key
	if key != "" {
		f.mu.Lock()
		id, ok := f.requests[slot]
		s, exists := f.byID[id]
		f.mu.Unlock()
		if ok && exists {
			return s, true, nil
		}
	}
	s, err := f.Create(ctx, o)
	if err == nil && key != "" {
		f.mu.Lock()
		if f.requests == nil {
			f.requests = map[string]string{}
		}
		f.requests[slot] = s.ID
		f.mu.Unlock()
	}
	return s, false, err
}

// StageAttachment records "StageAttachment <name> <mime> <len>" (and " pages=<n>"
// when pages is set) and returns /attachments/<N>-<name>.
func (f *Fake) StageAttachment(_ context.Context, name, mimeType string, data []byte, pages int) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	call := fmt.Sprintf("StageAttachment %s %s %d", name, mimeType, len(data))
	if pages > 0 {
		call += fmt.Sprintf(" pages=%d", pages)
	}
	if err := f.record(call); err != nil {
		return "", err
	}
	f.staged++
	return fmt.Sprintf("/attachments/%d-%s", f.staged, name), nil
}

// StageAttachmentFile records "StageAttachmentFile <path> <mime>" (and " pages=<n>"
// when pages is set) and returns /attachments/<N>-<base of path>. With open, a path outside
// /attachments/ is opened with it first, and its error returned.
func (f *Fake) StageAttachmentFile(_ context.Context, path, mimeType string, pages int, open thread.Opener) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	call := fmt.Sprintf("StageAttachmentFile %s %s", path, mimeType)
	if pages > 0 {
		call += fmt.Sprintf(" pages=%d", pages)
	}
	if err := f.record(call); err != nil {
		return "", err
	}
	if open != nil && !strings.HasPrefix(path, "/attachments/") {
		file, err := open(path)
		if err != nil {
			return "", err
		}
		_ = file.Close()
	}
	f.staged++
	return fmt.Sprintf("/attachments/%d-%s", f.staged, filepath.Base(path)), nil
}

// ReadAttachment records "ReadAttachment <path>" and returns "data:<path>" as image/png.
func (f *Fake) ReadAttachment(_ context.Context, path string) ([]byte, string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, "ReadAttachment "+path)
	return []byte("data:" + path), "image/png", nil
}

// Fork adds a STARTING thread with ParentID set, in the parent's worktree (with what
// it was made for: CreatedWorktree, BaseRef, Branch). With o.At it records
// "Fork <id> at <at>" too (the fake has no conversation to cut).
func (f *Fake) Fork(_ context.Context, id string, o thread.ForkOptions) (thread.Thread, error) {
	name := o.Name
	f.mu.Lock()
	if o.At != "" {
		f.calls = append(f.calls, "Fork "+id+" at "+o.At)
	}
	parent, err := f.get(id)
	if err == nil {
		err = f.refuseResident(id, "forked")
	}
	if err == nil {
		err = refuseTranscriptMissing(parent) // transcript.go
	}
	f.mu.Unlock()
	if err != nil {
		return thread.Thread{}, err
	}
	return f.add("Fork "+id, thread.Thread{
		ProjectID: parent.ProjectID, WorktreePath: parent.WorktreePath, Model: parent.Model, Effort: parent.Effort,
		Name: name, ParentID: id, PermissionMode: parent.PermissionMode, WorkspaceID: parent.WorkspaceID,
		CreatedWorktree: parent.CreatedWorktree, BaseRef: parent.BaseRef, Branch: parent.Branch,
		CheckoutPaths: maps.Clone(parent.CheckoutPaths),
	})
}

// Get returns one thread.
func (f *Fake) Get(_ context.Context, id string) (thread.Thread, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.get(id)
}

// Rename sets the name and clears AutoNamed and NameProvisional.
func (f *Fake) Rename(ctx context.Context, id, name string) (thread.Thread, error) {
	c, _ := thread.UndoingIn(ctx, id)
	return f.mutateFor(ctx, "Rename "+id+" "+name, id, func(s *thread.Thread) error {
		if strings.TrimSpace(name) == "" {
			return fmt.Errorf("%w: name is empty", thread.ErrInvalidArgument)
		}
		s.Name, s.AutoNamed, s.NameProvisional = strings.TrimSpace(name), c.Naming != "", c.Naming == thread.NamedProvisional
		return nil
	})
}

// Pin records "Pin <id> <pinned>" and sets Pinned. Pinning unarchives and unsnoozes.
func (f *Fake) Pin(ctx context.Context, id string, pinned bool) (thread.Thread, error) {
	return f.remindedCall(ctx, fmt.Sprintf("Pin %s %t", id, pinned), id, func(s *thread.Thread) error {
		s.Pinned = pinned
		if pinned {
			s.ArchivedAt, s.SnoozedUntil, s.SavedAt, s.SnoozeEvent = time.Time{}, time.Time{}, time.Time{}, nil
		}
		return nil
	})
}

// PutAwaySelf records "PutAwaySelf <id> <kind>". A busy thread's archive is deferred,
// unchanged (the fake has no turn to end); otherwise, and for a snooze or a save always,
// it is the plain call, recorded as such too.
func (f *Fake) PutAwaySelf(ctx context.Context, id string, p thread.PutAway) (thread.Thread, bool, error) {
	deferred := false
	s, err := f.mutate("PutAwaySelf "+id+" "+p.Kind.String(), id, func(s *thread.Thread) error {
		deferred = s.Status == thread.StatusBusy && p.Kind == thread.PutAwayArchive
		return nil
	})
	if err != nil || deferred {
		return s, deferred, err
	}
	switch p.Kind {
	case thread.PutAwaySnooze:
		s, err = f.Snooze(ctx, id, p.Until)
	case thread.PutAwaySave:
		s, err = f.SaveForLater(ctx, id)
	default:
		s, err = f.Archive(ctx, id, true)
	}
	return s, false, err
}

// Archive records "Archive <id> <archived>". Archiving disconnects a live thread
// (reason "closed"), unpins and unsnoozes it and sets ArchivedAt to Now unless already
// set; unarchiving clears ArchivedAt only. No shells are involved, and nothing cascades.
func (f *Fake) Archive(ctx context.Context, id string, archived bool) (thread.Thread, error) {
	var part *undo.Part
	s, err := f.mutate(fmt.Sprintf("Archive %s %t", id, archived), id, func(s *thread.Thread) error {
		if !archived {
			if a, ok := thread.UndoingArchiveIn(ctx, id); ok {
				if w, why := thread.StandsArchived(*s, true, a); w != undo.AsLeft {
					return fmt.Errorf("%w: %s", undo.ErrMoved, cmp.Or(why, "it is not archived"))
				}
				s.Pinned = s.Pinned || a.Pinned
				if r := a.Reminder; r != nil && r.Event == nil && !s.Snoozed() {
					s.SnoozedUntil, s.SavedAt = time.UnixMilli(r.Until), time.UnixMilli(r.Saved)
					if r.Until == 0 {
						s.SnoozedUntil = time.Time{}
					}
					if r.Saved == 0 {
						s.SavedAt = time.Time{}
					}
				}
			}
			s.ArchivedAt = time.Time{}
			return nil
		}
		if s.ArchivedAt.IsZero() && undo.From(ctx) != nil {
			p := thread.Archived{Thread: id, At: f.Now().UnixMilli(), HoldsWorktree: true, Pinned: s.Pinned, Reminder: thread.ReminderOf(*s)}.Part()
			part = &p
		}
		if err := f.refuseResident(id, "archived"); err != nil {
			return err
		}
		if s.State != thread.StateDisconnected {
			s.State, s.DisconnectReason = thread.StateDisconnected, thread.ReasonClosed
		}
		s.Pinned, s.SnoozedUntil, s.SavedAt, s.SnoozeEvent = false, time.Time{}, time.Time{}, nil
		if s.ArchivedAt.IsZero() {
			s.ArchivedAt = f.Now()
		}
		return nil
	})
	if err == nil && part != nil && f.DB != nil {
		err = recordUndo(ctx, f.DB, []undo.Part{*part})
	}
	return s, err
}

// StandsArchived implements thread.Store.
func (f *Fake) StandsArchived(a thread.Archived) (undo.Where, string) {
	f.mu.Lock()
	s, ok := f.byID[a.Thread]
	f.mu.Unlock()
	return thread.StandsArchived(s, ok, a)
}

// FinishArchived implements thread.Store: it records "FinishArchived <id>" where the thread
// still stands as the archive left it.
func (f *Fake) FinishArchived(a thread.Archived) {
	if w, _ := f.StandsArchived(a); w != undo.AsLeft {
		return
	}
	f.mu.Lock()
	_ = f.record("FinishArchived " + a.Thread)
	f.mu.Unlock()
}

// Snooze records "Snooze <id> <until RFC3339 ms>" ("Snooze <id> -" to unsnooze).
// Snoozing requires until after Now (ErrInvalidArgument), unarchives the thread and sets
// SnoozedUntil, clearing SavedAt: a live thread stays live, a pin stays; unsnoozing
// clears SnoozedUntil and SavedAt only. No shells are involved and nothing wakes: tests
// Put the woken state.
func (f *Fake) Snooze(ctx context.Context, id string, until time.Time) (thread.Thread, error) {
	call := "Snooze " + id + " -"
	if !until.IsZero() {
		call = "Snooze " + id + " " + until.UTC().Format("2006-01-02T15:04:05.000Z07:00")
	}
	return f.remindedCall(ctx, call, id, func(s *thread.Thread) error {
		if until.IsZero() {
			s.SnoozedUntil, s.SavedAt, s.SnoozeEvent = time.Time{}, time.Time{}, nil
			return nil
		}
		if !until.After(f.Now()) {
			return fmt.Errorf("%w: snooze time is not in the future", thread.ErrInvalidArgument)
		}
		if err := f.refuseResident(id, "snoozed"); err != nil {
			return err
		}
		s.ArchivedAt, s.SnoozedUntil, s.SavedAt, s.SnoozeEvent = time.Time{}, until, time.Time{}, nil
		return nil
	})
}

// ClearSnoozeEnded records "ClearSnoozeEnded <id>" and turns a needs-attention
// "snooze ended" thread idle "at prompt"; cleared is false, and nothing changes, for any
// other thread.
func (f *Fake) ClearSnoozeEnded(_ context.Context, id string) (thread.Thread, bool, error) {
	cleared := false
	s, err := f.mutate("ClearSnoozeEnded "+id, id, func(s *thread.Thread) error {
		if s.Status != thread.StatusNeedsAttention || s.StatusReason != thread.ReasonSnoozeEnded {
			return nil
		}
		s.Status, s.StatusReason, s.StatusChangedAt, cleared = thread.StatusIdle, "at prompt", f.Now(), true
		return nil
	})
	return s, cleared, err
}

// MarkUnread records "MarkUnread <id>" and turns an idle "at prompt" thread
// needs-attention "finished"; any other is thread.ErrFailedPrecondition, unchanged.
func (f *Fake) MarkUnread(_ context.Context, id string) (thread.Thread, error) {
	return f.mutate("MarkUnread "+id, id, func(s *thread.Thread) error {
		if s.Status != thread.StatusIdle || s.StatusReason != "at prompt" || !s.ArchivedAt.IsZero() || s.Snoozed() {
			return fmt.Errorf("%w: thread %s is not idle at its prompt", thread.ErrFailedPrecondition, id)
		}
		s.Status, s.StatusReason, s.StatusChangedAt = thread.StatusNeedsAttention, "finished", f.Now()
		return nil
	})
}

// SaveForLater records "SaveForLater <id>". Like a snooze it unarchives the thread and
// leaves its process and pin alone; it clears SnoozedUntil and sets SavedAt to Now unless
// already set.
func (f *Fake) SaveForLater(ctx context.Context, id string) (thread.Thread, error) {
	return f.remindedCall(ctx, "SaveForLater "+id, id, func(s *thread.Thread) error {
		if err := f.refuseResident(id, "snoozed"); err != nil {
			return err
		}
		s.ArchivedAt, s.SnoozedUntil, s.SnoozeEvent = time.Time{}, time.Time{}, nil
		if s.SavedAt.IsZero() {
			s.SavedAt = f.Now()
		}
		return nil
	})
}

// SnoozeUntilEvent records "SnoozeUntilEvent <id> <pr|plugin> <condition>" and saves the
// thread for later (as SaveForLater) waiting on the event; it never ends: tests Put the
// ended state.
func (f *Fake) SnoozeUntilEvent(ctx context.Context, id string, ev thread.EventSnooze) (thread.Thread, error) {
	target, kind, cond := ev.PullRequest, thread.TargetPullRequest, ev.Condition
	if ev.Plugin != "" {
		target, kind, cond = ev.Plugin, thread.TargetPlugin, thread.CondFired
	} else if cond == "" {
		cond = thread.CondChecksDone
	}
	return f.remindedCall(ctx, "SnoozeUntilEvent "+id+" "+target+" "+string(cond), id, func(s *thread.Thread) error {
		if (ev.PullRequest == "") == (ev.Plugin == "") {
			return fmt.Errorf("%w: give a pull request or a plugin's wake source", thread.ErrInvalidArgument)
		}
		if err := f.refuseResident(id, "snoozed"); err != nil {
			return err
		}
		s.ArchivedAt, s.SnoozedUntil, s.SnoozeEndedBy = time.Time{}, time.Time{}, ""
		if s.SavedAt.IsZero() {
			s.SavedAt = f.Now()
		}
		s.SnoozeEvent = &thread.SnoozeEvent{SubscriptionID: "sub-snooze", Kind: kind, Target: target, Condition: cond, Args: ev.Args, Since: f.Now()}
		return nil
	})
}

// SnoozeEvents returns Events for a known thread.
func (f *Fake) SnoozeEvents(_ context.Context, id string) (thread.SnoozeEvents, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, ok := f.byID[id]; !ok {
		return thread.SnoozeEvents{}, fmt.Errorf("%w: %s", thread.ErrNotFound, id)
	}
	return f.Events, nil
}

// Close disconnects the thread with reason "closed".
func (f *Fake) Close(_ context.Context, id string) error {
	_, err := f.mutate("Close "+id, id, func(s *thread.Thread) error {
		if s.State != thread.StateDisconnected {
			s.State, s.DisconnectReason = thread.StateDisconnected, thread.ReasonClosed
		}
		return nil
	})
	return err
}

// RunIn records "RunIn <id> <project> <path>". It requires a thread with a project. A
// disconnected thread moves at once to the path (else /worktrees/<project>); a live one
// gets it as PendingWorktreePath.
func (f *Fake) RunIn(_ context.Context, id string, t thread.RunInTarget) (thread.Thread, error) {
	return f.mutate("RunIn "+id+" "+t.ProjectID+" "+t.WorktreePath, id, func(s *thread.Thread) error {
		if len(s.Projects()) == 0 {
			return fmt.Errorf("%w: thread %s has no project to run in", thread.ErrFailedPrecondition, id)
		}
		if t.ProjectID != "" && !slices.Contains(s.Projects(), t.ProjectID) {
			return fmt.Errorf("%w: project %s is not one of thread %s's projects", thread.ErrFailedPrecondition, t.ProjectID, id)
		}
		path := t.WorktreePath
		if path == "" {
			path = "/worktrees/" + t.ProjectID
		}
		if s.State == thread.StateDisconnected {
			s.WorktreePath, s.ProjectID = path, t.ProjectID
		} else {
			s.PendingWorktreePath = path
		}
		return nil
	})
}

// Move moves a thread without a project into a project or a workspace (call "Move <id>
// <project> <workspace> <worktree> [new-worktree=<base>] [branch=<b>] [checkout]"): the
// refusals of thread.CheckMove, then at once (a disconnected thread or a live one alike)
// the project or the workspace's first member as the primary, at the given worktree, else
// /worktrees/<branch with dashes> for a new worktree (branch cf/<N> unless given), else
// /projects/<project>; the name becomes "Moved <id>".
func (f *Fake) Move(_ context.Context, id string, o thread.MoveOptions) (thread.Thread, error) {
	call := "Move " + id + " " + o.ProjectID + " " + o.WorkspaceID + " " + o.WorktreePath
	if o.NewWorktree != nil {
		call += " new-worktree=" + o.NewWorktree.BaseRef
		if o.NewWorktree.Branch != "" {
			call += " branch=" + o.NewWorktree.Branch
		}
	}
	if o.CheckoutMode {
		call += " checkout"
	}
	if o.ProjectID == "" && o.WorkspaceID == "" && o.WorktreePath == "" {
		return thread.Thread{}, fmt.Errorf("%w: a project or a workspace to move the thread to is required", thread.ErrInvalidArgument)
	}
	f.mu.Lock()
	n := f.next + 1
	f.mu.Unlock()
	return f.mutate(call, id, func(s *thread.Thread) error {
		if err := thread.CheckMove(*s); err != nil {
			return err
		}
		primary := o.ProjectID
		if o.WorkspaceID != "" {
			s.WorkspaceID = o.WorkspaceID
			if primary == "" {
				primary = o.WorkspaceID + "-1"
			}
		}
		s.ProjectID, s.ProjectIDs = primary, []string{primary}
		switch {
		case o.WorktreePath != "":
			s.WorktreePath = o.WorktreePath
		case o.NewWorktree != nil:
			s.Branch = fmt.Sprintf("cf/%d", n)
			if b := o.NewWorktree.Branch; b != "" {
				s.Branch = b
			}
			s.WorktreePath = "/worktrees/" + strings.ReplaceAll(s.Branch, "/", "-")
			s.CreatedWorktree, s.BaseRef = true, o.NewWorktree.BaseRef
		default:
			s.WorktreePath = "/projects/" + primary
		}
		s.Name, s.AutoNamed = "Moved "+id, true
		return nil
	})
}

// Remove forgets a thread and publishes Removed. Like the Manager, a thread's usage
// moves to the retired ledger (then RetiredUsage is published too).
func (f *Fake) Remove(_ context.Context, id string) error {
	f.mu.Lock()
	if err := f.record("Remove " + id); err != nil {
		f.mu.Unlock()
		return err
	}
	s, err := f.get(id)
	if err == nil {
		err = f.refuseResident(id, "removed")
	}
	if err != nil {
		f.mu.Unlock()
		return err
	}
	delete(f.byID, id)
	if f.removed == nil {
		f.removed = map[string]thread.RemovedThread{}
	}
	f.removed[id] = thread.TombstoneOf(s, f.Now())
	if len(s.Usage) > 0 {
		f.retired = thread.SumUsage(f.retired, s.Usage)
	}
	f.rebuild()
	events := []thread.Event{thread.Removed{ID: id}}
	if len(s.Usage) > 0 {
		events = append(events, thread.RetiredUsage{Buckets: f.retired})
	}
	bus.Commit(f.bus, nil, bus.Each(events)...)
	f.mu.Unlock()
	return nil
}

// SetRetiredUsage replaces the retired usage ledger (Snapshot.RetiredUsage).
func (f *Fake) SetRetiredUsage(buckets []thread.UsageBucket) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.retired = buckets
	f.rebuild()
}

// Snapshot returns the current snapshot.
func (f *Fake) Snapshot() *thread.Snapshot {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.snap
}

// List filters the snapshot like the store (thread.FilterLineage, with the tombstones
// in the lineage), comparing Project and Workspace as ids.
func (f *Fake) List(ctx context.Context, o thread.ListOptions) ([]thread.Thread, error) {
	s, err := f.Select(ctx, o)
	return s.Threads, err
}

// PutItems replaces a thread's items (and pending requests, derived from the
// request items) and publishes ItemAppended for each.
func (f *Fake) PutItems(id string, items ...thread.Item) {
	f.mu.Lock()
	snap := &thread.ItemsSnapshot{ThreadID: id}
	f.items[id] = snap
	delete(f.bookkeeping, id)
	var evs []thread.ThreadEvent
	for i, it := range items {
		if it.Ordinal == 0 {
			it.Ordinal = int64(i + 1)
		}
		snap.Seq++
		snap.Items = append(snap.Items, it)
		evs = append(evs, thread.ItemAppended{ThreadID: id, Seq: snap.Seq, Item: it})
	}
	snap.Pending = pending(snap.Items)
	f.mu.Unlock()
	for _, ev := range evs {
		bus.Publish(f.bus, ev)
	}
}

// AppendText grows the log's last item, as a streaming message does.
func (f *Fake) AppendText(id, text string) {
	f.mu.Lock()
	snap := f.items[id]
	snap.Seq++
	last := &snap.Items[len(snap.Items)-1]
	last.Text += text
	ev := thread.ItemDelta{ThreadID: id, Seq: snap.Seq, ItemID: last.ID, Ordinal: last.Ordinal, Field: thread.DeltaText, Text: text}
	f.mu.Unlock()
	bus.Publish[thread.ThreadEvent](f.bus, ev)
}

func pending(items []thread.Item) []thread.PendingRequest {
	var out []thread.PendingRequest
	for _, it := range items {
		if it.Request != nil && it.Request.State == thread.RequestPending {
			p := thread.PendingRequest{RequestID: it.Request.RequestID, ItemID: it.ID, Kind: it.Kind, ToolName: it.Request.ToolName}
			if it.Kind == thread.KindPermission {
				// The store's "<Tool> <description>" (requestSummary).
				p.Summary = strings.TrimSpace(it.Request.ToolName + " " + it.Request.Description)
			}
			out = append(out, p)
		}
	}
	return out
}

func (f *Fake) itemsLocked(id string) thread.ItemsSnapshot {
	snap, ok := f.items[id]
	if !ok {
		return thread.ItemsSnapshot{ThreadID: id}
	}
	out := *snap
	out.Items = slices.Clone(snap.Items)
	out.Pending = slices.Clone(snap.Pending)
	out.ConversationSeq = snap.Seq - f.bookkeeping[id]
	return out
}

// Items returns what PutItems, Send and Respond left.
func (f *Fake) Items(_ context.Context, id string) (thread.ItemsSnapshot, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, err := f.get(id); err != nil {
		return thread.ItemsSnapshot{}, err
	}
	return f.itemsLocked(id), nil
}

// Pending returns Items' Seq and Pending.
func (f *Fake) Pending(_ context.Context, id string) (uint64, []thread.PendingRequest, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, err := f.get(id); err != nil {
		return 0, nil, err
	}
	snap := f.itemsLocked(id)
	return snap.Seq, snap.Pending, nil
}

// WatchItems is Items, counting a watcher (Watchers) until ctx ends.
func (f *Fake) WatchItems(ctx context.Context, id string) (thread.ItemsSnapshot, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, err := f.get(id); err != nil {
		return thread.ItemsSnapshot{}, err
	}
	f.watchers[id]++
	context.AfterFunc(ctx, func() {
		f.mu.Lock()
		f.watchers[id]--
		f.mu.Unlock()
	})
	return f.itemsLocked(id), nil
}

// Watchers returns the number of live WatchItems calls for id.
func (f *Fake) Watchers(id string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.watchers[id]
}

// appendItem adds it to id's items (a pending request item to the pending requests)
// and publishes ItemAppended. The lock is held; the event is returned for publishing
// after unlock.
func (f *Fake) appendItem(id string, it thread.Item) (thread.Item, thread.ThreadEvent) {
	snap, ok := f.items[id]
	if !ok {
		snap = &thread.ItemsSnapshot{ThreadID: id}
		f.items[id] = snap
	}
	it.Ordinal = int64(len(snap.Items) + 1)
	it.CreatedAt, it.UpdatedAt = f.Now(), f.Now()
	snap.Seq++
	snap.Items = append(snap.Items, it)
	if it.Request != nil {
		snap.Pending = pending(snap.Items)
	}
	return it, thread.ItemAppended{ThreadID: id, Seq: snap.Seq, Item: it}
}

// AppendItem adds it to id's items (the next ordinal) and publishes ItemAppended, as
// the runner does for what Claude streams.
func (f *Fake) AppendItem(id string, it thread.Item) thread.Item {
	f.mu.Lock()
	it, ev := f.appendItem(id, it)
	f.mu.Unlock()
	bus.Publish(f.bus, ev)
	return it
}

// WakeReceipt returns a wake and whether a top-level turn end followed it.
func (f *Fake) WakeReceipt(ctx context.Context, id, itemID string) (thread.Item, bool, error) {
	snap, err := f.Items(ctx, id)
	if err != nil {
		return thread.Item{}, false, err
	}
	i := slices.IndexFunc(snap.Items, func(it thread.Item) bool { return it.ID == itemID })
	if i < 0 {
		return thread.Item{}, false, thread.ErrNotFound
	}
	return snap.Items[i], slices.ContainsFunc(snap.Items[i+1:], func(it thread.Item) bool {
		return it.Kind == thread.KindTurnEnd && it.ParentToolUseID == ""
	}), nil
}

// Send records "Send <id> <text>" (" attachments=<a,b>" and " composer=<text>" when
// set) and appends a user_message item. A disconnected thread becomes CONNECTED (the
// Manager starts it). Sending unarchives and unsnoozes. A resident whose gate refuses
// (SetResidentGate) takes nothing: the gate's error, nothing recorded.
func (f *Fake) Send(_ context.Context, id string, msg thread.Message) (thread.Item, error) {
	if err := f.refuseResidentOff(id); err != nil {
		return thread.Item{}, err
	}
	if msg.WakeGuard != nil {
		if err := msg.WakeGuard(); err != nil {
			return thread.Item{}, err
		}
	}
	f.mu.Lock()
	call := "Send " + id + " " + msg.Text
	if len(msg.Attachments) > 0 {
		call += " attachments=" + strings.Join(msg.Attachments, ",")
	}
	if msg.ComposerText != "" {
		call += " composer=" + msg.ComposerText
	}
	if msg.NoNotify {
		call += " no-notify" // the store's renotify is skipped (subscriptions_until.go)
	}
	if msg.Reply != "" {
		call += " reply=" + string(msg.Reply)
	}
	if err := thread.CheckReply(id, msg); err != nil {
		f.mu.Unlock()
		return thread.Item{}, err // refused before anything is sent, as the store does
	}
	if err := f.record(call); err != nil {
		f.mu.Unlock()
		return thread.Item{}, err
	}
	s, err := f.get(id)
	if err == nil {
		err = refuseTranscriptMissing(s) // transcript.go
	}
	if err != nil {
		f.mu.Unlock()
		return thread.Item{}, err
	}
	f.next++
	it, ev := f.appendItem(id, thread.Item{ID: fmt.Sprintf("u-%d", f.next), Kind: thread.KindUserMessage, Text: msg.Text, Attachments: msg.Attachments, ComposerText: msg.ComposerText,
		SentBy: msg.ByThreadID, Reply: msg.Reply, Origin: msg.Origin, WakeTitle: msg.WakeTitle, WakeJSON: msg.WakeJSON})
	// A message starts a stopped thread (no handshake to fake: connected at once).
	started := s.State == thread.StateDisconnected
	if started {
		s.State, s.DisconnectReason = thread.StateConnected, ""
	}
	changed := started || !s.ArchivedAt.IsZero() || s.Snoozed()
	if changed {
		s.ArchivedAt, s.SnoozedUntil, s.SavedAt, s.SnoozeEvent = time.Time{}, time.Time{}, time.Time{}, nil
		f.byID[id] = s
		f.rebuild()
	}
	f.mu.Unlock()
	bus.Publish(f.bus, ev)
	if changed {
		bus.Publish[thread.Event](f.bus, thread.Updated{Thread: s})
	}
	return it, nil
}

// Respond records "Respond <id> <request> allow|allow-session|deny" and resolves the
// pending request item (ErrNotFound when there is none).
func (f *Fake) Respond(_ context.Context, id, requestID string, d thread.Decision) (thread.Item, error) {
	if f.BeforeRespond != nil {
		f.BeforeRespond()
	}
	verb := "deny"
	if d.Allow {
		verb = "allow"
		if d.ForSession {
			verb = "allow-session"
		}
	}
	f.mu.Lock()
	if err := f.record("Respond " + id + " " + requestID + " " + verb); err != nil {
		f.mu.Unlock()
		return thread.Item{}, err
	}
	if _, err := f.get(id); err != nil {
		f.mu.Unlock()
		return thread.Item{}, err
	}
	snap := f.items[id]
	i := -1
	if snap != nil {
		i = slices.IndexFunc(snap.Items, func(it thread.Item) bool {
			return it.Request != nil && it.Request.RequestID == requestID && it.Request.State == thread.RequestPending
		})
	}
	if i < 0 {
		f.mu.Unlock()
		return thread.Item{}, fmt.Errorf("%w: no pending request %s", thread.ErrNotFound, requestID)
	}
	it := snap.Items[i]
	r := *it.Request
	switch {
	case !d.Allow:
		r.State, r.Decision, r.Message = thread.RequestDenied, thread.DecisionDeny, d.Message
	case d.ForSession:
		r.State, r.Decision = thread.RequestAllowed, thread.DecisionAllowForSession
	default:
		r.State, r.Decision = thread.RequestAllowed, thread.DecisionAllow
	}
	if d.Allow && it.Kind == thread.KindQuestion {
		r.Answers = d.Answers
	}
	it.Request = &r
	snap.Items[i] = it
	snap.Seq++
	snap.Pending = pending(snap.Items)
	evs := []thread.ThreadEvent{
		thread.ItemUpdated{ThreadID: id, Seq: snap.Seq, Item: it},
		thread.PendingChanged{ThreadID: id, Seq: snap.Seq + 1, Pending: snap.Pending},
	}
	snap.Seq++
	f.mu.Unlock()
	for _, ev := range evs {
		bus.Publish(f.bus, ev)
	}
	return it, nil
}

// RetrySetup records "RetrySetup <id>" and returns the thread.
func (f *Fake) RetrySetup(_ context.Context, id string) (thread.Thread, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.record("RetrySetup " + id); err != nil {
		return thread.Thread{}, err
	}
	return f.get(id)
}

// CancelSetup records "CancelSetup <id>" and returns the thread, with KeptWorktrees.
func (f *Fake) CancelSetup(_ context.Context, id string) (thread.Thread, []string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.record("CancelSetup " + id); err != nil {
		return thread.Thread{}, nil, err
	}
	s, err := f.get(id)
	return s, f.KeptWorktrees, err
}

// DiscardSetup records "DiscardSetup <id>", forgets the thread (Removed) and returns
// SetupDraft.
func (f *Fake) DiscardSetup(_ context.Context, id string) (thread.SetupDraft, error) {
	f.mu.Lock()
	if err := f.record("DiscardSetup " + id); err != nil {
		f.mu.Unlock()
		return thread.SetupDraft{}, err
	}
	if _, err := f.get(id); err != nil {
		f.mu.Unlock()
		return thread.SetupDraft{}, err
	}
	delete(f.byID, id)
	f.rebuild()
	draft := f.SetupDraft
	bus.Publish[thread.Event](f.bus, thread.Removed{ID: id})
	f.mu.Unlock()
	return draft, nil
}

// Compact records "Compact <id>" and sends /compact as the thread itself, like the
// Manager; the refusals are the Manager's (compact_test.go), injected here with record's
// errors.
func (f *Fake) Compact(ctx context.Context, id string) (thread.Item, error) {
	f.mu.Lock()
	err := f.record("Compact " + id)
	f.mu.Unlock()
	if err != nil {
		return thread.Item{}, err
	}
	return f.Send(ctx, id, thread.Message{Text: "/compact", ByThreadID: id})
}

// Interrupt records "Interrupt <id>", with " by <by>" when another thread asked.
func (f *Fake) Interrupt(_ context.Context, id, by string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	call := "Interrupt " + id
	if by != "" {
		call += " by " + by
	}
	if err := f.record(call); err != nil {
		return err
	}
	_, err := f.get(id)
	return err
}

// CancelMessage records "CancelMessage <id> <item>". The item's text is "cancelled
// <item>"; an item id starting with "read" is refused as read, one starting with "x" as
// not found.
func (f *Fake) CancelMessage(_ context.Context, id, itemID string) (thread.Item, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.record("CancelMessage " + id + " " + itemID); err != nil {
		return thread.Item{}, err
	}
	if _, err := f.get(id); err != nil {
		return thread.Item{}, err
	}
	switch {
	case strings.HasPrefix(itemID, "read"):
		return thread.Item{}, fmt.Errorf("%w: message %s: already read by Claude", thread.ErrFailedPrecondition, itemID)
	case strings.HasPrefix(itemID, "x"):
		return thread.Item{}, fmt.Errorf("%w: thread %s has no message %s", thread.ErrNotFound, id, itemID)
	}
	return thread.Item{ID: itemID, Kind: thread.KindUserMessage, Text: "cancelled " + itemID, Cancelled: true}, nil
}

// ResendMessage records "ResendMessage <id> <item>" and returns a new item "<item>-again";
// an item id starting with "gone" reports its attachment "a.png" gone.
func (f *Fake) ResendMessage(_ context.Context, id, itemID string) (thread.Item, []string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.record("ResendMessage " + id + " " + itemID); err != nil {
		return thread.Item{}, nil, err
	}
	if _, err := f.get(id); err != nil {
		return thread.Item{}, nil, err
	}
	var gone []string
	if strings.HasPrefix(itemID, "gone") {
		gone = []string{"a.png"}
	}
	return thread.Item{ID: itemID + "-again", Kind: thread.KindUserMessage, Text: "again"}, gone, nil
}

// SetModel records "SetModel <id> <model>" and sets Model.
func (f *Fake) SetModel(ctx context.Context, id, model string) (thread.Thread, error) {
	return f.mutateFor(ctx, "SetModel "+id+" "+model, id, func(s *thread.Thread) error {
		s.Model = model
		return nil
	})
}

// SetPermissionMode records "SetPermissionMode <id> <n>" and sets PermissionMode;
// PermissionDefault is refused like the Manager does.
func (f *Fake) SetPermissionMode(ctx context.Context, id string, mode thread.PermissionMode) (thread.Thread, error) {
	return f.mutateFor(ctx, fmt.Sprintf("SetPermissionMode %s %d", id, mode), id, func(s *thread.Thread) error {
		if mode < thread.PermissionSupervised || mode > thread.PermissionAuto {
			return fmt.Errorf("%w: permission mode %d", thread.ErrInvalidArgument, mode)
		}
		s.PermissionMode = mode
		return nil
	})
}

// SetEffort implements thread.Store: the row's effort changes at once (no restart to
// fake).
func (f *Fake) SetEffort(ctx context.Context, id, effort string) (thread.Thread, error) {
	return f.mutateFor(ctx, fmt.Sprintf("SetEffort %s %s", id, effort), id, func(s *thread.Thread) error {
		if !slices.Contains(thread.Efforts, effort) {
			return fmt.Errorf("%w: effort %q", thread.ErrInvalidArgument, effort)
		}
		s.Effort = effort
		return nil
	})
}

// PutMcp sets a thread's MCP status (nil: none) and publishes McpChanged.
func (f *Fake) PutMcp(id string, s *thread.McpStatus) {
	f.mu.Lock()
	snap, ok := f.items[id]
	if !ok {
		snap = &thread.ItemsSnapshot{ThreadID: id}
		f.items[id] = snap
	}
	snap.Seq++
	f.bookkeeping[id]++
	snap.Mcp = s
	ev := thread.McpChanged{ThreadID: id, Seq: snap.Seq, Status: s}
	f.mu.Unlock()
	bus.Publish[thread.ThreadEvent](f.bus, ev)
}

// McpStatus records "McpStatus <id>" (" refresh" when asked) and returns what PutMcp
// left; a refresh stamps CheckedAt with Now and the refresh trigger.
func (f *Fake) McpStatus(_ context.Context, id string, refresh bool) (*thread.McpStatus, error) {
	call := "McpStatus " + id
	if refresh {
		call += " refresh"
	}
	f.mu.Lock()
	if err := f.record(call); err != nil {
		f.mu.Unlock()
		return nil, err
	}
	s, err := f.get(id)
	if err == nil {
		err = refuseTranscriptMissing(s) // transcript.go
	}
	if err != nil {
		f.mu.Unlock()
		return nil, err
	}
	cur := f.itemsLocked(id).Mcp
	f.mu.Unlock()
	if !refresh || cur == nil {
		return cur, nil
	}
	next := *cur
	next.CheckedAt, next.Trigger, next.Server = f.Now(), thread.McpTriggerRefresh, ""
	f.PutMcp(id, &next)
	return &next, nil
}

// SetMcpReconnectError makes McpReconnect of server report msg (the server stays as it
// is), like Claude refusing a server that still fails.
func (f *Fake) SetMcpReconnectError(server, msg string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.mcpErrs == nil {
		f.mcpErrs = map[string]string{}
	}
	f.mcpErrs[server] = msg
}

// McpReconnect records "McpReconnect <id> <server>" and marks the server connected (its
// error cleared) unless SetMcpReconnectError named it. An unknown server is ErrNotFound.
func (f *Fake) McpReconnect(_ context.Context, id, server string) (thread.McpReconnectResult, error) {
	f.mu.Lock()
	if err := f.record("McpReconnect " + id + " " + server); err != nil {
		f.mu.Unlock()
		return thread.McpReconnectResult{}, err
	}
	s, err := f.get(id)
	if err == nil {
		err = refuseTranscriptMissing(s) // transcript.go
	}
	if err != nil {
		f.mu.Unlock()
		return thread.McpReconnectResult{}, err
	}
	cur := f.itemsLocked(id).Mcp
	msg := f.mcpErrs[server]
	f.mu.Unlock()
	if cur == nil || !slices.ContainsFunc(cur.Servers, func(s thread.McpServer) bool { return s.Name == server }) {
		return thread.McpReconnectResult{}, fmt.Errorf("%w: thread %s has no MCP server %q", thread.ErrNotFound, id, server)
	}
	next := thread.McpStatus{CheckedAt: f.Now(), Trigger: thread.McpTriggerReconnect, Server: server, Servers: slices.Clone(cur.Servers)}
	if msg == "" {
		for i, s := range next.Servers {
			if s.Name == server {
				s.Status, s.Error = thread.McpConnected, ""
				next.Servers[i] = s
			}
		}
	}
	f.PutMcp(id, &next)
	return thread.McpReconnectResult{Status: &next, Error: msg}, nil
}

// Removed returns the tombstone Remove kept of id (thread.Store.Removed). The fake
// keeps them for good: tests set the clock.
func (f *Fake) Removed(id string) (thread.RemovedThread, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	r, ok := f.removed[id]
	return r, ok
}

// ListRemoved returns the tombstones o selects (thread.FilterRemoved).
func (f *Fake) ListRemoved(_ context.Context, o thread.ListOptions) ([]thread.RemovedThread, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]thread.RemovedThread, 0, len(f.removed))
	for _, r := range f.removed {
		out = append(out, r)
	}
	return thread.FilterRemoved(out, o), nil
}

package command

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ember.* (docs/notes/ember-2-store.md): Ember, the resident agent. Its task board, its
// memory and its epochs, for Ember itself (it runs the CLI from its thread) and for the
// user's CLI; the GUI reads the board through EmberService. Palette-hidden
// (keys/bindings.ts): CLI first.

// EmberBackend is the Ember store (*ember.Store) as the ember.* commands use it.
type EmberBackend interface {
	ReviewReset(context.Context) (ember.ResetReview, error)
	Reset(context.Context, string, string) (ember.ResetResult, error)
	Snapshot() *ember.Snapshot
	Dir() string
	RequestHistory(ctx context.Context) (ember.RequestHistory, error)
	Recall(ctx context.Context, around string) (ember.RecallHistory, error)
	RecordRequest(ctx context.Context, c ember.RequestChange) (ember.Request, error)
	ProposeFollowUps(ctx context.Context, itemID string, changes []ember.FollowUpChange) (ember.FollowUpProposal, error)
	DecideFollowUps(ctx context.Context, proposalID string, approve bool) error
	ActOnFollowUp(ctx context.Context, action ember.FollowUpAction) (ember.FollowUp, error)
	TaskIDs() []string
	ListVersions(context.Context, string) ([]ember.Version, error)
	CheckTask(n ember.NewTask) error
	AddTask(ctx context.Context, n ember.NewTask) (ember.Task, error)
	UpdateTask(ctx context.Context, id string, u ember.TaskUpdate) (ember.Task, error)
	Remember(fact string) (string, error)
	MemoryEntries() ([]ember.MemoryEntry, error)
	AddMemory(ember.MemoryEntry) (ember.MemoryEntry, error)
	EditMemory(ember.MemoryEntry) (ember.MemoryEntry, error)
	ForgetMemory(id string) (ember.MemoryEntry, error)
	Reseed(ctx context.Context) (ember.Status, error)
	Await(ctx context.Context, done func(*ember.Snapshot) bool) (*ember.Snapshot, error)
}

var _ EmberBackend = (*ember.Store)(nil)

// EmberDeps are the ember.* commands' dependencies: the store, the settings for
// ember.enable and ember.disable, and the thread store for ember.task.done's branch
// check (ember.task.start creates its worker through thread.new in the registry).
type EmberDeps struct {
	Ember    EmberBackend
	Settings SettingsBackend
	Thread   ThreadBackend
	// RemoteBranch reports whether origin/<branch> exists in a worktree. Default: git
	// rev-parse there.
	RemoteBranch func(ctx context.Context, worktree, branch string) (bool, error)
	// NewTaskID makes the id of a task ember.task.start adds once its worker started.
	// Default ember.NewTaskID.
	NewTaskID func() (string, error)
	// Now is the clock of the board's times. Default time.Now.
	Now func() time.Time
}

// emberCategory is the commands' category (and guide topic).
const emberCategory = "Ember"

// emberEnabledKey is the setting ember.enable and ember.disable set (settings imports
// this package, so its constant is not reachable here).
const emberEnabledKey = "ember.enabled"

// emberEnableWait bounds how long ember.enable waits for the resident thread.
const emberEnableWait = 10 * time.Second

// RegisterEmber registers ember.status, ember.board, ember.remember, ember.reseed,
// ember.enable, ember.disable, private memory, requests, follow-ups and tasks.
// ember.task.start invokes thread.new through r.
func RegisterEmber(r *Registry, d EmberDeps) error {
	if d.Ember == nil {
		d.Ember = noEmber{}
	}
	if d.Now == nil {
		d.Now = time.Now
	}
	if d.RemoteBranch == nil {
		d.RemoteBranch = gitRemoteBranch
	}
	if d.NewTaskID == nil {
		d.NewTaskID = ember.NewTaskID
	}
	r.SetIDLister(EmberTaskID, func(context.Context) ([]string, error) { return d.Ember.TaskIDs(), nil })
	// status is res, of a change to Ember, with Ember's state as ember.status gives it.
	status := func(ctx context.Context, c Context, res Result) (Result, error) {
		return changedRecord[pageapi.EmberState](ctx, r, c, res, "ember.status", nil), nil
	}
	setEnabled := func(ctx context.Context, c Context, on bool) (Result, error) {
		if d.Settings == nil {
			return Result{}, connect.NewError(connect.CodeUnimplemented, errors.New("no settings store"))
		}
		if _, err := d.Settings.Update(ctx, connect.NewRequest(&v1.UpdateSettingsRequest{
			Values: map[string]string{emberEnabledKey: fmt.Sprint(on)},
		})); err != nil {
			return Result{}, err
		}
		wctx, cancel := context.WithTimeout(ctx, emberEnableWait)
		defer cancel()
		snap, err := d.Ember.Await(wctx, func(s *ember.Snapshot) bool { return s.Status.Enabled == on && (!on || s.Status.ThreadID != "") })
		if err != nil && ctx.Err() != nil {
			return Result{}, err
		}
		res := Result{Message: "Ember is on: thread " + snap.Status.ThreadID + " in " + d.Ember.Dir()}
		switch {
		case !on:
			res.Message = "Ember is off; its thread stays (" + snap.Status.ThreadID + ")"
		case snap.Status.ThreadID == "":
			res.Message = "Ember is on; its thread is being made (code-foundry ember status)"
		}
		return status(ctx, c, res)
	}
	return errors.Join(r.RegisterAll(
		Command{
			Name:         "ember.status",
			JSON:         reflect.TypeFor[pageapi.EmberState](),
			NoPalette:    true,
			ReadOnly:     true,
			Title:        "Ember: Status",
			Description:  "Whether Ember is on, its thread, its epoch (fresh sessions so far), the context size against the epoch limit, the epoch's age and its open tasks.",
			Category:     emberCategory,
			NoKeybinding: true,
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				v := emberStatusView(d.Ember.Snapshot().Status, d.Ember.Dir(), d.Now())
				return withRead[pageapi.EmberState](ctx, r, c, "ember.status", a, Result{Message: formatEmberStatus(v)}, nil)
			},
		},
		Command{
			Name:         "ember.board",
			JSON:         reflect.TypeFor[pageapi.EmberBoardResult](),
			NoPalette:    true,
			ReadOnly:     true,
			Title:        "Ember: Board",
			Description:  "Print Ember's task board as markdown: in progress, up next, blocked and done today, with ids and each worker's progress.",
			Category:     emberCategory,
			NoKeybinding: true,
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				snap := d.Ember.Snapshot()
				res := Result{Message: strings.TrimRight(ember.RenderBoard(snap.Tasks, snap.Timers, d.Now(), time.Local), "\n")}
				return withRead[pageapi.EmberBoardResult](ctx, r, c, "ember.board", a, res, nil)
			},
		},
		Command{
			Name:         "ember.remember",
			JSON:         reflect.TypeFor[EmberRemembered](),
			NoPalette:    true,
			Title:        "Ember: Remember",
			NoIndex:      true,
			Description:  "Append a dated note to Ember's private MEMORY.md. Use ember.memory.add for a fact with a kind and source.",
			Category:     emberCategory,
			NoKeybinding: true,
			Args:         []ArgSpec{{Name: "fact", Type: String, Required: true, Positional: true, Description: "The fact, one line (at most 1000 characters)"}},
			Run: func(_ context.Context, c Context, a Args) (Result, error) {
				if err := emberMemoryAccess(c, d.Ember); err != nil {
					return Result{}, err
				}
				line, err := d.Ember.Remember(a.String("fact"))
				if err != nil {
					return Result{}, emberErr("fact", err)
				}
				return Result{Message: "remembered: " + line, JSON: EmberRemembered{Line: line}}, nil
			},
		},
		Command{
			Name:      "ember.reseed",
			JSON:      reflect.TypeFor[pageapi.EmberState](),
			NoPalette: true,
			Title:     "Ember: New Epoch",
			Description: "Start a new epoch now: consolidate Ember's memory (a one-shot claude -p), rebuild its seed and give it a " +
				"fresh session. Its next message starts the new session; a running turn ends first.",
			Category:     emberCategory,
			NoKeybinding: true,
			Run: func(ctx context.Context, c Context, _ Args) (Result, error) {
				st, err := d.Ember.Reseed(ctx)
				if err != nil {
					return Result{}, emberErr("", err)
				}
				msg := fmt.Sprintf("Ember is in epoch %d; its next message starts a fresh session", st.Epoch)
				if st.LastConsolidationError != "" {
					msg += " (its memory was kept as it was: " + st.LastConsolidationError + ")"
				}
				return status(ctx, c, Result{Message: msg})
			},
		},
		Command{
			Name:         "ember.enable",
			JSON:         reflect.TypeFor[pageapi.EmberState](),
			NoPalette:    true,
			Title:        "Ember: Turn On",
			Description:  "Turn Ember on (the ember.enabled setting): its thread is made on first use, in ~/.code-foundry/residents/ember.",
			Category:     emberCategory,
			NoKeybinding: true,
			Run:          func(ctx context.Context, c Context, _ Args) (Result, error) { return setEnabled(ctx, c, true) },
		},
		Command{
			Name:         "ember.disable",
			JSON:         reflect.TypeFor[pageapi.EmberState](),
			NoPalette:    true,
			Title:        "Ember: Turn Off",
			Description:  "Turn Ember off (the ember.enabled setting): its process stops and its timers go; its thread, memory and board stay.",
			Category:     emberCategory,
			NoKeybinding: true,
			Run:          func(ctx context.Context, c Context, _ Args) (Result, error) { return setEnabled(ctx, c, false) },
		},
	), registerEmberTasks(r, d), registerEmberMemory(r, d.Ember), registerEmberRequests(r, d), registerEmberFollowUps(r, d), registerEmberReset(r, d.Ember))
}

// emberErr maps an Ember store error: a bad argument is arg's (or the command's)
// InvalidArgument, a missing task NotFound, a refusal FailedPrecondition.
func emberErr(arg string, err error) error {
	switch {
	case errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) || connect.CodeOf(err) != connect.CodeUnknown:
		return err
	case errors.Is(err, ember.ErrInvalidArgument), errors.Is(err, ember.ErrGoneAfter):
		return InvalidArg(arg, "%s", err)
	case errors.Is(err, ember.ErrNotFound):
		return connect.NewError(connect.CodeNotFound, err)
	case errors.Is(err, ember.ErrFailedPrecondition):
		return connect.NewError(connect.CodeFailedPrecondition, err)
	}
	return Failed(err)
}

// EmberRemembered is ember.remember's JSON.
type EmberRemembered struct {
	Line string `json:"line" doc:"The line that MEMORY.md got, with its date."`
}

// emberStatusText is what ember.status's text says.
type emberStatusText struct {
	Enabled                bool            `json:"enabled"`
	ThreadID               string          `json:"threadId,omitempty"`
	Dir                    string          `json:"dir"`
	Epoch                  int             `json:"epoch,omitempty"`
	EpochStartedAt         *time.Time      `json:"epochStartedAt,omitempty"`
	EpochAgeSeconds        int64           `json:"epochAgeSeconds,omitempty"`
	ContextTokens          int64           `json:"contextTokens"`
	EpochContextTokens     int64           `json:"epochContextTokens"`
	Consolidating          bool            `json:"consolidating,omitempty"`
	LastConsolidatedAt     *time.Time      `json:"lastConsolidatedAt,omitempty"`
	LastConsolidationError string          `json:"lastConsolidationError,omitempty"`
	Counts                 emberCountsText `json:"counts"`
	OpenTasks              int             `json:"openTasks"`

	// Consolidation is what memory consolidations cost (ember_consolidation_usage.go).
	Consolidation *EmberConsolidationView `json:"consolidation,omitempty"`
}

// emberCountsText is the tasks per state.
type emberCountsText struct {
	Todo      int `json:"todo"`
	Doing     int `json:"doing"`
	Blocked   int `json:"blocked"`
	Done      int `json:"done"`
	Cancelled int `json:"cancelled"`
}

func emberStatusView(s ember.Status, dir string, now time.Time) emberStatusText {
	v := emberStatusText{
		Enabled: s.Enabled, ThreadID: s.ThreadID, Dir: dir, Epoch: s.Epoch, ContextTokens: s.ContextTokens,
		EpochContextTokens: s.EpochContextTokens, Consolidating: s.Consolidating, LastConsolidationError: s.LastConsolidationError,
		Counts:    emberCountsText{Todo: s.Counts.Todo, Doing: s.Counts.Doing, Blocked: s.Counts.Blocked, Done: s.Counts.Done, Cancelled: s.Counts.Cancelled},
		OpenTasks: s.Counts.Todo + s.Counts.Doing + s.Counts.Blocked,
	}
	v.Consolidation = emberConsolidationView(s)
	if !s.EpochStartedAt.IsZero() {
		at := s.EpochStartedAt
		v.EpochStartedAt, v.EpochAgeSeconds = &at, int64(now.Sub(at)/time.Second)
	}
	if !s.LastConsolidatedAt.IsZero() {
		at := s.LastConsolidatedAt
		v.LastConsolidatedAt = &at
	}
	return v
}

// formatEmberStatus is ember.status's text.
func formatEmberStatus(v emberStatusText) string {
	var b strings.Builder
	state := "off"
	if v.Enabled {
		state = "on"
	}
	fmt.Fprintf(&b, "Ember: %s (%s)\n", state, v.Dir)
	if v.ThreadID == "" {
		b.WriteString("thread: none yet (code-foundry ember enable)\n")
	} else {
		epoch := fmt.Sprintf("epoch %d", v.Epoch)
		if v.EpochStartedAt != nil {
			epoch += fmt.Sprintf(" since %s (%s)", v.EpochStartedAt.Local().Format("Jan 2 15:04"), ember.Age(time.Duration(v.EpochAgeSeconds)*time.Second))
		}
		fmt.Fprintf(&b, "thread: %s, %s, context %s of %s tokens\n", v.ThreadID, epoch, compactTokens(v.ContextTokens), compactTokens(v.EpochContextTokens))
	}
	c := v.Counts
	fmt.Fprintf(&b, "tasks: %d doing, %d todo, %d blocked, %d done, %d cancelled\n", c.Doing, c.Todo, c.Blocked, c.Done, c.Cancelled)
	switch {
	case v.Consolidating:
		b.WriteString("a new epoch is being prepared (consolidating its memory)\n")
	case v.LastConsolidatedAt != nil && v.LastConsolidationError != "":
		fmt.Fprintf(&b, "last consolidation %s failed: %s\n", v.LastConsolidatedAt.Local().Format("Jan 2 15:04"), v.LastConsolidationError)
	case v.LastConsolidatedAt != nil:
		fmt.Fprintf(&b, "last consolidation %s\n", v.LastConsolidatedAt.Local().Format("Jan 2 15:04"))
	}
	b.WriteString(emberConsolidationLine(v.Consolidation))
	return strings.TrimRight(b.String(), "\n")
}

// compactTokens is n as "45.2K" or "1.2M".
func compactTokens(n int64) string {
	switch {
	case n >= 1_000_000:
		return fmt.Sprintf("%.1fM", float64(n)/1e6)
	case n >= 1000:
		return fmt.Sprintf("%.1fK", float64(n)/1e3)
	}
	return fmt.Sprint(n)
}

// noEmber is the backend without an Ember store: reads are empty and everything else
// fails with Unimplemented, so the commands still list.
type noEmber struct{}

var errNoEmber = connect.NewError(connect.CodeUnimplemented, errors.New("this daemon has no Ember store"))

func (noEmber) Snapshot() *ember.Snapshot     { return &ember.Snapshot{} }
func (noEmber) Dir() string                   { return "" }
func (noEmber) TaskIDs() []string             { return nil }
func (noEmber) CheckTask(ember.NewTask) error { return errNoEmber }
func (noEmber) ListVersions(context.Context, string) ([]ember.Version, error) {
	return nil, errNoEmber
}
func (noEmber) AddTask(context.Context, ember.NewTask) (ember.Task, error) {
	return ember.Task{}, errNoEmber
}
func (noEmber) UpdateTask(context.Context, string, ember.TaskUpdate) (ember.Task, error) {
	return ember.Task{}, errNoEmber
}
func (noEmber) MemoryEntries() ([]ember.MemoryEntry, error) { return nil, errNoEmber }
func (noEmber) AddMemory(ember.MemoryEntry) (ember.MemoryEntry, error) {
	return ember.MemoryEntry{}, errNoEmber
}
func (noEmber) EditMemory(ember.MemoryEntry) (ember.MemoryEntry, error) {
	return ember.MemoryEntry{}, errNoEmber
}
func (noEmber) ForgetMemory(string) (ember.MemoryEntry, error) {
	return ember.MemoryEntry{}, errNoEmber
}
func (noEmber) Remember(string) (string, error)              { return "", errNoEmber }
func (noEmber) Reseed(context.Context) (ember.Status, error) { return ember.Status{}, errNoEmber }
func (noEmber) Await(ctx context.Context, _ func(*ember.Snapshot) bool) (*ember.Snapshot, error) {
	return &ember.Snapshot{}, errNoEmber
}

func (noEmber) Recall(context.Context, string) (ember.RecallHistory, error) {
	return ember.RecallHistory{}, errNoEmber
}
func (noEmber) RequestHistory(context.Context) (ember.RequestHistory, error) {
	return ember.RequestHistory{}, errNoEmber
}
func (noEmber) RecordRequest(context.Context, ember.RequestChange) (ember.Request, error) {
	return ember.Request{}, errNoEmber
}
func (noEmber) ProposeFollowUps(context.Context, string, []ember.FollowUpChange) (ember.FollowUpProposal, error) {
	return ember.FollowUpProposal{}, errNoEmber
}
func (noEmber) DecideFollowUps(context.Context, string, bool) error { return errNoEmber }
func (noEmber) ActOnFollowUp(context.Context, ember.FollowUpAction) (ember.FollowUp, error) {
	return ember.FollowUp{}, errNoEmber
}

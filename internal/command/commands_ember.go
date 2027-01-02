package command

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"time"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ember.*: Ember, the resident agent. Its status and its tasks are everybody's to read, and
// ember.open shows it. How it keeps its tasks, requests and memory is Ember's own (ForEmber):
// Ember runs those from its thread, the user from the window or a terminal of theirs, and
// everybody else sends Ember a message. What decides or forgets for the user is the user's
// alone (ForUser). The GUI reads the board through EmberService. Palette-hidden: CLI first.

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
	MemoryEntries() ([]ember.MemoryEntry, error)
	AddMemory(ember.MemoryEntry) (ember.MemoryEntry, error)
	EditMemory(ember.MemoryEntry) (ember.MemoryEntry, error)
	ForgetMemory(ctx context.Context, id string) (ember.MemoryEntry, error)
	ForgetStands(p undo.Part) (undo.Where, string)
	RestoreMemory(p undo.Part) (ember.MemoryEntry, error)
	FinishForget(p undo.Part)
	Await(ctx context.Context, done func(*ember.Snapshot) bool) (*ember.Snapshot, error)
}

var _ EmberBackend = (*ember.Store)(nil)

// EmberDeps are the ember.* commands' dependencies: the store, the thread store for
// ember.task.done's branch check (ember.task.start creates its worker through thread.new in
// the registry) and the layout for ember.open. Ember is turned on and off with settings set
// ember.enabled.
type EmberDeps struct {
	Ember  EmberBackend
	Thread ThreadBackend
	// Layout is where ember.open shows Ember.
	Layout layoutstore.Store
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

// emberSettleWait bounds how long settings.set waits for Ember's thread after turning it on.
const emberSettleWait = 10 * time.Second

// EmberSettle is SettingsDeps.Settle for Ember: after ember.enabled is set, it waits until
// Ember is on and has its thread, or off, as turning Ember on or off by its own commands did, so that the
// next call can send it a message.
func EmberSettle(e EmberBackend) func(context.Context, map[string]string) {
	return func(ctx context.Context, values map[string]string) {
		v, ok := values["ember.enabled"]
		if !ok || e == nil {
			return
		}
		on := v == "true"
		ctx, cancel := context.WithTimeout(ctx, emberSettleWait)
		defer cancel()
		_, _ = e.Await(ctx, func(s *ember.Snapshot) bool { return s.Status.Enabled == on && (!on || s.Status.ThreadID != "") })
	}
}

// RegisterEmber registers ember.status, ember.open, private memory, requests, follow-ups and
// tasks. ember.task.start invokes thread.new through r.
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
	r.SetEmberThread(func() string { return d.Ember.Snapshot().Status.ThreadID })
	return errors.Join(r.RegisterAll(
		emberOpen(d),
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
				// One read, which the text shows and --json is.
				st, err := readOnce[pageapi.EmberState](ctx, r, c, "ember.status", a, nil)
				if err != nil {
					return Result{}, err
				}
				return Result{Message: formatEmberStatus(st, d.Now()), JSON: st}, nil
			},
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
		return refuse.Connect(connect.CodeFailedPrecondition, err)
	}
	return Failed(err)
}

// formatEmberStatus is ember.status's text, of its read.
func formatEmberStatus(v pageapi.EmberState, now time.Time) string {
	var b strings.Builder
	state := "off"
	if v.Enabled {
		state = "on"
	}
	fmt.Fprintf(&b, "Ember: %s (%s)\n", state, v.Dir)
	if v.ThreadID == "" {
		b.WriteString("thread: none yet (code-foundry settings set ember.enabled true)\n")
	} else {
		epoch := fmt.Sprintf("epoch %d", v.Epoch)
		if !v.EpochStartedAt.IsZero() {
			epoch += fmt.Sprintf(" since %s (%s)", v.EpochStartedAt.Local().Format("Jan 2 15:04"), ember.Age(now.Sub(v.EpochStartedAt).Truncate(time.Second)))
		}
		fmt.Fprintf(&b, "thread: %s, %s, context %s of %s tokens\n", v.ThreadID, epoch, compactTokens(int64(v.ContextTokens)), compactTokens(int64(v.EpochContextTokens)))
	}
	c := v.Counts
	fmt.Fprintf(&b, "tasks: %d doing, %d todo, %d blocked, %d done, %d cancelled\n", c.Doing, c.Todo, c.Blocked, c.Done, c.Cancelled)
	switch {
	case v.Consolidating:
		b.WriteString("a new epoch is being prepared (consolidating its memory)\n")
	case !v.LastConsolidatedAt.IsZero() && v.LastConsolidationError != "":
		fmt.Fprintf(&b, "last consolidation %s failed: %s\n", v.LastConsolidatedAt.Local().Format("Jan 2 15:04"), v.LastConsolidationError)
	case !v.LastConsolidatedAt.IsZero():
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
func (noEmber) ForgetMemory(context.Context, string) (ember.MemoryEntry, error) {
	return ember.MemoryEntry{}, errNoEmber
}
func (noEmber) ForgetStands(undo.Part) (undo.Where, string) { return undo.Moved, errNoEmber.Error() }
func (noEmber) RestoreMemory(undo.Part) (ember.MemoryEntry, error) {
	return ember.MemoryEntry{}, errNoEmber
}
func (noEmber) FinishForget(undo.Part) {}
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

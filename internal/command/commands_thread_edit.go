package command

import (
	"context"
	"fmt"
	"strings"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/model"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	threadstore "github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// thread.edit changes what a thread runs with: its model, reasoning, permissions, budget,
// labels and workspace. It took over six setters, which differed in when a change applies,
// and the message says it for each: model and permissions at once (Claude takes them live),
// reasoning once the turn ends (Claude restarts for it), the workspace from the thread's next
// start, labels and the budget at once.
//
// A call with several applies all of them or none. What can be checked without changing
// anything is checked first. Then the changes go from the cheapest to undo: the workspace (an
// unknown one is refused there), labels and the budget, which only the row holds, then the
// three that Claude takes, any of which a setup refuses and a live Claude may fail, reasoning
// last, as it restarts Claude. A failure undoes the changes before it, and says which of them
// it could not.

// noWorkspace is thread.edit --workspace's value for none.
const noWorkspace = "none"

// editRows are the palette's titles of the setters that thread.edit took over. A row gives a
// value only because a row has to: the palette asks for it (Ask), with that one highlighted.
var editRows = []Row{
	{Args: map[string]string{"model": "claude-opus-5-5[1m]"}, Title: "Set Thread Model", Ask: []string{"model"}},
	{Args: map[string]string{"permission": "auto"}, Title: "Set Thread Permissions", Ask: []string{"permission"}},
	{Args: map[string]string{"effort": "medium"}, Title: "Set Thread Reasoning", Ask: []string{"effort"}},
}

func threadEditCmd(b ThreadBackend) Command {
	return Command{
		Name: "thread.edit",
		// --permission changes what the thread may do without asking.
		AnswersForUser: true,
		Page: &PageAction{
			Changes: []string{"thread.list", "thread.read", "undo.list", "worktree.list"},
			// Claude gets 10 s for each of the model and the permissions, and as long to undo one when another fails.
			Takes: time.Minute,
		},
		JSON:  threadRecord,
		Title: "Edit Thread",
		Description: "Change what a thread runs with. Model and permissions apply at once; reasoning once the turn ends " +
			"(Claude restarts, the conversation continues); the workspace from the thread's next start; labels and the budget at once. " +
			"Several in one call apply all or none.",
		Category:     "Thread",
		NoPalette:    true,
		NoKeybinding: true,
		Rows:         editRows,
		Args: []ArgSpec{
			threadArg(),
			{Name: "model", Type: Enum, Enum: ThreadModels, Description: threadModelHelp},
			{Name: "effort", Type: Enum, Enum: ThreadEfforts, Description: "Reasoning: " + strings.Join(ThreadEfforts, ", ")},
			{Name: "permission", Type: Enum, Enum: ThreadPermissions, Description: "supervised, accept-edits, or auto"},
			{Name: "budget", Type: String, Description: "Spending limit in USD at Claude API rates, e.g. 5.00; 0 removes it. " +
				"Reaching it while Claude works interrupts Claude and the thread needs attention (\"budget reached\"); a budget above the cost re-arms it"},
			{Name: "add-label", Type: String, Repeatable: true, Description: "Labels to add (a-z, 0-9, -, _, . and /; up to 40 characters each), comma-separated or repeated"},
			{Name: "remove-label", Type: String, Repeatable: true, Description: "Labels to remove, before those added"},
			{Name: "workspace", Type: String, Description: "Workspace id or name for the thread to reference (its instructions and skills), or " + noWorkspace + ". Its projects stay"},
		},
		When: hasThread,
		Asks: editThreadAsk(b),
		Undo: threadUndo(b, editUndoLabel(b)),
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			return editThread(ctx, b, a)
		},
	}
}

// edit is one change of thread.edit: how to make it, how to undo it, and how the message says it.
type edit struct {
	field string
	apply func(context.Context) (*v1.Thread, error)
	undo  func(context.Context) error
	said  func(*v1.Thread) string
}

func editThread(ctx context.Context, b ThreadBackend, a Args) (Result, error) {
	// What the args alone refuse, before the thread is read.
	budget, err := editBudget(a)
	if err != nil {
		return Result{}, err
	}
	if err := checkLabels(nil, a); err != nil {
		return Result{}, err
	}
	id := a.String("thread")
	s, err := b.Get(ctx, id, false)
	if err != nil {
		return Result{}, err
	}
	edits, err := threadEdits(b, s, a, budget)
	if err != nil {
		return Result{}, err
	}
	if len(edits) == 0 {
		return Result{}, InvalidArg("model", "give what to change: model, effort, permission, budget, add-label, remove-label or workspace")
	}
	// Each change is recorded for the call's undo as its store saves it. A failure puts back the
	// changes before it, unrecorded: when all are back, the undo goes with them, and else it keeps
	// what stayed changed.
	rollback := undo.WithRecorder(ctx, nil)
	if ctx, err = undoingThread(ctx); err != nil {
		return Result{}, err
	}
	var done []edit
	for _, e := range edits {
		t, err := e.apply(ctx)
		if err != nil {
			// The store may name the field itself ("workspace: not found").
			if !strings.HasPrefix(err.Error(), e.field+":") {
				err = fmt.Errorf("%s: %w", e.field, err)
			}
			stayed, err := undoEdits(rollback, done, err)
			if !stayed {
				undo.From(ctx).Forget(ctx)
			}
			return Result{}, err
		}
		s, done = t, append(done, e)
	}
	said := make([]string, 0, len(done))
	for _, e := range done {
		said = append(said, e.said(s))
	}
	return Result{Message: "thread " + threadLabel(s) + ": " + strings.Join(said, "; "), JSON: publicrecord.Thread(s)}, nil
}

// undoEdits puts back what done changed, the last first, and is err with what stayed changed;
// stayed says whether anything did.
func undoEdits(ctx context.Context, done []edit, err error) (stayed bool, _ error) {
	var kept []string
	for i := len(done) - 1; i >= 0; i-- {
		if done[i].undo(ctx) != nil {
			kept = append(kept, done[i].field)
		}
	}
	if len(kept) > 0 {
		return true, fmt.Errorf("%w; %s stayed changed", err, strings.Join(kept, " and "))
	}
	if len(done) > 0 {
		return false, fmt.Errorf("%w; nothing changed", err)
	}
	return false, err
}

// editBudget is thread.edit's budget in USD, checked; 0 when not given (Has tells them apart).
func editBudget(a Args) (float64, error) {
	if !a.Has("budget") {
		return 0, nil
	}
	usd, err := parseUSD("budget", a.String("budget"))
	if err != nil {
		return 0, err
	}
	if err := threadstore.CheckBudget(usd); err != nil {
		return 0, InvalidArg("budget", "%s", strings.TrimPrefix(err.Error(), threadstore.ErrInvalidArgument.Error()+": "))
	}
	return usd, nil
}

// checkLabels refuses labels that cur with the call's labels added and removed cannot have:
// with nil, labels no thread can have.
func checkLabels(cur []string, a Args) error {
	if !a.Has("add-label") && !a.Has("remove-label") {
		return nil
	}
	if _, err := threadstore.EditLabels(cur, splitList(a.String("add-label")), splitList(a.String("remove-label")), false); err != nil {
		return InvalidArg(labelArg(a), "%s", strings.TrimPrefix(err.Error(), threadstore.ErrInvalidArgument.Error()+": "))
	}
	return nil
}

// threadEdits are the changes a call asks of s, in the order they are made, once what can be
// checked without making them was.
func threadEdits(b ThreadBackend, s *v1.Thread, a Args, budget float64) ([]edit, error) {
	id := s.GetId()
	var out []edit
	if a.Has("workspace") {
		was, ws := s.GetWorkspaceId(), a.String("workspace")
		if ws == noWorkspace {
			ws = ""
		}
		out = append(out, edit{field: "workspace",
			apply: func(ctx context.Context) (*v1.Thread, error) { return b.SetWorkspace(ctx, id, ws) },
			undo:  func(ctx context.Context) error { _, err := b.SetWorkspace(ctx, id, was); return err },
			said: func(t *v1.Thread) string {
				if t.GetWorkspaceId() == "" {
					return "references no workspace from its next start"
				}
				return "references workspace " + t.GetWorkspaceId() + " from its next start"
			}})
	}
	if a.Has("add-label") || a.Has("remove-label") {
		add, remove := splitList(a.String("add-label")), splitList(a.String("remove-label"))
		if err := checkLabels(s.GetLabels(), a); err != nil {
			return nil, err
		}
		was := s.GetLabels()
		out = append(out, edit{field: "labels",
			apply: func(ctx context.Context) (*v1.Thread, error) {
				return b.Label(ctx, LabelThreadParams{ID: id, Add: add, Remove: remove})
			},
			undo: func(ctx context.Context) error {
				_, err := b.Label(ctx, LabelThreadParams{ID: id, Clear: true, Add: was})
				return err
			},
			said: func(t *v1.Thread) string { return "labels " + labelList(t) }})
	}
	if a.Has("budget") {
		was := s.GetBudgetUsd()
		out = append(out, edit{field: "budget",
			apply: func(ctx context.Context) (*v1.Thread, error) { return b.SetBudget(ctx, id, budget) },
			undo:  func(ctx context.Context) error { _, err := b.SetBudget(ctx, id, was); return err },
			said: func(t *v1.Thread) string {
				spent := "spent " + formatUSD(t.GetCostUsd())
				if t.GetBudgetUsd() == 0 {
					return "no budget (" + spent + ")"
				}
				return "budget " + formatBudget(t.GetBudgetUsd()) + " (" + spent + ")"
			}})
	}
	if a.Has("model") {
		was, m := s.GetModel(), a.String("model")
		out = append(out, edit{field: "model",
			apply: func(ctx context.Context) (*v1.Thread, error) { return b.SetModel(ctx, id, m) },
			undo:  func(ctx context.Context) error { _, err := b.SetModel(ctx, id, was); return err },
			said:  func(t *v1.Thread) string { return "uses " + model.Label(t.GetModel()) }})
	}
	if a.Has("permission") {
		was, p := s.GetPermissionMode(), a.String("permission")
		out = append(out, edit{field: "permission",
			apply: func(ctx context.Context) (*v1.Thread, error) {
				return b.SetPermissionMode(ctx, id, threadPermissionModes[p])
			},
			undo: func(ctx context.Context) error { _, err := b.SetPermissionMode(ctx, id, was); return err },
			said: func(*v1.Thread) string { return "runs " + p }})
	}
	if a.Has("effort") {
		was, e := s.GetEffort(), a.String("effort")
		out = append(out, edit{field: "effort",
			apply: func(ctx context.Context) (*v1.Thread, error) { return b.SetEffort(ctx, id, e) },
			undo:  func(ctx context.Context) error { _, err := b.SetEffort(ctx, id, was); return err },
			said:  effortSaid})
	}
	return out, nil
}

// labelArg is the label argument that a refused label came in, for the error.
func labelArg(a Args) string {
	if a.Has("add-label") {
		return "add-label"
	}
	return "remove-label"
}

// effortSaid says when a thread's new reasoning applies: after the running turn, from its next
// message when Claude is not running, else now (Claude restarts with it, being idle).
func effortSaid(t *v1.Thread) string {
	switch {
	case t.GetEffortPending() && onTurn(t):
		return "reasoning " + t.GetEffort() + " after this turn"
	case notRunning(t):
		return "reasoning " + t.GetEffort() + " from its next message"
	}
	return "restarts with reasoning " + t.GetEffort()
}

package command

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/ember"
)

// ember.task.*: Ember's task board. A task is a unit of work, optionally owned by a
// worker thread whose progress (status, report, age) is derived when it is read.

// registerEmberTasks registers ember.task.add, ember.task.update, ember.task.done,
// ember.task.start, ember.task.cancel, ember.task.list, ember.task.show,
// ember.task.versions and ember.task.revise.
func registerEmberTasks(r *Registry, d EmberDeps) error {
	idArg := ArgSpec{Name: "id", Type: String, Required: true, Positional: true, ID: EmberTaskID, Description: "Task id (t-…; a unique suffix of 4+ characters)"}
	stateArg := ArgSpec{Name: "state", Type: Enum, Enum: ember.StateNames, Description: "todo, doing, blocked, done or cancelled"}
	threadArg := ArgSpec{Name: "thread", Type: String, ID: ThreadID, Description: "The worker thread that owns the task"}
	one := func(t ember.Task, verb string) Result {
		snap := d.Ember.Snapshot()
		msg := verb + " " + emberTaskLine(t, snap.Tasks, d.Now())
		if p, ok := snap.ParentToClose(t.ID); ok && !t.State.Open() {
			// The last piece closed: the parent waits on Ember alone (ember.Unclosed).
			msg += "\nevery piece of " + p.ID + " " + strconv.Quote(p.Title) + " is closed now: check them together, then close it " +
				"(code-foundry ember task done " + p.ID + " \"<outcome>\")"
		}
		return Result{Message: msg, JSON: emberTaskView(t, snap.Tasks, d.Now())}
	}
	update := func(ctx context.Context, id, verb string, u ember.TaskUpdate) (Result, error) {
		t, err := d.Ember.UpdateTask(ctx, id, u)
		if err != nil {
			return Result{}, emberErr("id", err)
		}
		return one(t, verb), nil
	}
	ptr := func(a Args, name string) *string {
		if !a.Has(name) {
			return nil
		}
		v := a.String(name)
		return &v
	}
	return r.RegisterAll(
		Command{
			Name:      "ember.task.add",
			Page:      PageDrives,
			NoPalette: true,
			Title:     "Ember: Add Task",
			Description: "Add a task to Ember's board, at the end (state todo unless given). A subtask names its parent " +
				"(a top-level task: one level only). Prints the task's id.",
			Category:     emberCategory,
			NoKeybinding: true,
			Args: []ArgSpec{
				{Name: "title", Type: String, Required: true, Positional: true, Description: "One line, at most 200 characters"},
				{Name: "detail", Type: String, FileOrStdin: true, Description: "What it takes, at most 4000 characters" + FileInput},
				{Name: "parent", Type: String, ID: EmberTaskID, Description: "The top-level task it is part of"},
				threadArg, stateArg, taskRequestArg,
			},
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				if a.Has("request") {
					if err := emberRequestAccess(c, d.Ember); err != nil {
						return Result{}, err
					}
				}
				n := ember.NewTask{RequestID: a.String("request"), Title: a.String("title"), Detail: a.String("detail"), ParentID: a.String("parent"), ThreadID: a.String("thread")}
				if a.Has("state") {
					s, err := ember.ParseState(a.String("state"))
					if err != nil {
						return Result{}, InvalidArg("state", "%s", err)
					}
					n.State = s
				}
				t, err := d.Ember.AddTask(ctx, n)
				if err != nil {
					return Result{}, emberErr("title", err)
				}
				return one(t, "added"), nil
			},
		},
		Command{
			Name:      "ember.task.update",
			Page:      PageDrives,
			NoPalette: true,
			Title:     "Ember: Update Task",
			Description: "Change a task: its title, detail, state, worker thread or outcome. Done stamps its done time; " +
				"leaving done clears it.",
			Category:     emberCategory,
			NoKeybinding: true,
			Args: []ArgSpec{
				idArg,
				{Name: "title", Type: String, Description: "New title"},
				{Name: "detail", Type: String, FileOrStdin: true, Description: "New detail" + FileInput},
				stateArg, threadArg,
				{Name: "outcome", Type: String, Description: "What came of it, or why it stopped (at most 2000 characters)"},
			},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				u := ember.TaskUpdate{Title: ptr(a, "title"), Detail: ptr(a, "detail"), ThreadID: ptr(a, "thread"), Outcome: ptr(a, "outcome")}
				if a.Has("state") {
					s, err := ember.ParseState(a.String("state"))
					if err != nil {
						return Result{}, InvalidArg("state", "%s", err)
					}
					u.State = &s
				}
				if u == (ember.TaskUpdate{}) {
					return Result{}, InvalidArg("id", "nothing to change: give title, detail, state, thread or outcome")
				}
				return update(ctx, a.String("id"), "updated", u)
			},
		},
		Command{
			Name:      "ember.task.done",
			Page:      PageState,
			NoPalette: true,
			Title:     "Ember: Task Done",
			Description: "Save a review version and mark the task done with its outcome. Each completion saves another version. With branch, " +
				"origin/<branch> must exist in its worker's worktree first; the task records it (the board shows it).",
			Category:     emberCategory,
			NoKeybinding: true,
			Args: []ArgSpec{idArg, {Name: "outcome", Type: String, Positional: true, Description: "What came of it"},
				{Name: "branch", Type: String, Description: "The branch the worker pushed, recorded on the task: refused unless origin/<branch> exists in its worktree"}},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				s := ember.StateDone
				u := ember.TaskUpdate{State: &s, Outcome: ptr(a, "outcome")}
				if a.Has("branch") {
					branch := strings.TrimPrefix(strings.TrimSpace(a.String("branch")), "origin/")
					if err := checkTaskBranch(ctx, d, a.String("id"), branch); err != nil {
						return Result{}, err
					}
					u.Branch = &branch
				}
				return update(ctx, a.String("id"), "done:", u)
			},
		},
		Command{
			Name: "ember.task.versions", Title: "Ember: List Task Versions", Category: emberCategory,
			Description: "List saved results and review receipts for a task, newest first.",
			NoPalette:   true, NoIndex: true, NoKeybinding: true, ReadOnly: true,
			Args: []ArgSpec{idArg},
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				if err := emberPrivateAccess(c, d.Ember, "versions"); err != nil {
					return Result{}, err
				}
				versions, err := d.Ember.ListVersions(ctx, a.String("id"))
				if err != nil {
					return Result{}, emberErr("id", err)
				}
				var lines []string
				for _, v := range versions {
					line := fmt.Sprintf("v%d %s@%d %s", v.Version, v.TaskID, v.UpdatedAtMs, v.Title)
					for _, part := range []string{v.Branch, v.Outcome, v.Warning} {
						if part != "" {
							line += " · " + part
						}
					}
					lines = append(lines, line)
				}
				if len(lines) == 0 {
					lines = append(lines, "No saved versions.")
				}
				return Result{Message: strings.Join(lines, "\n"), JSON: versions}, nil
			},
		},
		Command{
			Name: "ember.task.revise", Title: "Ember: Reopen Reviewed Task", Category: emberCategory,
			Description: "Reopen the current done result with its worker, clearing the outcome. Refuses an outdated receipt. Send the worker the requested changes, then use ember task done again.",
			NoPalette:   true, NoIndex: true, NoKeybinding: true, Page: PageState,
			Args: []ArgSpec{{Name: "receipt", Type: String, Required: true, Positional: true, Description: "Exact taskId@updatedAtMs from the review"}},
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				if err := emberPrivateAccess(c, d.Ember, "versions"); err != nil {
					return Result{}, err
				}
				receipt := a.String("receipt")
				id, stamp, ok := strings.Cut(receipt, "@")
				if _, err := strconv.ParseInt(stamp, 10, 64); !ok || id == "" || err != nil {
					return Result{}, InvalidArg("receipt", "use taskId@updatedAtMs from the review")
				}
				doing, empty := ember.StateDoing, ""
				return update(ctx, id, "reopened", ember.TaskUpdate{State: &doing, Outcome: &empty, Receipt: receipt})
			},
		},
		emberTaskStart(r, d),
		Command{
			Name:         "ember.task.cancel",
			Page:         PageState,
			NoPalette:    true,
			Title:        "Ember: Cancel Task",
			Description:  "Cancel a task, saying why. Its worker thread, if any, is left as it is.",
			Category:     emberCategory,
			NoKeybinding: true,
			Args:         []ArgSpec{idArg, {Name: "why", Type: String, Positional: true, Description: "Why it is dropped"}},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				s := ember.StateCancelled
				return update(ctx, a.String("id"), "canceled:", ember.TaskUpdate{State: &s, Outcome: ptr(a, "why")})
			},
		},
		Command{
			Name:         "ember.task.list",
			NoPalette:    true,
			ReadOnly:     true,
			Title:        "Ember: List Tasks",
			Description:  "List Ember's open tasks (todo, doing, blocked), one line each with its worker's progress; --all adds done and cancelled ones.",
			Category:     emberCategory,
			NoKeybinding: true,
			Args:         []ArgSpec{{Name: "all", Type: Bool, Description: "Also done and cancelled tasks"}},
			Run: func(_ context.Context, _ Context, a Args) (Result, error) {
				var list []ember.Task
				for _, t := range d.Ember.Snapshot().Tasks {
					if a.Bool("all") || t.State.Open() {
						list = append(list, t)
					}
				}
				if len(list) == 0 {
					msg := "no open tasks (--all includes done and cancelled ones)"
					if a.Bool("all") {
						msg = "no tasks"
					}
					return Result{Message: msg, JSON: []EmberTaskView{}}, nil
				}
				all := d.Ember.Snapshot().Tasks
				return Result{Message: formatEmberTasks(list, all, d.Now()), JSON: emberTaskViews(list, all, d.Now())}, nil
			},
		},
		Command{
			Name:         "ember.task.show",
			NoPalette:    true,
			ReadOnly:     true,
			Title:        "Ember: Show Task",
			Description:  "Show one task: its state, detail, outcome, parent and subtasks, and its worker thread's status and report.",
			Category:     emberCategory,
			NoKeybinding: true,
			Args:         []ArgSpec{idArg},
			Run: func(_ context.Context, _ Context, a Args) (Result, error) {
				snap := d.Ember.Snapshot()
				t, ok := snap.Task(a.String("id"))
				if !ok {
					return Result{}, emberErr("id", fmt.Errorf("%w: no task %s", ember.ErrNotFound, a.String("id")))
				}
				return Result{Message: formatEmberTask(t, snap.Tasks, d.Now()), JSON: emberTaskView(t, snap.Tasks, d.Now())}, nil
			},
		},
	)
}

// EmberTaskView is a task in the ember.task.* commands' JSON.
type EmberTaskView struct {
	ID        string     `json:"id"`
	Title     string     `json:"title"`
	Detail    string     `json:"detail,omitempty"`
	State     string     `json:"state"`
	ParentID  string     `json:"parentId,omitempty"`
	ThreadID  string     `json:"threadId,omitempty"`
	Outcome   string     `json:"outcome,omitempty"`
	Branch    string     `json:"branch,omitempty"`
	Position  int        `json:"position"`
	CreatedAt time.Time  `json:"createdAt"`
	UpdatedAt time.Time  `json:"updatedAt"`
	DoneAt    *time.Time `json:"doneAt,omitempty"`
	// Unclosed says why the task waits on Ember alone (ember.UnclosedWords): its worker
	// reported and is idle, or every piece of it is closed; "" when it does not.
	Unclosed string `json:"unclosed,omitempty"`
	// Thread is the worker's progress, derived now.
	Thread *EmberTaskThreadView `json:"thread,omitempty"`
}

// EmberTaskThreadView is a task's worker thread in the JSON.
type EmberTaskThreadView struct {
	ID            string     `json:"id"`
	Name          string     `json:"name,omitempty"`
	State         string     `json:"state"`
	ReportStatus  string     `json:"reportStatus,omitempty"`
	ReportSummary string     `json:"reportSummary,omitempty"`
	ReportAt      *time.Time `json:"reportAt,omitempty"`
	AgeSeconds    int64      `json:"ageSeconds"`
	Archived      bool       `json:"archived,omitempty"`
	Removed       bool       `json:"removed,omitempty"`
}

// emberTaskViews are ts in the JSON; all is the whole board (a parent's pieces).
func emberTaskViews(ts, all []ember.Task, now time.Time) []EmberTaskView {
	out := make([]EmberTaskView, len(ts))
	for i, t := range ts {
		out[i] = emberTaskView(t, all, now)
	}
	return out
}

// emberTaskView is t in the JSON; all is the whole board (a parent's pieces).
func emberTaskView(t ember.Task, all []ember.Task, now time.Time) EmberTaskView {
	v := EmberTaskView{
		ID: t.ID, Title: t.Title, Detail: t.Detail, State: t.State.String(), ParentID: t.ParentID, ThreadID: t.ThreadID,
		Outcome: t.Outcome, Branch: t.Branch, Position: t.Position, CreatedAt: t.CreatedAt, UpdatedAt: t.UpdatedAt,
		Unclosed: ember.UnclosedWords(t, all),
	}
	if !t.DoneAt.IsZero() {
		at := t.DoneAt
		v.DoneAt = &at
	}
	if w := t.Thread; w != nil {
		tv := &EmberTaskThreadView{ID: w.ID, Name: w.Name, State: ember.ThreadState(w), Archived: w.Archived, Removed: w.Removed}
		if w.Report.Status.String() != "none" {
			at := w.Report.At
			tv.ReportStatus, tv.ReportSummary, tv.ReportAt = w.Report.Status.String(), w.Report.Summary, &at
		}
		if !w.LastActivityAt.IsZero() {
			tv.AgeSeconds = int64(now.Sub(w.LastActivityAt) / time.Second)
		}
		v.Thread = tv
	}
	return v
}

// emberTaskLine is one task in a sentence: "t-… [doing] Title · unclosed: … · worker … ·
// branch … — outcome".
func emberTaskLine(t ember.Task, all []ember.Task, now time.Time) string {
	line := fmt.Sprintf("%s [%s] %s", t.ID, t.State, t.Title)
	if w := ember.UnclosedWords(t, all); w != "" {
		line += " · " + w
	}
	if t.Thread != nil {
		line += " · " + ember.ThreadProgress(t.Thread, now)
	}
	if t.Branch != "" {
		line += " · branch " + t.Branch
	}
	if t.Outcome != "" {
		line += " — " + t.Outcome
	}
	return line
}

// formatEmberTasks is one line per task: id, state, title (a subtask indented), whether
// it waits on Ember alone, and its worker's progress and branch; all is the whole board.
func formatEmberTasks(ts, all []ember.Task, now time.Time) string {
	var b strings.Builder
	w := tabwriter.NewWriter(&b, 0, 4, 2, ' ', 0)
	for _, t := range ts {
		title := t.Title
		if t.ParentID != "" {
			title = "  ↳ " + title
		}
		worker := "-"
		if t.Thread != nil {
			worker = ember.ThreadProgress(t.Thread, now)
		}
		if w := ember.UnclosedWords(t, all); w != "" {
			worker = w + " · " + worker
		}
		if t.Branch != "" {
			worker += " · branch " + t.Branch
		}
		fmt.Fprintf(w, "%s\t%s\t%s\t%s\n", t.ID, t.State, title, worker)
	}
	_ = w.Flush()
	return strings.TrimRight(b.String(), "\n")
}

// formatEmberTask is ember.task.show's text.
func formatEmberTask(t ember.Task, all []ember.Task, now time.Time) string {
	var b strings.Builder
	fmt.Fprintf(&b, "%s [%s] %s\n", t.ID, t.State, t.Title)
	if t.ParentID != "" {
		parent := t.ParentID
		for _, p := range all {
			if p.ID == t.ParentID {
				parent += " " + p.Title
			}
		}
		fmt.Fprintf(&b, "part of: %s\n", parent)
	}
	for _, c := range all {
		if c.ParentID == t.ID {
			fmt.Fprintf(&b, "subtask: %s [%s] %s\n", c.ID, c.State, c.Title)
		}
	}
	fmt.Fprintf(&b, "created %s, updated %s", t.CreatedAt.Local().Format("Jan 2 15:04"), t.UpdatedAt.Local().Format("Jan 2 15:04"))
	if !t.DoneAt.IsZero() {
		fmt.Fprintf(&b, ", done %s", t.DoneAt.Local().Format("Jan 2 15:04"))
	}
	b.WriteString("\n")
	if w := ember.UnclosedWords(t, all); w != "" {
		fmt.Fprintf(&b, "%s\n", w)
	}
	if t.Thread != nil {
		fmt.Fprintf(&b, "worker: %s\n", ember.ThreadProgress(t.Thread, now))
		if t.Thread.Name != "" {
			fmt.Fprintf(&b, "worker name: %s\n", t.Thread.Name)
		}
	}
	if t.Outcome != "" {
		fmt.Fprintf(&b, "outcome: %s\n", t.Outcome)
	}
	if t.Branch != "" {
		fmt.Fprintf(&b, "branch: %s\n", t.Branch)
	}
	if t.Detail != "" {
		fmt.Fprintf(&b, "\n%s\n", t.Detail)
	}
	return strings.TrimRight(b.String(), "\n")
}

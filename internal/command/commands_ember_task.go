package command

import (
	"context"
	"fmt"
	"reflect"
	"strconv"
	"strings"
	"text/tabwriter"
	"time"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ember.task.*: Ember's task board. A task is a unit of work, optionally owned by a
// worker thread whose progress (status, report, age) is derived when it is read. Everybody
// reads the board (ember.task.list); how it changes is Ember's own (ForEmber).

// registerEmberTasks registers ember.task.add, ember.task.edit, ember.task.done,
// ember.task.start, ember.task.list and ember.task.versions.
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
		return Result{Message: msg, JSON: publicrecord.EmberTask(t, snap.Tasks)}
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
			JSON:      emberTaskJSON,
			NoPalette: true,
			Internal:  ForEmber,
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
			Name:      "ember.task.edit",
			JSON:      emberTaskJSON,
			NoPalette: true,
			Internal:  ForEmber,
			Title:     "Ember: Edit Task",
			Description: "Change a task: its title, detail, state, worker thread or outcome. Done stamps its done time; leaving done " +
				"clears it. Cancel one with --state cancelled and why as --outcome; its worker thread, if any, is left as it is. " +
				"--receipt reopens a reviewed done result with its worker: the task is doing again and its outcome cleared, and an " +
				"outdated receipt is refused. Send the worker the requested changes, then use ember task done again.",
			Category:     emberCategory,
			NoKeybinding: true,
			Args: []ArgSpec{
				{Name: "id", Type: String, Positional: true, ID: EmberTaskID, Description: "Task id (t-…; a unique suffix of 4+ characters); with --receipt, the receipt's"},
				{Name: "title", Type: String, Description: "New title"},
				{Name: "detail", Type: String, FileOrStdin: true, Description: "New detail" + FileInput},
				stateArg, threadArg,
				{Name: "outcome", Type: String, Description: "What came of it, or why it stopped (at most 2000 characters)"},
				{Name: "receipt", Type: String, Description: "Exact taskId@updatedAtMs from a review: reopen that done result"},
			},
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				if receipt := a.String("receipt"); a.Has("receipt") {
					id, stamp, ok := strings.Cut(receipt, "@")
					if _, err := strconv.ParseInt(stamp, 10, 64); !ok || id == "" || err != nil {
						return Result{}, InvalidArg("receipt", "use taskId@updatedAtMs from the review")
					}
					for _, other := range []string{"title", "detail", "state", "thread", "outcome"} {
						if a.Has(other) {
							return Result{}, InvalidArg(other, "--receipt reopens the result as it is: change the task after")
						}
					}
					if given := a.String("id"); given != "" && given != id {
						return Result{}, InvalidArg("id", "the receipt is of task %s", id)
					}
					doing, empty := ember.StateDoing, ""
					return update(ctx, id, "reopened", ember.TaskUpdate{State: &doing, Outcome: &empty, Receipt: receipt})
				}
				if a.String("id") == "" {
					return Result{}, InvalidArg("id", "name the task, or give --receipt")
				}
				u := ember.TaskUpdate{Title: ptr(a, "title"), Detail: ptr(a, "detail"), ThreadID: ptr(a, "thread"), Outcome: ptr(a, "outcome")}
				verb := "updated"
				if a.Has("state") {
					s, err := ember.ParseState(a.String("state"))
					if err != nil {
						return Result{}, InvalidArg("state", "%s", err)
					}
					u.State = &s
					if s == ember.StateCancelled {
						verb = "canceled:"
					}
				}
				if u == (ember.TaskUpdate{}) {
					return Result{}, InvalidArg("id", "nothing to change: give title, detail, state, thread, outcome or receipt")
				}
				return update(ctx, a.String("id"), verb, u)
			},
		},
		Command{
			Name:      "ember.task.done",
			JSON:      emberTaskJSON,
			NoPalette: true,
			Internal:  ForEmber,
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
			Name: "ember.task.versions", Title: "Ember: List Task Versions", Category: emberCategory, JSON: reflect.TypeFor[pageapi.EmberVersionListResult](),
			Description: "List saved results and review receipts for a task, newest first.",
			NoPalette:   true, NoIndex: true, NoKeybinding: true, ReadOnly: true, Internal: ForEmber,
			Args: []ArgSpec{idArg},
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				// One read, which the text shows and --json is.
				list, err := readOnce[pageapi.EmberVersionListResult](ctx, r, c, "ember.task.versions", a, nil)
				if err != nil {
					return Result{}, err
				}
				var lines []string
				for _, v := range list.Items {
					line := fmt.Sprintf("v%d %s@%d %s", v.Version, v.TaskID, v.UpdatedAt.UnixMilli(), v.Title)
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
				return Result{Message: strings.Join(lines, "\n"), JSON: list}, nil
			},
		},
		emberTaskStart(r, d),
		emberTaskList(r, d),
	)
}

// emberTaskList is ember.task.list: the board as markdown, or the tasks asked for in full.
func emberTaskList(r *Registry, d EmberDeps) Command {
	tasks := ArgSpec{Name: "task", Type: String, Positional: true, Repeatable: true, IDList: true, ID: EmberTaskID,
		Description: "These tasks alone, in full: their detail, parent, pieces and worker (t-…; a unique suffix of 4+ characters)"}
	return Command{
		Name:      "ember.task.list",
		JSON:      reflect.TypeFor[pageapi.EmberTaskListResult](),
		NoPalette: true,
		ReadOnly:  true,
		Title:     "Ember: List Tasks",
		Description: "Ember's tasks and who works on them: its board as markdown, in progress, up next, blocked and done today (or " +
			"on the days of --from and --to, or every day with --all), with ids and each worker's progress. With tasks, those in " +
			"full: detail, outcome, parent and pieces, and the worker thread's status and report.",
		Category:     emberCategory,
		NoKeybinding: true,
		Args: []ArgSpec{
			tasks,
			{Name: "state", Type: Enum, Enum: ember.StateNames, Description: "Only the tasks in this state"},
			{Name: "all", Type: Bool, Description: "Those closed on any day, not only today's"},
			{Name: "from", Type: String, Description: "The first day of the closed tasks, as a local date (YYYY-MM-DD); today without --to"},
			{Name: "to", Type: String, Description: "The last day, in the same way"},
			afterArg("its next (the --json has it)"),
			{Name: "limit", Type: Int, Default: "50", Description: "At most this many closed tasks, those closed last, up to 200"},
		},
		Run: func(ctx context.Context, c Context, a Args) (Result, error) {
			ids := splitList(a.String("task"))
			for _, id := range ids {
				if _, ok := d.Ember.Snapshot().Task(id); !ok {
					return Result{}, noEmberTask(id)
				}
			}
			// One read, which the text shows and --json is.
			list, err := readOnce[pageapi.EmberTaskListResult](ctx, r, c, "ember.task.list", a, nil)
			if err != nil {
				return Result{}, err
			}
			snap, now := d.Ember.Snapshot(), d.Now().In(time.Local)
			var shown []ember.Task
			for _, item := range list.Items {
				if t, ok := snap.Task(item.ID); ok {
					shown = append(shown, t)
				}
			}
			switch {
			case len(ids) > 0:
				parts := make([]string, len(shown))
				for i, t := range shown {
					parts[i] = formatEmberTask(t, snap.Tasks, now)
				}
				return Result{Message: strings.Join(parts, "\n\n"), JSON: list}, nil
			case a.Has("state"):
				if len(shown) == 0 {
					return Result{Message: "no " + a.String("state") + " tasks", JSON: list}, nil
				}
				return Result{Message: formatEmberTasks(shown, snap.Tasks, now), JSON: list}, nil
			}
			// The board's sections need what the store knows of each closed task: the same query of the
			// same tasks.
			board := ember.SelectTasks(snap.Tasks, ember.TaskQuery{All: a.Bool("all"), From: a.String("from"), To: a.String("to"), After: a.String("after"), Limit: a.Int("limit")}, now)
			return Result{Message: strings.TrimRight(board.Text(snap.Timers, now, time.Local), "\n"), JSON: list}, nil
		},
	}
}

// emberTaskJSON is the JSON of a command that prints one task: the task as ember.task.list gives it.
var emberTaskJSON = reflect.TypeFor[pageapi.EmberTaskSummary]()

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

// formatEmberTask is one task in full, as ember.task.list prints those asked for.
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

// noEmberTask refuses a task id that Ember does not have, in the words of ember.task.list's read.
func noEmberTask(id string) error {
	return connect.NewError(connect.CodeNotFound, pageapi.Errorf(pageapi.NotFound, "Ember has no task with the id %q", id))
}

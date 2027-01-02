package command

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"text/tabwriter"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/detached"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// CreateActionParams is what Action.Create takes.
type CreateActionParams struct {
	ProjectID string
	Name      string
	Command   string
	// UNSPECIFIED: PLAY.
	Icon             v1.ActionIcon
	InTerminal       bool
	OnWorktreeCreate bool
}

// RunActionParams is what Action.Run takes.
type RunActionParams struct {
	// Action id, or its name (ignoring case) within the owner's project or ProjectID. With
	// a thread: an action of any project of its set; a name is looked up in the cwd's
	// project first, then in the other members (one action, else INVALID_ARGUMENT).
	Action string
	// The owning thread: the run goes to the thread's checkout of the action's project
	// (its terminal tabs, its run records). Wins over WorktreePath.
	ThreadID string
	// The owning worktree when there is no thread: a registered worktree of the action's
	// project.
	WorktreePath string
	// The project to find the action's name in; default: the owner's (with a thread, one of
	// its projects).
	ProjectID string
	// UNSPECIFIED: the action's InTerminal.
	Mode v1.ActionRunMode
}

// ListActionsResult is what Action.List gives.
type ListActionsResult struct {
	Actions []*v1.Action
	// Newest first.
	Runs []*v1.ActionRun
	// Each listed action's newest run record (any trigger), newest first; actions that
	// never ran have none. Unlike runs, these outlive a daemon restart.
	LastRuns []*v1.ActionRunRecord
}

// UpdateActionParams is what Action.Update takes.
type UpdateActionParams struct {
	// Action id.
	ID               string
	Name             *string
	Command          *string
	Icon             *v1.ActionIcon
	InTerminal       *bool
	OnWorktreeCreate *bool
	// Move to this 0-based index within the project (clamped).
	Position *int
}

// ActionBackend is what the action.* commands need of internal/api's Action.
type ActionBackend interface {
	List(ctx context.Context, projectID string) (*ListActionsResult, error)
	Create(context.Context, CreateActionParams) (*v1.Action, error)
	Update(context.Context, UpdateActionParams) (*v1.Action, error)
	Delete(ctx context.Context, id string) error
	Run(context.Context, RunActionParams) (*v1.ActionRun, error)
	WaitRun(ctx context.Context, runID string) (*v1.ActionRun, error)
	StopRun(ctx context.Context, runID string) (*v1.ActionRun, error)
}

// ActionDeps are the action.* commands' dependencies. Project and Thread find the
// project and the owner of a run the way terminal.new finds a shell's.
type ActionDeps struct {
	Action  ActionBackend
	Project ProjectLister
	Thread  ThreadBackend
	// Layout is the window shell's layout: a terminal run gets a tab in it (openTerminalTab).
	// Nil: no tab.
	Layout layoutstore.Store
}

// actionIcons maps the icon names the commands take to the proto enum; the first is
// the default.
var actionIcons = []struct {
	name string
	icon v1.ActionIcon
}{
	{"play", v1.ActionIcon_ACTION_ICON_PLAY},
	{"test", v1.ActionIcon_ACTION_ICON_TEST},
	{"lint", v1.ActionIcon_ACTION_ICON_LINT},
	{"configure", v1.ActionIcon_ACTION_ICON_CONFIGURE},
	{"build", v1.ActionIcon_ACTION_ICON_BUILD},
	{"debug", v1.ActionIcon_ACTION_ICON_DEBUG},
}

func actionIconNames() []string {
	out := make([]string, len(actionIcons))
	for i, x := range actionIcons {
		out[i] = x.name
	}
	return out
}

func actionIcon(name string) v1.ActionIcon {
	for _, x := range actionIcons {
		if x.name == name {
			return x.icon
		}
	}
	return v1.ActionIcon_ACTION_ICON_UNSPECIFIED
}

// canUseActions: a thread, a project or worktree in context, or the CLI (which finds
// the project from its working directory).
func canUseActions(c Context) bool {
	return hasThread(c) || hasProjectOrWorktree(c) || c.ActiveView == ""
}

// actionModes are where an action runs: --mode of action.add, action.edit and action.run.
var actionModes = pageapi.ActionRunMode("").Values()

// noProject is how the action commands refuse a context without a project.
const noProject = "actions belong to a project: pass --project, select a thread or a worktree, or run inside a registered project"

// actionCommandLines is what action.run's question adds: the command line of every action
// the name or id can mean (a name is unique only within a project, and the store picks
// among the thread's). Each is quoted, as the call is.
func actionCommandLines(ctx context.Context, b ActionBackend, ref string) (string, error) {
	res, err := b.List(ctx, "")
	if err != nil {
		return "", err
	}
	var lines []string
	for _, x := range res.Actions {
		if x.GetId() != ref && !strings.EqualFold(x.GetName(), ref) {
			continue
		}
		if line := "Its command line: " + strconv.Quote(x.GetCommand()); !slices.Contains(lines, line) {
			lines = append(lines, line)
		}
	}
	if len(lines) == 0 {
		return "", Failed(fmt.Errorf("no action %q", ref))
	}
	return strings.Join(lines, "\n"), nil
}

// RegisterAction registers action.list, action.add, action.edit, action.remove,
// action.run, action.output, action.runs and action.stop.
func RegisterAction(r *Registry, d ActionDeps) error {
	r.SetIDLister(RunID, runIDs(d.Action))
	projectArg := ArgSpec{Name: "project", Type: String, Context: ContextProject,
		Description: "Project: id, name, or a path inside it (default: the thread's, the worktree's, or the working directory's)"}
	hereArg := ArgSpec{Name: "here", Type: Path, DefaultToCwd: true, CLIOnly: true,
		Description: "Where the CLI runs: without a thread, worktree or --project, its project is used (CLI default: the working directory)"}
	refArg := ArgSpec{Name: "action", Type: String, Required: true, Positional: true, Description: "Action name (ignoring case) or id"}
	// action.list and action.runs list every project's unless one is named, as their reads do: a
	// default from where the caller is could not be the same for a page, and one in a thread's tab
	// could not ask for every project then.
	listProjectArg := ArgSpec{Name: "project", Type: String, Description: "Only this project's: its id, name, or a path inside it (default: every project's)"}
	iconArg := ArgSpec{Name: "icon", Type: Enum, Enum: actionIconNames(), Description: "Icon"}
	modeArg := ArgSpec{Name: "mode", Type: Enum, Enum: actionModes, Description: "Where it runs: terminal (a tab in the window) or background (its output captured)"}
	whyNoProject := func(Context) string { return noProject }
	return r.RegisterAll(needs(d.Action,
		Command{
			Name:      "action.list",
			JSON:      reflect.TypeFor[pageapi.ActionListResult](),
			NoPalette: true,
			ReadOnly:  true,
			Title:     "List Actions",
			Description: "List the actions of a project, or of every project: the commands `action run` starts, in order, with their ids. " +
				"Every project's unless --project names one, as the read action.list.",
			Category:     "Action",
			NoKeybinding: true,
			Args: []ArgSpec{listProjectArg,
				{Name: "action", Type: String, Description: "Only this action, by its id; one that is not there is an error"},
				{Name: "thread", Type: String, ID: ThreadID, Description: "Each last run is then the last start in this thread"},
				{Name: "trigger", Type: Enum, Enum: pageapi.ActionRunTrigger("").Values(),
					Description: "Each last run is then the last start of this kind: user for one that somebody started"}},
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				projectID, names, err := actionListProject(ctx, d, a)
				if err != nil {
					return Result{}, err
				}
				// One read, which the text shows and --json is. The action a thread's card offers is
				// what the window offers to run again.
				list, err := readOnce[pageapi.ActionListResult](ctx, r, c, "action.list", a, map[string]any{"project": nilIfEmpty(projectID)})
				if err != nil {
					return Result{}, err
				}
				return Result{Message: formatActions(list.Items, c.ActiveThreadID, names, time.Now()), JSON: list}, nil
			},
		},
		Command{
			Name:  "action.add",
			Page:  &PageAction{Changes: []string{"action.list"}},
			JSON:  actionJSON,
			Title: "Add Action",
			Description: "Add an action to a project: a command line run as `$SHELL -lc <command>` in a worktree, with " +
				"CODE_FOUNDRY_PROJECT_ROOT and CODE_FOUNDRY_WORKTREE set. It opens as a terminal tab, " +
				"or with --mode background runs in the background with its output captured. With --ask the app's action editor " +
				"asks the user, with what the call gives filled in, and the call answers with the action once it is saved.",
			Dialog: &AppDialog{View: ViewActionAdd, Name: "the action editor", Shows: "action.list",
				Params: func(ctx context.Context, c Context, a Args) (map[string]string, error) {
					projectID, err := actionProject(ctx, d, c, a)
					if err != nil {
						return nil, err
					}
					return givenParams(a, map[string]string{"project": projectID}, "name", "command", "icon", "mode", "on-worktree-create"), nil
				}},
			Category: "Action",
			Args: []ArgSpec{
				// Both are needed, as missingAction says, but for a call with ask, whose editor asks for
				// them: a page's arguments are checked as declared before ask is seen.
				{Name: "name", Type: String, Positional: true, Description: "Name, unique in the project (ignoring case)"},
				{Name: "command", Type: String, Description: "Command line (may span lines)"},
				withDefault(iconArg, "play"),
				withDefault(modeArg, "terminal"),
				{Name: "on-worktree-create", Type: Bool, Default: "false", Description: "Also run (in the background) when a new thread creates its worktree"},
				picked(projectArg, PickProject), hereArg,
			},
			When:           canUseActions,
			WhyUnavailable: whyNoProject,
			Asks:           addActionAsk(d),
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				if err := missingAction(a); err != nil {
					return Result{}, err
				}
				projectID, err := actionProject(ctx, d, c, a)
				if err != nil {
					return Result{}, err
				}
				act, err := d.Action.Create(ctx, CreateActionParams{
					ProjectID: projectID, Name: a.String("name"), Command: a.String("command"), Icon: actionIcon(a.String("icon")),
					InTerminal: a.String("mode") != "background", OnWorktreeCreate: a.Bool("on-worktree-create"),
				})
				if err != nil {
					return Result{}, err
				}
				return actionResult(ctx, r, fmt.Sprintf("added action %s (%s)", act.GetName(), act.GetId()), act.GetId())
			},
		},
		Command{
			Name:      "action.edit",
			Page:      &PageAction{Changes: []string{"action.list"}},
			JSON:      actionJSON,
			NoPalette: true,
			Title:     "Edit Action",
			Description: "Change an action's name, command, icon, where it runs, whether it runs for new worktrees, or its position. " +
				"With --ask the app's action editor asks the user, with what the call gives filled in, and the call answers with " +
				"the action once it is saved.",
			Dialog: &AppDialog{View: ViewActionEdit, Name: "the action editor", Shows: "action.list",
				Params: func(ctx context.Context, c Context, a Args) (map[string]string, error) {
					if a.Given("position") {
						return nil, InvalidArg("position", "the action editor does not ask for position: give it without ask")
					}
					act, err := findAction(ctx, d, c, a)
					if err != nil {
						return nil, err
					}
					return givenParams(a, map[string]string{"action": act.GetId(), "project": act.GetProjectId()},
						"name", "command", "icon", "mode", "on-worktree-create"), nil
				}},
			Category: "Action",
			Args: []ArgSpec{
				refArg,
				{Name: "name", Type: String, Description: "New name"},
				{Name: "command", Type: String, Description: "New command line"},
				iconArg,
				modeArg,
				{Name: "on-worktree-create", Type: Bool, Description: "Run when a new thread creates its worktree"},
				{Name: "position", Type: Int, Description: "Move to this 0-based place in the project's list"},
				projectArg, hereArg,
			},
			When:           canUseActions,
			WhyUnavailable: whyNoProject,
			Asks:           editActionAsk(d),
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				act, err := findAction(ctx, d, c, a)
				if err != nil {
					return Result{}, err
				}
				req := UpdateActionParams{ID: act.GetId()}
				str := func(name string) *string {
					if !a.Has(name) {
						return nil
					}
					v := a.String(name)
					return &v
				}
				boolean := func(name string) *bool {
					if !a.Has(name) {
						return nil
					}
					v := a.Bool(name)
					return &v
				}
				req.Name, req.Command = str("name"), str("command")
				req.OnWorktreeCreate = boolean("on-worktree-create")
				if a.Has("mode") {
					inTerminal := a.String("mode") != "background"
					req.InTerminal = &inTerminal
				}
				if a.Has("icon") {
					icon := actionIcon(a.String("icon"))
					req.Icon = &icon
				}
				if a.Has("position") {
					p := a.Int("position")
					req.Position = &p
				}
				if req.Name == nil && req.Command == nil && req.Icon == nil && req.InTerminal == nil && req.OnWorktreeCreate == nil && req.Position == nil {
					return Result{}, InvalidArg("action", "nothing to change: pass --name, --command, --icon, --mode, --on-worktree-create or --position, or ask for the action editor")
				}
				out, err := d.Action.Update(ctx, req)
				if err != nil {
					return Result{}, err
				}
				return actionResult(ctx, r, "updated action "+out.GetName(), out.GetId())
			},
		},
		Command{
			Name:           "action.remove",
			Page:           &PageAction{Changes: []string{"action.list"}},
			JSON:           NoJSON,
			NoPalette:      true,
			Title:          "Remove Action",
			Description:    "Remove an action from its project. Runs in progress keep going.",
			Category:       "Action",
			Args:           []ArgSpec{refArg, projectArg, hereArg},
			When:           canUseActions,
			WhyUnavailable: whyNoProject,
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				act, err := findAction(ctx, d, c, a)
				if err != nil {
					return Result{}, err
				}
				if err := d.Action.Delete(ctx, act.GetId()); err != nil {
					return Result{}, err
				}
				return Result{Message: "removed action " + act.GetName()}, nil
			},
		},
		Command{
			Name: "action.run",
			Page: &PageAction{
				Changes: []string{"action.list", "action.runs", "terminal.list"}, NewTab: true,
				// With wait, a page waits for the run an hour at most; the run goes on past that.
				Takes: time.Hour,
			},
			JSON:      actionRunJSON,
			NoPalette: true,
			Title:     "Run Action",
			Description: "Run an action for a thread (--thread; default: the active one): an action of any of its projects, in its checkout of that project; " +
				"else for a worktree (--worktree; default: the active one), else the registered worktree containing the working directory. " +
				"It runs where the action says (a terminal, or the background); --mode says where instead. A terminal run gets a tab in the window: " +
				"linked to the thread and placed beside it, or, for a worktree, in the focused pane (--pane: in that pane); it stays after the run ends. " +
				"--wait waits for it to finish, " +
				"prints a background run's output, and exits with the action's exit code, or with 125 when code-foundry itself fails.",
			Category: "Action",
			Args: []ArgSpec{
				refArg,
				{Name: "thread", Type: String, Context: ContextThread, ID: ThreadID, Description: "The thread it runs for (default: the thread this runs in, $CODE_FOUNDRY_THREAD; in the app: the active one)" + IDHelp},
				{Name: "worktree", Type: Path, Context: ContextWorktree, Description: "Without a thread: the registered worktree it runs in"},
				modeArg,
				{Name: "wait", Type: Bool, Description: "Wait for the run to finish; print its output (background) and exit with its code. " +
					"Interrupting the wait stops a background run; one that runs out of time (a page's, after an hour) leaves it going"},
				{Name: "here", Type: Path, DefaultToCwd: true, CLIOnly: true, Description: "Where the CLI runs: without a thread or worktree, " +
					"the registered worktree containing it owns the run (CLI default: the working directory)"},
				notForPages(terminalPaneArg),
				focusArg,
			},
			When: canStartShell,
			WhyUnavailable: func(Context) string {
				return "an action runs for a thread or a worktree: select one, or from the CLI run inside a registered project"
			},
			CallDetail: func(ctx context.Context, _ Context, a Args) (string, error) {
				return actionCommandLines(ctx, d.Action, a.String("action"))
			},
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				mode := v1.ActionRunMode_ACTION_RUN_MODE_UNSPECIFIED
				switch a.String("mode") {
				case "background":
					mode = v1.ActionRunMode_ACTION_RUN_MODE_BACKGROUND
				case "terminal":
					mode = v1.ActionRunMode_ACTION_RUN_MODE_TERMINAL
				}
				o, err := shellOwner(ctx, d.Project, d.Thread, c, "", a.Path("here"),
					"action.run needs a thread, a worktree, or to run inside a registered project")
				if err != nil {
					return Result{}, err
				}
				req := RunActionParams{Action: a.String("action"), ThreadID: o.thread, WorktreePath: o.worktree, ProjectID: o.project, Mode: mode}
				if o.thread != "" {
					req.ProjectID = "" // any project of the thread's: the daemon finds the action among them
				}
				run, err := d.Action.Run(ctx, req)
				if err != nil {
					return Result{}, err
				}
				var tab string
				if run.GetMode() == v1.ActionRunMode_ACTION_RUN_MODE_TERMINAL && run.GetTerminalId() != "" {
					// The run is seen in its terminal's tab: linked to the run's thread and placed by the rules
					// (a worktree's run: unlinked, in the focused pane). An exited run keeps it, to read its output.
					if tab, err = openTerminalTab(ctx, d.Layout, c, o.thread, run.GetTerminalId(), a.String("pane"), wantsFocus(c, a)); err != nil {
						return Result{}, err
					}
				}
				if a.Bool("wait") {
					out, ended, err := waitRun(ctx, d, run.GetId())
					switch {
					case err == nil || ctx.Err() == nil:
					case errors.Is(ctx.Err(), context.DeadlineExceeded):
						// The caller's wait had a limit (a page's call has Page.Takes): it ends,
						// and the run goes on, which the caller is told.
						return Result{}, detached.Left(ctx, run.GetActionName()+" (run "+run.GetId()+")", "action.runs")
					case run.GetMode() == v1.ActionRunMode_ACTION_RUN_MODE_BACKGROUND:
						// The caller went away (Ctrl-C, a closed page): the background run it
						// started for itself would go on unseen, so it stops too. A terminal run
						// stays: it is on screen and closes with its tab.
						stopAbandoned(ctx, d, run.GetId())
					}
					if err != nil {
						return out, err
					}
					// action.run's --json is the run, as without --wait.
					res, rerr := actionRunResult(ctx, r, out.Message, run.GetId())
					if rerr != nil {
						return Result{}, rerr
					}
					if rec, ok := res.JSON.(pageapi.ActionRunOutcome); ok && run.GetMode() == v1.ActionRunMode_ACTION_RUN_MODE_BACKGROUND {
						rec.Output, rec.Truncated = ended.GetOutput(), ended.GetOutputTruncated()
						res.JSON = rec
					}
					res.ExitCode = out.ExitCode
					return res, nil
				}
				if run.GetMode() == v1.ActionRunMode_ACTION_RUN_MODE_TERMINAL {
					return actionRunResult(ctx, r, fmt.Sprintf("started %s in terminal %s (run %s)%s", run.GetActionName(), run.GetTerminalId(), run.GetId(), tab), run.GetId())
				}
				return actionRunResult(ctx, r, fmt.Sprintf("started %s in the background (run %s); `code-foundry action output %s --watch` prints its output as it runs and waits for its end",
					run.GetActionName(), run.GetId(), run.GetId()), run.GetId())
			},
		},
		Command{
			Name:      "action.output",
			JSON:      reflect.TypeFor[pageapi.ActionRunText](),
			NoPalette: true,
			ReadOnly:  true,
			Title:     "Action Run Output",
			Description: "Print what a run in the background printed: its newest lines, or further back with --before. " +
				"With --watch, wait for the run to finish, print its output (a background run's last 64 KiB), and exit with its exit code, " +
				"or with 125 when code-foundry itself fails; interrupting the wait leaves the run going (action stop ends it). " +
				"A run in a terminal has its output there (terminal.text), and --watch only waits for it.",
			Category:     "Action",
			NoKeybinding: true,
			Args: []ArgSpec{
				{Name: "run", Type: String, Required: true, Positional: true, ID: RunID, Description: "Run id (r-...)" + IDHelp},
				{Name: "before", Type: Int, Description: "The before of a part: what was printed before it (default: the newest)"},
				{Name: "limit", Type: Int, Default: "16384", Description: "At most this many bytes, up to 65536"},
				{Name: "watch", Type: Bool, CLIOnly: true, Description: "Follow the run: wait for its end, print its output, and exit with its exit code"},
			},
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				if a.Bool("watch") {
					out, _, err := waitRun(ctx, d, a.String("run"))
					return out, err
				}
				text, err := readOnce[pageapi.ActionRunText](ctx, r, c, "action.output", a, nil)
				if err != nil {
					return Result{}, err
				}
				return Result{Message: strings.TrimRight(text.Text, "\n"), JSON: text}, nil
			},
		},
		Command{
			Name:      "action.stop",
			Page:      &PageAction{Changes: []string{"action.list", "action.output", "action.runs"}},
			JSON:      actionRunJSON,
			NoPalette: true,
			Title:     "Stop Action Run",
			Description: "Stop a running action run: a background run gets SIGTERM, then SIGKILL after a few seconds; a terminal run's " +
				"terminal is killed. A finished run is left as it is. `code-foundry action output <run> --watch` waits for the end.",
			Category:     "Action",
			NoKeybinding: true,
			Args:         []ArgSpec{{Name: "run", Type: String, Required: true, Positional: true, ID: RunID, Description: "Run id (r-...)" + IDHelp}},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				run, err := d.Action.StopRun(ctx, a.String("run"))
				if err != nil {
					return Result{}, err
				}
				if run.GetState() == v1.ActionRunState_ACTION_RUN_STATE_EXITED {
					return actionRunResult(ctx, r, fmt.Sprintf("%s had finished already, with code %d (run %s)", run.GetActionName(), run.GetExitCode(), run.GetId()), run.GetId())
				}
				return actionRunResult(ctx, r, fmt.Sprintf("stopping %s (run %s)", run.GetActionName(), run.GetId()), run.GetId())
			},
		},
		Command{
			Name:      "action.runs",
			JSON:      reflect.TypeFor[pageapi.ActionRunsResult](),
			NoPalette: true,
			ReadOnly:  true,
			Title:     "List Action Runs",
			Description: "List the recent runs of a project's actions, or of every project's (the daemon remembers the last 50 per project " +
				"until it restarts), newest first. Every project's unless --project names one, as the read action.runs. A run matches all that is given.",
			Category:     "Action",
			NoKeybinding: true,
			Args: []ArgSpec{listProjectArg,
				{Name: "thread", Type: String, ID: ThreadID, Description: "Only the runs of this thread" + IDHelp},
				{Name: "worktree", Type: Path, Description: "Only the runs in this checkout"},
				{Name: "run", Type: String, ID: RunID, Description: "Only this run; one that is not there is an error" + IDHelp}},
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				projectID, names, err := actionListProject(ctx, d, a)
				if err != nil {
					return Result{}, err
				}
				runs, err := readOnce[pageapi.ActionRunsResult](ctx, r, c, "action.runs", a, map[string]any{"project": nilIfEmpty(projectID)})
				if err != nil {
					return Result{}, err
				}
				return Result{Message: formatRuns(runs.Items, names), JSON: runs}, nil
			},
		},
	)...)
}

func withDefault(a ArgSpec, def string) ArgSpec {
	a.Default = def
	return a
}

// actionProject is the project the action commands work on: --project (id, name, or a path
// inside it; the GUI's active project), else the owner terminal.new would pick (thread,
// worktree, the CLI's working directory).
func actionProject(ctx context.Context, d ActionDeps, c Context, a Args) (string, error) {
	if ref := strings.TrimSpace(a.String("project")); ref != "" {
		return resolveProjectRef(ctx, d.Project, ref)
	}
	o, err := shellOwner(ctx, d.Project, d.Thread, c, "", a.Path("here"), noProject)
	if err != nil {
		return "", err
	}
	if o.project == "" {
		return "", InvalidArg("project", "thread %s has no project; %s", o.thread, noProject)
	}
	return o.project, nil
}

// actionListProject is the project that action.list or action.runs names, "" for every one,
// and the names of the projects by id, for a list of every project's; nil for one project's.
func actionListProject(ctx context.Context, d ActionDeps, a Args) (string, map[string]string, error) {
	if ref := strings.TrimSpace(a.String("project")); ref != "" {
		id, err := resolveProjectRef(ctx, d.Project, ref)
		return id, nil, err
	}
	res, err := d.Project.List(ctx)
	if err != nil {
		return "", nil, err
	}
	names := map[string]string{}
	for _, p := range res {
		names[p.GetId()] = p.GetName()
	}
	return "", names, nil
}

// nilIfEmpty is s, or nil for "": an argument that a read is not given (sameRead).
func nilIfEmpty(s string) any {
	if s == "" {
		return nil
	}
	return s
}

// resolveProjectRef finds a registered project by id, else by name (when unique), else as
// the deepest worktree containing an absolute path.
func resolveProjectRef(ctx context.Context, projects ProjectLister, ref string) (string, error) {
	return projectRef(ctx, projects, ref, true)
}

// projectRef is resolveProjectRef; unless strict, a ref that is neither an id, a name
// nor a path is returned as it is, for the command's backend to report (a ProjectID
// arg's RefResolver).
func projectRef(ctx context.Context, projects ProjectLister, ref string, strict bool) (string, error) {
	res, err := projects.List(ctx)
	if err != nil {
		return "", err
	}
	var byName []string
	for _, r := range res {
		if r.GetId() == ref {
			return ref, nil
		}
		if r.GetName() == ref {
			byName = append(byName, r.GetId())
		}
	}
	switch {
	case len(byName) == 1:
		return byName[0], nil
	case len(byName) > 1:
		return "", InvalidArg("project", "%d projects are named %s; pass an id (code-foundry project list)", len(byName), ref)
	}
	if p, err := ExpandPath(ref); err == nil && filepath.IsAbs(p) {
		if id, _, ok := ownerWorktree(res, "", "", realPath(p)); ok {
			return id, nil
		}
		return "", InvalidArg("project", "%s %s (code-foundry project list)", ref, notInProject)
	}
	if !strict {
		return ref, nil
	}
	return "", InvalidArg("project", "no project %q (code-foundry project list)", ref)
}

// findAction resolves the action argument: an id anywhere, else a name in the project
// actionProject picks.
func findAction(ctx context.Context, d ActionDeps, c Context, a Args) (*v1.Action, error) {
	ref := strings.TrimSpace(a.String("action"))
	all, err := d.Action.List(ctx, "")
	if err != nil {
		return nil, err
	}
	for _, act := range all.Actions {
		if act.GetId() == ref {
			return act, nil
		}
	}
	projectID, err := actionProject(ctx, d, c, a)
	if err != nil {
		return nil, err
	}
	for _, act := range all.Actions {
		if act.GetProjectId() == projectID && strings.EqualFold(act.GetName(), ref) {
			return act, nil
		}
	}
	return nil, connect.NewError(connect.CodeNotFound, fmt.Errorf("no action %q in this project (code-foundry action list)", ref))
}

// stopAbandoned stops run id, which action.run --wait started, after its caller went
// away (ctx ended): the stop itself must not depend on ctx.
func stopAbandoned(ctx context.Context, d ActionDeps, id string) {
	sctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	if _, err := d.Action.StopRun(sctx, id); err != nil {
		slog.Warn("action.run --wait: stop the abandoned run", "run", id, "err", err)
	}
}

// waitRun waits for run id and reports it: a background run's output, then a line with
// the exit code, which is also the result's ExitCode. Its JSON is action.output's.
func waitRun(ctx context.Context, d ActionDeps, id string) (Result, *v1.ActionRun, error) {
	run, err := d.Action.WaitRun(ctx, id)
	if err != nil {
		return Result{}, nil, err
	}
	code := int(run.GetExitCode())
	var sb strings.Builder
	if run.GetMode() == v1.ActionRunMode_ACTION_RUN_MODE_BACKGROUND {
		if run.GetOutputTruncated() {
			sb.WriteString("[earlier output dropped; the last 64 KiB follow]\n")
		}
		if out := strings.TrimRight(run.GetOutput(), "\n"); out != "" {
			sb.WriteString(out + "\n")
		}
	}
	switch {
	case run.GetMode() == v1.ActionRunMode_ACTION_RUN_MODE_TERMINAL && code == -1:
		fmt.Fprintf(&sb, "terminal %s was closed before %s finished (run %s)", run.GetTerminalId(), run.GetActionName(), run.GetId())
	case run.GetMode() == v1.ActionRunMode_ACTION_RUN_MODE_TERMINAL:
		fmt.Fprintf(&sb, "%s exited with code %d in terminal %s (run %s)", run.GetActionName(), code, run.GetTerminalId(), run.GetId())
	default:
		fmt.Fprintf(&sb, "%s exited with code %d (run %s)", run.GetActionName(), code, run.GetId())
	}
	exit := code // as the run has it; the CLI's own exit code is cut to 0-255 below
	text := pageapi.ActionRunText{End: len(run.GetOutput()), ExitCode: &exit}
	if run.GetMode() == v1.ActionRunMode_ACTION_RUN_MODE_BACKGROUND {
		text.Text = run.GetOutput()
	}
	if code < 0 || code > 255 {
		code = 125 // no exit code to pass on (its terminal was closed): as a failure of the CLI itself
	}
	return Result{Message: sb.String(), JSON: text, ExitCode: code}, run, nil
}

// formatActions is action.list's table: each action and when it last ran (its newest
// run record), relative to now; "here" is a run in thread.
func formatActions(acts []pageapi.ProjectAction, thread string, projects map[string]string, now time.Time) string {
	if len(acts) == 0 {
		where := "in this project"
		if projects != nil {
			where = "in any project"
		}
		return "no actions " + where + " (add one: code-foundry action add <name> --command '<command line>')"
	}
	var sb strings.Builder
	tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
	_, _ = fmt.Fprintln(tw, projectColumn(projects, "PROJECT\t")+"NAME\tID\tICON\tRUNS IN\tON NEW WORKTREE\tLAST RUN\tCOMMAND")
	for _, a := range acts {
		where, onCreate := string(a.Mode), "no"
		if a.OnWorktreeCreate {
			onCreate = "yes"
		}
		_, _ = fmt.Fprintf(tw, "%s%s\t%s\t%s\t%s\t%s\t%s\t%s\n", projectCell(projects, a.ProjectID), a.Name, a.ID,
			a.Icon, where, onCreate, lastRunCell(a.LastRun, thread, now), oneLine(a.Command))
	}
	_ = tw.Flush()
	return strings.TrimRight(sb.String(), "\n")
}

// projectColumn is head when a list has every project's (projects is their names), else "".
func projectColumn(projects map[string]string, head string) string {
	if projects == nil {
		return ""
	}
	return head
}

// projectCell is a row's project and a tab, for a list of every project's; its id if it has no name.
func projectCell(projects map[string]string, id string) string {
	if projects == nil {
		return ""
	}
	return cmp.Or(projects[id], id) + "\t"
}

// lastRunCell is "never", else when and where: "3 min ago, here", "2 h ago, thread s-1",
// "just now, worktree".
func lastRunCell(r *pageapi.ActionRunRecord, thread string, now time.Time) string {
	if r == nil || r.StartedAt.IsZero() {
		return "never"
	}
	where := "worktree"
	switch {
	case thread != "" && r.ThreadID == thread:
		where = "here"
	case r.ThreadID != "":
		where = "thread " + r.ThreadID
	}
	return mcpAgo(now.Sub(r.StartedAt)) + ", " + where
}

// formatRuns is action.runs' table.
func formatRuns(runs []pageapi.ActionRun, projects map[string]string) string {
	if len(runs) == 0 {
		if projects != nil {
			return "no action runs since the daemon started"
		}
		return "no action runs in this project since the daemon started"
	}
	var sb strings.Builder
	tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
	_, _ = fmt.Fprintln(tw, projectColumn(projects, "PROJECT\t")+"RUN\tACTION\tSTATE\tWHERE\tOWNER\tSTARTED\tPORTS")
	for _, r := range runs {
		state := "running"
		if r.ExitCode != nil {
			state = "exited " + strconv.Itoa(*r.ExitCode)
		}
		where := "background"
		if r.Mode == "terminal" {
			where = "terminal " + r.TerminalID
		}
		owner := r.WorktreePath
		if r.ThreadID != "" {
			owner = "thread " + r.ThreadID
		}
		started := ""
		if !r.StartedAt.IsZero() {
			started = r.StartedAt.Local().Format("15:04:05")
		}
		ports := make([]string, len(r.Ports))
		for i, p := range r.Ports {
			ports[i] = "localhost:" + strconv.Itoa(p)
		}
		_, _ = fmt.Fprintf(tw, "%s%s\t%s\t%s\t%s\t%s\t%s\t%s\n", projectCell(projects, r.ProjectID), r.ID, r.ActionName, state, where, owner, started, strings.Join(ports, ", "))
	}
	_ = tw.Flush()
	return strings.TrimRight(sb.String(), "\n")
}

// oneLine is a command's first line, with an ellipsis when there are more.
func oneLine(s string) string {
	first, rest, more := strings.Cut(s, "\n")
	if more && strings.TrimSpace(rest) != "" {
		return first + " …"
	}
	return first
}

// missingAction is action.add's error for a name or a command left out, which only its editor
// asks for (ask).
func missingAction(a Args) error {
	for _, name := range []string{"name", "command"} {
		if !a.Has(name) {
			return fmt.Errorf("action.add: %w", &ArgError{Arg: name, Msg: fmt.Sprintf("missing required argument %q: give it, or pass ask for the action editor", name)})
		}
	}
	return nil
}

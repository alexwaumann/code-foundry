package command

import (
	"cmp"
	"context"
	"fmt"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"text/tabwriter"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// thread.list (docs/notes/agents-5-cli.md): the daemon filters, so an agent with hundreds
// of archived threads reads the few it asks for. Its arguments are those of the read
// thread.list, and --json is what that read gives. Text output is one compact line per
// thread, and with --all the removed threads.

// ThreadListStatuses are thread.list's status values (ThreadStatus).
var ThreadListStatuses = []string{"busy", "idle", "attention", "error"}

var threadListStatuses = map[string]v1.ThreadStatus{
	"busy":      v1.ThreadStatus_THREAD_STATUS_BUSY,
	"idle":      v1.ThreadStatus_THREAD_STATUS_IDLE,
	"attention": v1.ThreadStatus_THREAD_STATUS_NEEDS_ATTENTION,
	"error":     v1.ThreadStatus_THREAD_STATUS_ERROR,
}

// ThreadListStates are thread.list's state values (ThreadState).
var ThreadListStates = []string{"starting", "connected", "closing", "disconnected"}

// threadListDefaultLimit is thread.list's limit default.
const threadListDefaultLimit = "50"

// ThreadListDeps are thread.list's dependencies: the threads, and the projects for
// their names and branches.
type ThreadListDeps struct {
	Thread  ThreadBackend
	Project ProjectLister
	// Workspace names the workspace a thread runs in the folder of; nil (or a failing
	// list): the folder's name.
	Workspace WorkspaceBackend
}

// RegisterThreadList registers thread.list.
func RegisterThreadList(r *Registry, d ThreadListDeps) error {
	return r.Register(Command{
		Name:      "thread.list",
		JSON:      reflect.TypeFor[pageapi.ThreadListResult](),
		NoPalette: true,
		ReadOnly:  true,
		Title:     "List Threads",
		Description: "List threads: one line each, " +
			"`<id>  <status>  <name>  <project>@<branch>  <age>` and `↳ <creator>` if a thread created it; " +
			"`(you)` marks your own.",
		Category:     "Thread",
		NoKeybinding: true,
		Args: []ArgSpec{
			{Name: "ids", Type: String, Repeatable: true, IDList: true, ID: ThreadID, Description: "Only these threads, archived or not"},
			{Name: "all", Type: Bool, Description: "Every thread, those left out too (the text: removed ones as well); " +
				"the other filters still apply"},
			inclusionArg("archived", "Archived threads, else left out"),
			{Name: "snoozed", Type: Bool, Description: "true: only snoozed or saved threads; false: the others"},
			{Name: "pinned", Type: Bool, Description: "true: only pinned threads; false: the others"},
			{Name: "status", Type: Enum, Enum: ThreadListStatuses, Description: "Only threads with this status (attention: a prompt, a question or a finished turn)"},
			{Name: "state", Type: Enum, Enum: ThreadListStates, Description: "Only threads whose Claude process is in this state"},
			{Name: "project", Type: String, Description: "Only threads in this project: its id, name, or an absolute path inside it"},
			{Name: "workspace", Type: String, Description: "Only threads of this workspace: its id or name"},
			{Name: "labels", Type: String, Repeatable: true, Description: "Only threads carrying all of these labels"},
			{Name: "sidebar", Type: Bool, Description: "true: only threads the sidebar lists; false: the others"},
			{Name: "created-by", Type: String, Description: "Only threads created by this thread (id or suffix); user: by the user"},
			descendantsArg("only it and the threads below it, as a tree with each one's cost and a total line"),
			{Name: "plugin", Type: String, Description: "Only the threads this plugin owns, or * for every plugin's"},
			inclusionArg("resident", "The app's own agents, else left out"),
			{Name: "limit", Type: Int, Default: threadListDefaultLimit, Description: "At most this many threads, the most recently active"},
		},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			if a.Int("limit") < 1 {
				return Result{}, InvalidArg("limit", "limit must be 1 or more, not %d", a.Int("limit"))
			}
			f := &v1.ThreadFilter{
				All: a.Bool("all"), IncludeArchived: a.String("archived") != "", IncludeRemoved: a.Bool("all"),
				Status: ThreadListStatus(a.String("status")), State: ThreadListState(a.String("state")),
				Project: strings.TrimSpace(a.String("project")), Workspace: strings.TrimSpace(a.String("workspace")),
				Labels: splitList(a.String("labels")), Limit: int32(a.Int("limit")), Owner: PluginOwner(a.String("plugin")),
				DescendantsOf: a.String("descendants-of"), IncludeResident: a.String("resident") != "",
			}
			by, err := resolveCreatedBy(ctx, d.Thread, a.String("created-by"))
			if err != nil {
				return Result{}, err
			}
			f.CreatedBy = by
			more := map[string]any{}
			if by != "" {
				more["createdBy"] = by
			}
			// One read, which the text shows and --json is. The rest is what the text adds: the
			// names of projects, workspaces and creators, and with --all the removed threads.
			list, err := readOnce[pageapi.ThreadListResult](ctx, r, uctx, "thread.list", a, more)
			if err != nil {
				return Result{}, err
			}
			var removed []*v1.RemovedThread
			if f.GetIncludeRemoved() {
				res, err := d.Thread.List(ctx, connect.NewRequest(&v1.ListThreadsRequest{Filter: &v1.ThreadFilter{All: true, IncludeRemoved: true, DescendantsOf: f.GetDescendantsOf()}}))
				if err != nil {
					return Result{}, err
				}
				removed = res.Msg.GetRemoved()
			}
			projects, err := d.Project.List(ctx, connect.NewRequest(&v1.ListProjectsRequest{}))
			if err != nil {
				return Result{}, err
			}
			names, err := rowNames(ctx, d.Thread, list.Items)
			if err != nil {
				return Result{}, err
			}
			rows := threadRows{list: list, caller: uctx.CallerThreadID, projects: projects.Msg.GetProjects(),
				workspaces: rowWorkspaceNames(ctx, d.Workspace, list.Items), names: names}
			return Result{Message: rows.format(removed, f, time.Now()), JSON: list}, nil
		},
	})
}

// inclusionArg is the flag that asks a list for those it leaves out by itself, as a page's
// argument of that name does (pageapi.Inclusion).
func inclusionArg(name, description string) ArgSpec {
	return ArgSpec{Name: name, Type: Enum, Enum: pageapi.Inclusion("").Values(), Description: description}
}

// PluginOwner is ThreadFilter.owner for thread.list's plugin arg: "plugin:<name>",
// "plugin:" for "*" (every plugin's), "" for none.
func PluginOwner(name string) string {
	switch name = strings.TrimSpace(name); name {
	case "":
		return ""
	case "*":
		return "plugin:"
	default:
		return "plugin:" + name
	}
}

// ThreadListStatus is the status that one of ThreadListStatuses names, unspecified for "".
func ThreadListStatus(s string) v1.ThreadStatus { return threadListStatuses[s] }

// ThreadListState is the state that one of ThreadListStates names, unspecified for "".
func ThreadListState(s string) v1.ThreadState {
	if s == "" {
		return v1.ThreadState_THREAD_STATE_UNSPECIFIED
	}
	return v1.ThreadState(v1.ThreadState_value["THREAD_STATE_"+strings.ToUpper(s)])
}

// threadNames maps thread ids to current names for creatorName: those of threads, and,
// when a creator of one of them is not among them (left out by a filter, or removed),
// those of every thread, from one unfiltered list. A removed creator is not in it.
func threadNames(ctx context.Context, b ThreadBackend, threads []*v1.Thread) (map[string]string, error) {
	names := make(map[string]string, len(threads))
	for _, t := range threads {
		names[t.GetId()] = t.GetName()
	}
	for _, t := range threads {
		if by := t.GetCreatedBy(); by != "" {
			if _, ok := names[by]; !ok {
				res, err := b.List(ctx, connect.NewRequest(&v1.ListThreadsRequest{Filter: &v1.ThreadFilter{All: true}}))
				if err != nil {
					return nil, err
				}
				for _, t := range res.Msg.GetThreads() {
					names[t.GetId()] = t.GetName()
				}
				break
			}
		}
	}
	return names, nil
}

// creatorNames is threadNames for one thread: its creator is looked up alone, and one
// that is not found (removed) is left out.
func creatorNames(ctx context.Context, b ThreadBackend, s *v1.Thread) (map[string]string, error) {
	names := map[string]string{s.GetId(): s.GetName()}
	by := s.GetCreatedBy()
	if by == "" || by == s.GetId() {
		return names, nil
	}
	res, err := b.Get(ctx, connect.NewRequest(&v1.GetThreadRequest{Id: by}))
	switch {
	case err == nil:
		names[by] = res.Msg.GetThread().GetName()
	case connect.CodeOf(err) != connect.CodeNotFound:
		return nil, err
	}
	return names, nil
}

// creatorName is the name of the thread that created s, resolved by its id: the
// creator's current name (its id when unnamed), or, when it is not in names (removed),
// the name recorded at creation, and exists false.
func creatorName(s *v1.Thread, names map[string]string) (name string, exists bool) {
	by := s.GetCreatedBy()
	if n, ok := names[by]; ok {
		return cmp.Or(n, by), true
	}
	return cmp.Or(s.GetCreatedByName(), by), false
}

// threadRows are the threads of the read thread.list as its text shows them, with the names
// it adds: of the projects (and their branches), of the workspaces that threads run in the
// folder of (workspaceNames), and of their creators (threadNames).
type threadRows struct {
	list       pageapi.ThreadListResult
	caller     string // the thread the command runs in: "(you)"
	projects   []*v1.Project
	workspaces map[string]string
	names      map[string]string
}

// format is thread.list's text: one aligned line per thread, then one per removed thread
// (removedListLine), then a hint when the limit cut the list, or why it is empty. With
// f.descendants_of the threads are a subtree in tree order: each name indented for its
// depth (subtreeName) instead of the creator after it, its cost after its age, and a total
// line.
func (rows threadRows) format(removed []*v1.RemovedThread, f *v1.ThreadFilter, now time.Time) string {
	threads := rows.list.Items
	if len(threads) == 0 && len(removed) == 0 {
		if f.GetOwner() != "" {
			return "no threads"
		}
		if !f.GetAll() && !f.GetIncludeArchived() {
			return "no threads (archived threads are left out; --archived include adds them)"
		}
		return "no threads"
	}
	tree := f.GetDescendantsOf() != ""
	var cost float64
	var sb strings.Builder
	tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
	for i, s := range threads {
		name := cmp.Or(s.Name, "(unnamed)")
		if s.ID == rows.caller && rows.caller != "" {
			name += " (you)"
		}
		if tree && i < len(rows.list.Depths) {
			name = subtreeName(name, rows.list.Depths[i])
		}
		line := fmt.Sprintf("%s\t%s\t%s\t%s\t%s", s.ID, rowStatusWord(s), name, rows.place(s), age(cmp.Or(s.LastActivityAt, s.CreatedAt), now))
		if tree {
			line += "\t" + formatUSD(s.CostUSD)
			cost += s.CostUSD
		}
		var marks []string
		if s.TranscriptMissing { // it cannot continue (commands_thread_transcript.go)
			marks = append(marks, transcriptMissingMark)
		}
		if !s.ArchivedAt.IsZero() {
			marks = append(marks, "archived")
		}
		if !s.SnoozedUntil.IsZero() {
			marks = append(marks, "snoozed")
		}
		if !s.SavedAt.IsZero() && s.AutoSavedAfter > 0 {
			marks = append(marks, "saved automatically") // auto-tidy (docs/notes/auto-tidy.md)
		} else if !s.SavedAt.IsZero() {
			marks = append(marks, "saved")
		}
		if s.ResidentName != "" {
			marks = append(marks, "resident "+s.ResidentName)
		}
		if len(marks) > 0 {
			line += "  [" + strings.Join(marks, ", ") + "]"
		}
		if s.CreatedBy != "" && !tree {
			line += "  ↳ " + rowCreatorName(s, rows.names)
		}
		if s.Plugin != "" {
			line += "  (plugin:" + s.Plugin + ")"
		}
		_, _ = fmt.Fprintln(tw, line)
	}
	for _, r := range removed {
		_, _ = fmt.Fprintln(tw, removedListLine(r, rows.names, now))
	}
	_ = tw.Flush()
	out := strings.TrimRight(sb.String(), "\n")
	if tree {
		out += "\n" + subtreeTotal(len(threads), cost)
	}
	if n := f.GetLimit(); n > 0 && len(threads) == int(n) {
		out += fmt.Sprintf("\n(the %d most recently active; a larger --limit lists more)", n)
	}
	return out
}

// rowStatusWord is threadStatusWord of a thread as the read has it.
func rowStatusWord(s pageapi.ThreadSummary) string {
	var w string
	switch s.Status {
	case "busy":
		return "busy"
	case "idle":
		if w, ok := waitingWord(s.StatusReason); ok {
			return w
		}
		return "idle"
	case "attention", "error":
		w = string(s.Status)
	default:
		if s.State == "disconnected" {
			return "not started"
		}
		return "starting"
	}
	if r := s.StatusReason; r != "" {
		w += " (" + r + ")"
	}
	return w
}

// place is threadPlace of a thread as the read has it.
func (rows threadRows) place(s pageapi.ThreadSummary) string {
	if s.ProjectID == "" && s.WorkspaceID == "" {
		return "no project"
	}
	if s.ProjectID == "" {
		if n := rows.workspaces[s.WorkspaceID]; n != "" {
			return n
		}
	}
	for _, r := range rows.projects {
		if r.GetId() != s.ProjectID {
			continue
		}
		for _, w := range r.GetWorktrees() {
			if filepath.Clean(w.GetPath()) == filepath.Clean(s.WorktreePath) && w.GetBranch() != "" {
				return r.GetName() + "@" + w.GetBranch()
			}
		}
		return r.GetName()
	}
	return cmp.Or(s.ProjectID, filepath.Base(s.WorktreePath))
}

// rowCreatorName is creatorName of a thread as the read has it.
func rowCreatorName(s pageapi.ThreadSummary, names map[string]string) string {
	if n, ok := names[s.CreatedBy]; ok {
		return cmp.Or(n, s.CreatedBy)
	}
	return cmp.Or(s.CreatedByName, s.CreatedBy)
}

// rowNames is threadNames for the threads of a read: their names, and those of every thread
// when a creator of one of them is not among them.
func rowNames(ctx context.Context, b ThreadBackend, rows []pageapi.ThreadSummary) (map[string]string, error) {
	threads := make([]*v1.Thread, len(rows))
	for i, s := range rows {
		threads[i] = &v1.Thread{Id: s.ID, Name: s.Name, CreatedBy: s.CreatedBy}
	}
	return threadNames(ctx, b, threads)
}

// rowWorkspaceNames are the names of the workspaces threads run in the folder of (no project
// as the primary), by id; nil when none does, or b is nil or fails (the folder's name is shown
// then).
func rowWorkspaceNames(ctx context.Context, b WorkspaceBackend, rows []pageapi.ThreadSummary) map[string]string {
	if b == nil || !slices.ContainsFunc(rows, func(s pageapi.ThreadSummary) bool { return s.ProjectID == "" && s.WorkspaceID != "" }) {
		return nil
	}
	res, err := b.List(ctx, connect.NewRequest(&v1.ListWorkspacesRequest{}))
	if err != nil {
		return nil
	}
	out := map[string]string{}
	for _, w := range res.Msg.GetWorkspaces() {
		out[w.GetId()] = w.GetName()
	}
	return out
}

// threadStatusWord is a thread's status as thread.list's --status names it, with the
// reason for attention and error: "busy", "attention (finished)", "error (interrupted)";
// an idle thread waiting on its child threads or its own background work is "waiting (on
// 2 children)", "waiting (on 1 shell)" (waitingWord).
func threadStatusWord(s *v1.Thread) string {
	var w string
	switch s.GetStatus() {
	case v1.ThreadStatus_THREAD_STATUS_BUSY:
		return "busy"
	case v1.ThreadStatus_THREAD_STATUS_IDLE:
		if w, ok := waitingWord(s.GetStatusReason()); ok {
			return w
		}
		return "idle"
	case v1.ThreadStatus_THREAD_STATUS_NEEDS_ATTENTION:
		w = "attention"
	case v1.ThreadStatus_THREAD_STATUS_ERROR:
		w = "error"
	default:
		return noStatusWord(s)
	}
	if r := s.GetStatusReason(); r != "" {
		w += " (" + r + ")"
	}
	return w
}

// noStatusWord names a thread without a status yet (UNSPECIFIED): Claude has not
// reported one since it started, so "starting", or "not started" when no process runs.
func noStatusWord(s *v1.Thread) string {
	if s.GetState() == v1.ThreadState_THREAD_STATE_DISCONNECTED {
		return "not started"
	}
	return "starting"
}

// age is how long ago t was, in one unit: "now", "42s", "5m", "3h", "2d".
func age(t, now time.Time) string {
	if t.IsZero() || t.Unix() <= 0 {
		return "-"
	}
	d := now.Sub(t)
	switch {
	case d < time.Second:
		return "now"
	case d < time.Minute:
		return fmt.Sprintf("%ds", int(d/time.Second))
	case d < time.Hour:
		return fmt.Sprintf("%dm", int(d/time.Minute))
	case d < 48*time.Hour:
		return fmt.Sprintf("%dh", int(d/time.Hour))
	default:
		return fmt.Sprintf("%dd", int(d/(24*time.Hour)))
	}
}

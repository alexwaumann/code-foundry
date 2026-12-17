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
	"google.golang.org/protobuf/proto"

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
			{Name: "ids", Type: String, Repeatable: true, IDList: true, ID: ThreadID, Description: "Only these threads (comma-separated), archived or not"},
			{Name: "all", Type: Bool, Description: "Every thread, also archived, resident and plugins' ones (the text: removed ones too); " +
				"the other filters still apply"},
			{Name: "archived", Type: Bool, Description: "Include archived threads"},
			{Name: "only-archived", Type: Bool, Description: "Only archived threads"},
			{Name: "snoozed", Type: Bool, Description: "true: only snoozed or saved threads; false: the others"},
			{Name: "pinned", Type: Bool, Description: "true: only pinned threads; false: the others"},
			{Name: "status", Type: Enum, Enum: ThreadListStatuses, Description: "Only threads with this status (attention: a prompt, a question or a finished turn)"},
			{Name: "state", Type: Enum, Enum: ThreadListStates, Description: "Only threads whose Claude process is in this state"},
			{Name: "project", Type: String, Description: "Only threads in this project: its id, name, or an absolute path inside it"},
			{Name: "workspace", Type: String, Description: "Only threads of this workspace: its id or name"},
			{Name: "label", Type: String, Description: "Comma-separated labels: only threads carrying all of them"},
			{Name: "sidebar", Type: Bool, Description: "Only threads the sidebar lists"},
			{Name: "created-by", Type: String, Description: "Only threads created by this thread (id or suffix); user: by the user"},
			descendantsArg("only it and the threads below it, as a tree with each one's cost and a total line"),
			{Name: "plugin", Type: String, Description: "Only the threads this plugin owns, or * for every plugin's"},
			{Name: "resident", Type: Bool, Description: "Include the resident threads, the app's own agents"},
			{Name: "limit", Type: Int, Default: threadListDefaultLimit, Description: "At most this many threads, the most recently active"},
		},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			if a.Int("limit") < 1 {
				return Result{}, InvalidArg("limit", "limit must be 1 or more, not %d", a.Int("limit"))
			}
			f := &v1.ThreadFilter{
				All: a.Bool("all"), IncludeArchived: a.Bool("archived"), IncludeRemoved: a.Bool("all"),
				Status: ThreadListStatus(a.String("status")), State: ThreadListState(a.String("state")),
				Project: strings.TrimSpace(a.String("project")), Workspace: strings.TrimSpace(a.String("workspace")),
				Labels: splitList(a.String("label")), Limit: int32(a.Int("limit")), Owner: PluginOwner(a.String("plugin")),
				DescendantsOf: a.String("descendants-of"), IncludeResident: a.Bool("resident"),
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
			// The read chooses the threads, and the text shows those: the list asked of the
			// daemon then keeps only what the read's arguments alone cannot say (the removed ones).
			list, read, err := sameRead[pageapi.ThreadListResult](ctx, r, uctx, "thread.list", a, more)
			if err != nil {
				return Result{}, err
			}
			ask := f
			if read {
				ask = &v1.ThreadFilter{All: true, IncludeRemoved: f.GetIncludeRemoved(), DescendantsOf: f.GetDescendantsOf()}
			}
			res, err := d.Thread.List(ctx, connect.NewRequest(&v1.ListThreadsRequest{Filter: ask}))
			if err != nil {
				return Result{}, err
			}
			threads := res.Msg.GetThreads()
			if read {
				threads = inOrder(threads, list.Items)
			}
			projects, err := d.Project.List(ctx, connect.NewRequest(&v1.ListProjectsRequest{}))
			if err != nil {
				return Result{}, err
			}
			names, err := threadNames(ctx, d.Thread, threads)
			if err != nil {
				return Result{}, err
			}
			markCaller(threads, uctx.CallerThreadID)
			ws := workspaceNames(ctx, d.Workspace, threads)
			out := Result{Message: formatThreadList(threads, res.Msg.GetRemoved(), projects.Msg.GetProjects(), ws, names, f, time.Now())}
			if read {
				out.JSON = list
			}
			return out, nil
		},
	})
}

// inOrder are those of threads that items has, in its order.
func inOrder(threads []*v1.Thread, items []pageapi.ThreadSummary) []*v1.Thread {
	byID := make(map[string]*v1.Thread, len(threads))
	for _, t := range threads {
		byID[t.GetId()] = t
	}
	out := make([]*v1.Thread, 0, len(items))
	for _, it := range items {
		if t := byID[it.ID]; t != nil {
			out = append(out, t)
		}
	}
	return out
}

// workspaceNames are the names of the workspaces threads run in the folder of (no
// project as the primary), by id; nil when none does, or b is nil or fails (the folder's
// name is shown then).
func workspaceNames(ctx context.Context, b WorkspaceBackend, threads []*v1.Thread) map[string]string {
	if b == nil || !slices.ContainsFunc(threads, func(s *v1.Thread) bool { return s.GetProjectId() == "" && s.GetWorkspaceId() != "" }) {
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

// markCaller sets is_caller on the row of the thread the command runs in (its context
// thread): W3's orchestrator took its own busy row for another orchestrator. The row is
// a copy, so a backend's own messages are not changed.
func markCaller(threads []*v1.Thread, caller string) {
	if caller == "" {
		return
	}
	for i, s := range threads {
		if s.GetId() == caller {
			threads[i] = proto.CloneOf(s)
			threads[i].IsCaller = true
		}
	}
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

// formatThreadList is thread.list's text: one aligned line per thread, then one per
// removed thread (removedListLine), then a hint when the limit cut the list, or why it
// is empty. names resolves creators (threadNames). With f.descendants_of the threads
// are a subtree in tree order: each name indented for its depth (subtreeName) instead
// of the creator after it, its cost after its age, and a total line.
func formatThreadList(threads []*v1.Thread, removed []*v1.RemovedThread, projects []*v1.Project, workspaces, names map[string]string, f *v1.ThreadFilter,
	now time.Time) string {
	if len(threads) == 0 && len(removed) == 0 {
		if f.GetOwner() != "" {
			return "no threads"
		}
		if !f.GetAll() && !f.GetIncludeArchived() {
			return "no threads (archived threads are left out; --archived includes them)"
		}
		return "no threads"
	}
	tree := f.GetDescendantsOf() != ""
	var cost float64
	var sb strings.Builder
	tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
	for _, s := range threads {
		name := threadDisplayName(s)
		if s.GetIsCaller() {
			name += " (you)"
		}
		if tree {
			name = subtreeName(name, s.GetDepth())
		}
		line := fmt.Sprintf("%s\t%s\t%s\t%s\t%s", s.GetId(), threadStatusWord(s), name, threadPlace(s, projects, workspaces), age(lastActivity(s), now))
		if tree {
			line += "\t" + formatUSD(s.GetCostUsd())
			cost += s.GetCostUsd()
		}
		var marks []string
		if s.GetTranscriptMissing() { // it cannot continue (commands_thread_transcript.go)
			marks = append(marks, transcriptMissingMark)
		}
		if s.GetArchivedAt() != nil {
			marks = append(marks, "archived")
		}
		if s.GetSnoozedUntil() != nil {
			marks = append(marks, "snoozed")
		}
		if s.GetSavedAt() != nil && s.GetAutoSavedAfter() != nil {
			marks = append(marks, "saved automatically") // auto-tidy (docs/notes/auto-tidy.md)
		} else if s.GetSavedAt() != nil {
			marks = append(marks, "saved")
		}
		if m := residentMark(s); m != "" { // commands_thread_reseed.go
			marks = append(marks, m)
		}
		if len(marks) > 0 {
			line += "  [" + strings.Join(marks, ", ") + "]"
		}
		if s.GetCreatedBy() != "" && !tree {
			name, _ := creatorName(s, names)
			line += "  ↳ " + name
		}
		if o := s.GetOwner(); o != "" {
			line += "  (" + o + ")"
		}
		_, _ = fmt.Fprintln(tw, line)
	}
	for _, r := range removed {
		_, _ = fmt.Fprintln(tw, removedListLine(r, names, now))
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

// threadDisplayName is the name, or "(unnamed)".
func threadDisplayName(s *v1.Thread) string {
	if s.GetName() != "" {
		return s.GetName()
	}
	return "(unnamed)"
}

// threadPlace is "<project>@<branch>" for a thread's cwd ("<project>" alone when the
// branch is unknown), "no project" for a thread without one, and "<workspace>" for one
// that runs in its workspace's folder (workspaces: names by id; the folder's name when
// the workspace is gone).
func threadPlace(s *v1.Thread, projects []*v1.Project, workspaces map[string]string) string {
	if s.GetProjectId() == "" && s.GetWorkspaceId() == "" {
		return "no project"
	}
	if s.GetProjectId() == "" {
		if n := workspaces[s.GetWorkspaceId()]; n != "" {
			return n
		}
	}
	for _, r := range projects {
		if r.GetId() != s.GetProjectId() {
			continue
		}
		for _, w := range r.GetWorktrees() {
			if filepath.Clean(w.GetPath()) == filepath.Clean(s.GetWorktreePath()) && w.GetBranch() != "" {
				return r.GetName() + "@" + w.GetBranch()
			}
		}
		return r.GetName()
	}
	return cmp.Or(s.GetProjectId(), filepath.Base(s.GetWorktreePath()))
}

// lastActivity is when the thread last did something (else when it was created).
func lastActivity(s *v1.Thread) time.Time {
	if t := s.GetLastActivityAt(); t != nil {
		return t.AsTime()
	}
	return s.GetCreatedAt().AsTime()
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

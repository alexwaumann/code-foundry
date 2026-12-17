package command

import (
	"context"
	"fmt"
	"reflect"
	"strings"
	"text/tabwriter"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// CheckoutsBackend backs thread.checkouts.
type CheckoutsBackend interface {
	Checkouts(context.Context, *connect.Request[v1.ThreadCheckoutsRequest]) (*connect.Response[v1.ThreadCheckoutsResponse], error)
}

// threadCheckouts is thread.checkouts: a thread's project set and where each member is
// (docs/notes/workspaces-v2-1-threads.md). It replaces workspace.members.
func threadCheckouts(r *Registry, b CheckoutsBackend) Command {
	return Command{
		Name:         "thread.checkouts",
		JSON:         reflect.TypeFor[pageapi.ThreadCheckoutList](),
		NoPalette:    true,
		ReadOnly:     true,
		Title:        "Thread Checkouts",
		Description:  "List a thread's projects (path, branch, CLAUDE.md) and workspace folder.",
		Category:     "Thread",
		NoKeybinding: true,
		Args: []ArgSpec{
			{Name: "id", Type: String, DefaultToThreadEnv: true, ID: ThreadID, Positional: true,
				Description: "Thread id (default: yours, else the one holding cwd)"},
			{Name: "cwd", Type: Path, DefaultToCwd: true, CLIOnly: true, Description: "A path in one of its checkouts"},
		},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			id := strings.TrimSpace(a.String("id"))
			if id == "" && a.Path("cwd") == "" {
				id = uctx.ActiveThreadID // the palette: the active thread
			}
			res, err := b.Checkouts(ctx, connect.NewRequest(&v1.ThreadCheckoutsRequest{Id: id, Cwd: a.Path("cwd")}))
			if err != nil {
				return Result{}, err
			}
			v, ok, err := sameRead[pageapi.ThreadCheckoutList](ctx, r, uctx, "thread.checkouts", a, map[string]any{"id": res.Msg.GetThread().GetId()})
			out := Result{Message: FormatCheckouts(res.Msg)}
			if ok {
				out.JSON = v
			}
			return out, err
		},
	}
}

// FormatCheckouts renders thread.checkouts for people and for Claude: a line naming the
// thread and its mode, then one aligned line per project (the branch checked out there
// now, "moved from" the one a worktree was made for when they differ), then the
// workspace.
func FormatCheckouts(m *v1.ThreadCheckoutsResponse) string {
	var b strings.Builder
	t := m.GetThread()
	mode := "each project in its own checkout"
	if t.GetCreatedWorktree() && t.GetBranch() != "" {
		mode = "worktrees made for branch " + t.GetBranch()
	}
	if t.GetProjectId() == "" && t.GetWorkspaceId() != "" {
		mode += "; runs in its workspace's folder " + t.GetWorktreePath()
	}
	fmt.Fprintf(&b, "thread %s: %s\n", threadLabel(t), mode)
	if len(m.GetCheckouts()) == 0 {
		b.WriteString("no projects (the thread runs in " + t.GetWorktreePath() + ")\n")
	} else {
		tw := tabwriter.NewWriter(&b, 0, 0, 2, ' ', 0)
		fmt.Fprintln(tw, "PROJECT\tPATH\tBRANCH\tINSTRUCTIONS")
		for _, c := range m.GetCheckouts() {
			name := c.GetProjectName()
			if name == "" {
				name = c.GetProjectId() + " (not registered)"
			}
			branch := c.GetBranch()
			switch {
			case branch != "":
			case c.GetDetached():
				branch = "(detached " + shortHead(c.GetHead()) + ")"
			case c.GetMissing() && c.GetCreatedBranch() != "":
				branch = c.GetCreatedBranch() // made on it at the next start
			case !c.GetGit() && c.GetProjectName() != "":
				branch = "(folder)"
			default:
				branch = "-"
			}
			if c.GetMoved() {
				branch += " (moved from " + c.GetCreatedBranch() + ")"
			}
			if c.GetCurrent() {
				branch += " (current)"
			}
			if c.GetMissing() {
				branch += " (missing)"
			}
			path := c.GetPath()
			if path == "" {
				path = "-"
			}
			instr := c.GetInstructions()
			if instr == "" {
				instr = "-"
			}
			fmt.Fprintf(tw, "%s\t%s\t%s\t%s\n", name, path, branch, instr)
		}
		_ = tw.Flush()
	}
	if ws := m.GetWorkspaceId(); ws != "" {
		name := m.GetWorkspaceName()
		if name == "" {
			name = ws + " (gone)"
		}
		dir := m.GetWorkspaceDir()
		switch {
		case dir == "":
			dir = "-"
		case m.GetWorkspaceDirMissing():
			dir += " (missing)"
		}
		fmt.Fprintf(&b, "WORKSPACE %s  %s\n", name, dir)
		for _, p := range m.GetWorkspaceStrays() {
			fmt.Fprintf(&b, "%s is a real file; the workspace's root has the one Claude loads\n", p)
		}
	}
	return strings.TrimRight(b.String(), "\n")
}

// shortHead is a commit's first 7 characters.
func shortHead(sha string) string { return sha[:min(7, len(sha))] }

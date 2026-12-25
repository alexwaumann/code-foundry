package command

import (
	"cmp"
	"context"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"text/tabwriter"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ThreadCheckoutsResult is what Thread.Checkouts gives.
type ThreadCheckoutsResult struct {
	Thread *v1.Thread
	// One per project in the thread's set, in project id order.
	Checkouts []*v1.ThreadCheckout
	// The thread's workspace reference (Thread.WorkspaceID) and its name; empty without
	// one (the name also when the workspace is gone).
	WorkspaceID   string
	WorkspaceName string
	// Where the workspace's CLAUDE.md, AGENTS.md and .claude/skills are written and read:
	// a rooted workspace's RootPath, else its managed dir (Workspace.ManagedDir).
	WorkspaceDir string
	// WorkspaceDir is a rooted workspace's root and it is not a folder now.
	WorkspaceDirMissing bool
	// Real files or folders in a rooted workspace's managed dir where a link to the
	// root's goes: not what the workspace's threads follow (the root's are).
	WorkspaceStrays []string
}

// CheckoutsBackend has the checkouts of a thread: worktree.list --thread reads them, and thread.project looks at them.
type CheckoutsBackend interface {
	Checkouts(ctx context.Context, id, cwd string) (*ThreadCheckoutsResult, error)
}

// worktreeList is worktree.list: checkouts with their Git status and the app's operations in them,
// as the read of its name gives them: a thread's, a project's, one, or all.
func worktreeList(r *Registry) Command {
	return Command{
		Name:      "worktree.list",
		JSON:      reflect.TypeFor[pageapi.WorktreeListResult](),
		NoPalette: true,
		ReadOnly:  true,
		Title:     "List Worktrees",
		Description: "List checkouts with their branch, Git status, base and the fetch, pull or push the app runs there: " +
			"a thread's (its projects, CLAUDE.md and workspace folder; from a thread's CLI its own, --thread= for all), " +
			"a project's, one (--worktree), or every project's. --project or --worktree lists that one's whatever thread asks; " +
			"with --thread too, only what that thread has there.",
		Category:     "Worktree",
		NoKeybinding: true,
		Args: []ArgSpec{
			{Name: "project", Type: String, ID: ProjectID, Description: "Only this project's checkouts: " + ProjectRefHelp},
			{Name: "worktree", Type: Path, Description: "Only this checkout"},
			{Name: "thread", Type: String, DefaultToThreadEnv: true, ThreadEnvUnless: []string{"project", "worktree"}, ID: ThreadID,
				Description: "Only the checkouts this thread works in (default from a thread's CLI, without --project or --worktree: its own)" + IDHelp},
			{Name: "cwd", Type: Path, DefaultToCwd: true, CLIOnly: true, Description: "A path in one of them, marked current"},
		},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			// One read, which the text shows and --json is.
			list, err := readOnce[pageapi.WorktreeListResult](ctx, r, uctx, "worktree.list", a, nil)
			if err != nil {
				return Result{}, err
			}
			names := r.projectNameMap(ctx)
			if id := strings.TrimSpace(a.String("thread")); id != "" {
				return Result{Message: formatCheckouts(id, list, a.Path("cwd"), names), JSON: list}, nil
			}
			return Result{Message: formatWorktrees(list, a.Path("cwd"), names), JSON: list}, nil
		},
	}
}

// formatWorktrees is one aligned line per checkout: its project, path, branch and what Git
// says of it, the current one marked.
func formatWorktrees(l pageapi.WorktreeListResult, cwd string, names map[string]string) string {
	if len(l.Items) == 0 {
		return "no worktrees"
	}
	var b strings.Builder
	current := currentCheckout(l.Items, cwd)
	tw := tabwriter.NewWriter(&b, 0, 0, 2, ' ', 0)
	fmt.Fprintln(tw, "PROJECT\tPATH\tBRANCH\tSTATUS")
	for i, w := range l.Items {
		branch := branchOf(w)
		if i == current {
			branch += " (current)"
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\n", cmp.Or(names[w.Project], w.Project), cmp.Or(w.Path, "-"), branch, checkoutState(w))
	}
	_ = tw.Flush()
	return strings.TrimRight(b.String(), "\n")
}

// branchOf is the branch checked out in w, or what stands for one.
func branchOf(w pageapi.Worktree) string {
	switch {
	case w.Branch != "":
		return w.Branch
	case w.Head != "":
		return "(detached " + shortHead(w.Head) + ")"
	case w.State == pageapi.WorktreeNotGit:
		return "(folder)"
	}
	return "-"
}

// checkoutState is what Git says of w in a few words: its changes, how far it is from its
// upstream and its base, and the operation the app runs there.
func checkoutState(w pageapi.Worktree) string {
	var parts []string
	if w.State != pageapi.WorktreeCurrent {
		parts = append(parts, string(w.State))
	}
	if s := w.Status; s != nil {
		if n := s.Staged + s.Modified + s.Untracked + s.Conflicted; n > 0 {
			parts = append(parts, fmt.Sprintf("%d changed", n))
		}
		if u := s.Upstream; u != nil && (u.Ahead > 0 || u.Behind > 0) {
			parts = append(parts, fmt.Sprintf("%d ahead, %d behind %s", u.Ahead, u.Behind, u.Name))
		}
		if base := s.Base; base != nil && base.Landed && base.Ahead > 0 {
			parts = append(parts, "landed in "+base.Name)
		}
	}
	for _, op := range w.Operations {
		if op.State == pageapi.GitOpQueued || op.State == pageapi.GitOpRunning {
			parts = append(parts, op.Title+" "+string(op.State))
		}
	}
	if len(parts) == 0 {
		return "clean"
	}
	return strings.Join(parts, ", ")
}

// formatCheckouts renders worktree.list --thread as the read has it, for people and for Claude:
// a line naming the thread and how it works, then one aligned line per project (the branch
// checked out there now, "moved from" the one a worktree was made for when they differ,
// "current" for the one that holds cwd), then the workspace. names are the registered projects'
// names by their ids.
func formatCheckouts(id string, l pageapi.WorktreeListResult, cwd string, names map[string]string) string {
	var b strings.Builder
	of := func(w pageapi.Worktree) pageapi.WorktreeOfThread {
		if w.Thread == nil {
			return pageapi.WorktreeOfThread{}
		}
		return *w.Thread
	}
	mode := "each project in its own checkout"
	if i := slices.IndexFunc(l.Items, func(w pageapi.Worktree) bool { return of(w).Own && of(w).CreatedBranch != "" }); i >= 0 {
		mode = "worktrees made for branch " + of(l.Items[i]).CreatedBranch
	}
	if !slices.ContainsFunc(l.Items, func(w pageapi.Worktree) bool { return of(w).Primary }) && l.Workspace != nil && l.Workspace.Dir != "" {
		mode += "; runs in its workspace's folder " + l.Workspace.Dir
	}
	fmt.Fprintf(&b, "thread %s: %s\n", id, mode)
	if len(l.Items) == 0 {
		b.WriteString("no projects\n")
	} else {
		current := currentCheckout(l.Items, cwd)
		tw := tabwriter.NewWriter(&b, 0, 0, 2, ' ', 0)
		fmt.Fprintln(tw, "PROJECT\tPATH\tBRANCH\tINSTRUCTIONS")
		for i, w := range l.Items {
			t := of(w)
			project, ok := names[w.Project]
			switch {
			case ok:
			case names != nil:
				project = w.Project + " (not registered)"
			default: // no names to say which
				project = w.Project
			}
			missing := w.State == pageapi.WorktreeMissing
			branch := branchOf(w)
			if branch == "-" && missing && t.CreatedBranch != "" {
				branch = t.CreatedBranch // made on it at the next start
			}
			if t.Moved {
				branch += " (moved from " + t.CreatedBranch + ")"
			}
			if i == current {
				branch += " (current)"
			}
			if missing {
				branch += " (missing)"
			}
			fmt.Fprintf(tw, "%s\t%s\t%s\t%s\n", project, cmp.Or(w.Path, "-"), branch, cmp.Or(t.Instructions, "-"))
		}
		_ = tw.Flush()
	}
	if ws := l.Workspace; ws != nil {
		name := cmp.Or(ws.Name, ws.ID+" (gone)")
		dir := ws.Dir
		switch {
		case dir == "":
			dir = "-"
		case ws.DirMissing:
			dir += " (missing)"
		}
		fmt.Fprintf(&b, "WORKSPACE %s  %s\n", name, dir)
		for _, p := range ws.Strays {
			fmt.Fprintf(&b, "%s is a real file; the workspace's root has the one Claude loads\n", p)
		}
	}
	return strings.TrimRight(b.String(), "\n")
}

// currentCheckout is the index of the checkout that holds cwd, the deepest one, or without cwd
// a thread's primary one; -1 for none.
func currentCheckout(list []pageapi.Worktree, cwd string) int {
	if cwd == "" {
		return slices.IndexFunc(list, func(w pageapi.Worktree) bool { return w.Thread != nil && w.Thread.Primary })
	}
	current := -1
	for i, c := range list {
		if c.Path == "" || (cwd != c.Path && !strings.HasPrefix(cwd, strings.TrimSuffix(c.Path, "/")+"/")) {
			continue
		}
		if current < 0 || len(c.Path) > len(list[current].Path) {
			current = i
		}
	}
	return current
}

// shortHead is a commit's first 7 characters.
func shortHead(sha string) string { return sha[:min(7, len(sha))] }

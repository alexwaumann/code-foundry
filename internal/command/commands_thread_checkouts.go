package command

import (
	"cmp"
	"context"
	"fmt"
	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"reflect"
	"slices"
	"strings"
	"text/tabwriter"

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

// CheckoutsBackend backs thread.checkouts.
type CheckoutsBackend interface {
	Checkouts(ctx context.Context, id, cwd string) (*ThreadCheckoutsResult, error)
}

// threadCheckouts is thread.checkouts: a thread's project set and where each member
// is. It replaces workspace.members.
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
			if id == "" {
				// Which thread holds cwd. What it has is shown from the read below.
				res, err := b.Checkouts(ctx, "", a.Path("cwd"))
				if err != nil {
					return Result{}, err
				}
				id = res.Thread.GetId()
			}
			// One read, which the text shows and --json is.
			list, err := readOnce[pageapi.ThreadCheckoutList](ctx, r, uctx, "thread.checkouts", a, map[string]any{"id": id})
			if err != nil {
				return Result{}, err
			}
			return Result{Message: FormatCheckouts(id, list, a.Path("cwd")), JSON: list}, nil
		},
	}
}

// FormatCheckouts renders thread.checkouts as the read has it, for people and for Claude: a
// line naming the thread and how it works, then one aligned line per project (the branch
// checked out there now, "moved from" the one a worktree was made for when they differ,
// "current" for the one that holds cwd), then the workspace.
func FormatCheckouts(id string, l pageapi.ThreadCheckoutList, cwd string) string {
	var b strings.Builder
	mode := "each project in its own checkout"
	if i := slices.IndexFunc(l.Checkouts, func(c pageapi.ThreadCheckoutDetails) bool { return c.Own && c.CreatedBranch != "" }); i >= 0 {
		mode = "worktrees made for branch " + l.Checkouts[i].CreatedBranch
	}
	if !slices.ContainsFunc(l.Checkouts, func(c pageapi.ThreadCheckoutDetails) bool { return c.Primary }) && l.WorkspaceDir != "" {
		mode += "; runs in its workspace's folder " + l.WorkspaceDir
	}
	fmt.Fprintf(&b, "thread %s: %s\n", id, mode)
	if len(l.Checkouts) == 0 {
		b.WriteString("no projects\n")
	} else {
		current := currentCheckout(l.Checkouts, cwd)
		tw := tabwriter.NewWriter(&b, 0, 0, 2, ' ', 0)
		fmt.Fprintln(tw, "PROJECT\tPATH\tBRANCH\tINSTRUCTIONS")
		for i, c := range l.Checkouts {
			name := c.ProjectName
			if name == "" {
				name = c.ProjectID + " (not registered)"
			}
			var branch, head string
			if w := c.Worktree; w != nil {
				branch, head = w.Branch, w.Head
			}
			switch {
			case branch != "":
			case head != "":
				branch = "(detached " + shortHead(head) + ")"
			case c.Missing && c.CreatedBranch != "":
				branch = c.CreatedBranch // made on it at the next start
			case !c.Git && c.ProjectName != "":
				branch = "(folder)"
			default:
				branch = "-"
			}
			if c.Moved {
				branch += " (moved from " + c.CreatedBranch + ")"
			}
			if i == current {
				branch += " (current)"
			}
			if c.Missing {
				branch += " (missing)"
			}
			fmt.Fprintf(tw, "%s\t%s\t%s\t%s\n", name, cmp.Or(c.Path, "-"), branch, cmp.Or(c.Instructions, "-"))
		}
		_ = tw.Flush()
	}
	if ws := l.WorkspaceID; ws != "" {
		name := cmp.Or(l.WorkspaceName, ws+" (gone)")
		dir := l.WorkspaceDir
		switch {
		case dir == "":
			dir = "-"
		case l.DirMissing:
			dir += " (missing)"
		}
		fmt.Fprintf(&b, "WORKSPACE %s  %s\n", name, dir)
		for _, p := range l.Strays {
			fmt.Fprintf(&b, "%s is a real file; the workspace's root has the one Claude loads\n", p)
		}
	}
	return strings.TrimRight(b.String(), "\n")
}

// currentCheckout is the index of the checkout that holds cwd, the deepest one, or without cwd
// the primary one; -1 for none.
func currentCheckout(list []pageapi.ThreadCheckoutDetails, cwd string) int {
	if cwd == "" {
		return slices.IndexFunc(list, func(c pageapi.ThreadCheckoutDetails) bool { return c.Primary })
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

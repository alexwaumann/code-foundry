package command

import (
	"context"
	"fmt"

	"connectrpc.com/connect"
)

// whyNoWorktree explains an unavailable worktree command: which flag is missing, else
// why git commands are unavailable ("not available in this context" did not say).
func whyNoWorktree(notGit NotGitFunc) func(Context) string {
	return func(c Context) string {
		if !hasActiveWorktree(c) {
			return "give the worktree with --worktree"
		}
		return notGit.whyNotGit(c)
	}
}

// worktreeProject is the project a worktree command acts in: project when given, else
// the registered project the worktree at path belongs to. A path no project has is not found
// (noWorktree).
func worktreeProject(ctx context.Context, b ProjectLister, project, path string) (string, error) {
	if project != "" {
		return project, nil
	}
	res, err := b.List(ctx)
	if err != nil {
		return "", err
	}
	if id, _, ok := ownerWorktree(res, "", realPath(path), ""); ok {
		return id, nil
	}
	return "", noWorktree(path)
}

// noWorktree is the refusal of a worktree path that no registered project has, as one removed
// meanwhile: not-found (exit 1), since the call is well formed and names nothing there.
func noWorktree(path string) error {
	return connect.NewError(connect.CodeNotFound, fmt.Errorf("%s is not a worktree of a registered project (code-foundry worktree list)", path))
}

// gitInitCommand is git.init: make a project without git a git repository.
// Available only for such a project.
func gitInitCommand(r *Registry, b ProjectBackend, projectArg ArgSpec, notGit NotGitFunc) Command {
	return Command{
		Name:  "git.init",
		Page:  &PageAction{Changes: []string{"project.list", "worktree.list"}},
		JSON:  projectJSON,
		Title: "Initialize Git",
		Description: "Make a project without git a git repository: `git init` on the default branch " +
			"(init.defaultBranch, else main) and an empty initial commit, so worktrees can branch from it.",
		// Under Project in the palette, where it was before 1.0.0.
		Category: "Project",
		Args:     []ArgSpec{positional(projectArg)},
		When:     func(c Context) bool { return hasProject(c) && notGit(c) },
		WhyUnavailable: func(c Context) string {
			if hasProject(c) && !notGit(c) {
				return "project is already a git repository"
			}
			return ""
		},
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			project, err := b.InitGit(ctx, a.String("project"))
			if err != nil {
				return Result{}, err
			}
			msg := "initialized git in " + project.GetName()
			if b := project.GetDefaultBranch(); b != "" {
				msg += " on " + b
			}
			return projectResult(msg, project)
		},
	}
}

package command

import (
	"context"
	"reflect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// worktreeDetailCommand is worktree.detail: a checkout's changed files against its base, as the
// project store keeps them for the window's thread card, Changes list and file finder. It is
// the store's cached answer, which its status refreshes keep up to date while the window asks:
// diff.get computes a comparison at every read, which every visible card would pay for.
func worktreeDetailCommand(b ProjectBackend, projectArg ArgSpec) Command {
	return Command{
		Internal:     ForWindow,
		Name:         "worktree.detail",
		Title:        "Show a Worktree's Changes",
		Category:     "Project",
		JSON:         reflect.TypeFor[*v1.WorktreeDetail](),
		Description:  "The files changed on a worktree against its base, with their lines, as the app keeps them while a window shows them.",
		ReadOnly:     true,
		NoIndex:      true,
		NoPalette:    true,
		NoKeybinding: true,
		Args: []ArgSpec{
			projectArg,
			{Name: "worktree", Type: String, Required: true, Description: "The worktree's path"},
		},
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			d, err := b.WorktreeDetail(ctx, a.String("project"), a.String("worktree"))
			if err != nil {
				return Result{}, err
			}
			return Result{JSON: d}, nil
		},
	}
}

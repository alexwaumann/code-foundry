package command

import (
	"context"
)

// renameCommand is project.rename: set a project's display name. The project arg
// resolves before the rename (an id, the one project with a name, a path), so the old
// name works as the ref.
func renameCommand(r *Registry, b ProjectBackend, projectArg ArgSpec) Command {
	projectArg.Positional = true
	projectArg.Pick = PickProject
	return Command{
		Name:  "project.rename",
		Page:  &PageAction{Changes: []string{"project.list"}},
		JSON:  projectJSON,
		Title: "Rename Project",
		Description: "Rename a project. Only its name in Code Foundry changes: the folder, worktrees and branches stay. " +
			"Names are unique among projects, whatever their case, and may not contain / or ,.",
		Category: "Project",
		Args: []ArgSpec{
			projectArg,
			{Name: "name", Type: String, Required: true, Positional: true, Description: "New name"},
		},
		When: hasProject,
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			p, err := b.Rename(ctx, a.String("project"), a.String("name"))
			if err != nil {
				return Result{}, err
			}
			return projectResult("renamed project "+p.GetId()+" to "+p.GetName(), p)
		},
	}
}

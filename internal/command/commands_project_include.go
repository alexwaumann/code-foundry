package command

import (
	"context"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// includeCommand is project.files.include: set a project's include patterns, the
// git-ignored files its file search lists too on top of the files.include_ignored
// setting's (docs/notes/file-search-1-includes.md). The whole list at once,
// comma-separated, "" to clear it.
func includeCommand(r *Registry, b ProjectBackend, projectArg ArgSpec) Command {
	projectArg.Positional = true
	return Command{
		Name:  "project.files.include",
		JSON:  projectJSON,
		Title: "Include Ignored Files in Search",
		Description: "Set the git-ignored files a project's Go to File, @ completion and text search find too, on top of the files.include_ignored setting's: " +
			".gitignore-style patterns separated by commas (.env*, docs/scratch/), replacing the project's list; \"\" clears it. " +
			"A name never reaches inside an ignored folder that does not match itself.",
		Category: "Project",
		Args: []ArgSpec{
			projectArg,
			{Name: "patterns", Type: String, Required: true, Positional: true, AllowEmpty: true,
				Description: `The patterns with commas between them, "" for none of its own`},
		},
		When: hasProject,
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			patterns := splitList(a.String("patterns"))
			res, err := b.SetIncludeIgnored(ctx, connect.NewRequest(&v1.SetIncludeIgnoredRequest{Id: a.String("project"), Patterns: patterns}))
			if err != nil {
				return Result{}, err
			}
			p := res.Msg.GetProject()
			msg := "project " + p.GetName() + " includes no ignored files of its own"
			if ps := p.GetIncludeIgnored(); len(ps) > 0 {
				msg = "project " + p.GetName() + " includes ignored files matching " + strings.Join(ps, ", ")
			}
			return projectResult(msg, p)
		},
	}
}

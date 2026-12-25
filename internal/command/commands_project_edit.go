package command

import (
	"context"
	"strings"
)

// editCommand is project.edit: change a project's own settings, one or more at once. Today that
// is its include patterns, the git-ignored files its file search lists too on top of the
// files.include_ignored setting's: the whole list at once, comma-separated, "" to clear it.
func editCommand(r *Registry, b ProjectBackend, projectArg ArgSpec) Command {
	projectArg.Positional = true
	return Command{
		Name:  "project.edit",
		Page:  &PageAction{Changes: []string{"project.list"}},
		JSON:  projectJSON,
		Title: "Edit Project",
		// Without a setting to change it means nothing: the row asks for one.
		NoPalette:    true,
		NoKeybinding: true,
		Rows:         []Row{{Args: map[string]string{"project": activeWord}, Title: "Include Ignored Files in Search", Ask: []string{"include-ignored"}}},
		Description: "Change a project's own settings. --include-ignored: the git-ignored files its Go to File, @ completion and text search find too, on top of the files.include_ignored setting's: " +
			".gitignore-style patterns separated by commas (.env.local, docs/scratch/), replacing the project's list; \"\" clears it. " +
			"A name never reaches inside an ignored folder that does not match itself.",
		Category: "Project",
		Args: []ArgSpec{
			projectArg,
			// Required while it is the only setting: an empty value is how the list is cleared,
			// which only a required arg can take. A second setting makes both optional.
			{Name: "include-ignored", Type: String, Required: true, AllowEmpty: true,
				Description: `The patterns with commas between them, "" for none of its own`},
		},
		When: hasProject,
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			patterns := splitList(a.String("include-ignored"))
			p, err := b.SetIncludeIgnored(ctx, a.String("project"), patterns)
			if err != nil {
				return Result{}, err
			}
			msg := "project " + p.GetName() + " includes no ignored files of its own"
			if ps := p.GetIncludeIgnored(); len(ps) > 0 {
				msg = "project " + p.GetName() + " includes ignored files matching " + strings.Join(ps, ", ")
			}
			return projectResult(msg, p)
		},
	}
}

package command

import (
	"context"
	"reflect"
	"strings"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Located is what project.locate did: the project at its new folder, and the linked worktrees it
// left as they were, each with why.
type Located struct {
	Project *v1.Project
	Left    []LeftWorktree
}

// LeftWorktree is a linked worktree that project.locate did not repair, and why.
type LeftWorktree struct {
	Path, Why string
}

// locateCommand is project.locate: tell a project where its folder went after the user moved it
// (project.Registry.Locate). It is not a setting of the project, as project.edit's are, and it
// has no undo: the way back would name a folder that is not there. Locating again with the right
// folder corrects a wrong pick.
func locateCommand(b ProjectBackend, projectArg ArgSpec) Command {
	projectArg = picked(positional(projectArg), PickProject)
	return Command{
		Name: "project.locate",
		// Where the threads and the checkouts are changes too, and what git reads there: the reads
		// that failed in the gone folder answer again.
		Page: &PageAction{Changes: []string{"diff.file", "diff.get", "git.branch.list", "project.list", "thread.list", "thread.read", "worktree.list"},
			Takes: time.Minute},
		JSON: reflect.TypeFor[pageapi.ProjectLocated](),
		// The palette asks for the project, then for the folder, with the path prompt's folders
		// and the folder picker. With ask, a page that names the project opens that folder step.
		Title:        "Locate Project Folder…",
		NoKeybinding: true,
		Description: "Tell a project where its folder went after it was moved or renamed outside the app. " +
			"The project keeps its id, threads, workspaces and actions; its worktrees are repaired, and its threads and open tabs follow. " +
			"The folder it was added at must be gone from there, and the new one must be the same repository: the same origin, or without one the commit last checked out. " +
			"There is no undo: locate it again to correct a wrong folder.",
		Category: "Project",
		Dialog:   locateStep(b),
		Args: []ArgSpec{
			projectArg,
			{Name: "path", Type: Path, Required: true, Description: "The folder the project is in now"},
		},
		When: hasProject,
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			l, err := b.Locate(ctx, a.String("project"), a.Path("path"))
			if err != nil {
				return Result{}, err
			}
			msg := "project " + l.Project.GetName() + " is in " + l.Project.GetPath()
			out := pageapi.ProjectLocated{Project: publicrecord.Project(l.Project), Left: []pageapi.LeftWorktree{}}
			left := make([]string, len(l.Left))
			for i, w := range l.Left {
				left[i] = w.Path + ": " + w.Why
				out.Left = append(out.Left, pageapi.LeftWorktree{Path: w.Path, Why: w.Why})
			}
			if len(left) > 0 {
				msg += "; worktrees left as they were: " + strings.Join(left, "; ")
			}
			return Result{Message: msg, JSON: out}, nil
		},
	}
}

// ViewProjectLocate is the ShowView name that opens project.locate's folder step for a project:
// the palette at the command's folder prompt, with the project given.
const ViewProjectLocate = "project.locate"

// locateStep is project.locate's dialog, which a page opens for the project it shows. The folder
// is what the user gives there. A project whose folder is still where it was added is refused here,
// before anything opens, in the store's words: no folder the user picks would do.
func locateStep(b ProjectBackend) *AppDialog {
	dlg := &AppDialog{View: ViewProjectLocate, Name: "the folder step", Shows: "project.list"}
	dlg.Params = func(_ context.Context, _ Context, a Args) (map[string]string, error) {
		id := a.String("project")
		if id == "" {
			return nil, InvalidArg("project", "name the project whose folder step opens")
		}
		if err := notInDialog(a, dlg, "path"); err != nil {
			return nil, err
		}
		if err := b.Locatable(id); err != nil {
			return nil, err
		}
		return map[string]string{"project": id}, nil
	}
	return dlg
}

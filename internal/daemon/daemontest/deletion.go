package daemontest

import (
	"errors"
	"os"
	"testing"
)

// deletion is a project's delete and its undo. The folder New Project made goes with the project,
// its action and its place in a workspace; the app keeps it aside rather than putting it in the
// Trash, and the undo brings it back first, then the rest, as the same project. The list shows
// the undo's label, never what its parts hold, such as an action's command. Brought back, it can
// be deleted again.
var deletion = []Action{
	{Name: "project.new", Args: Args{"name": "fresh"}, Makes: ids{"project": "id", "projectDir": "path"},
		Changes: "project.list worktree.list"},
	{Name: "action.add", User: true, Args: Args{"project": "$project", "name": "Deploy", "command": "TOKEN=hunter2 ./deploy"},
		Changes: "action.list"},
	{Name: "workspace.new", Args: Args{"name": "Kept", "projects": []string{"$project"}},
		Changes: "workspace.list"},
	{Name: "project.delete", User: true, Args: Args{"project": "$project"}, Shows: []string{"undo.list has Deleted project", "undo.list lacks hunter2"},
		Changes: "action.list action.runs git.branch.list project.list undo.list workspace.list worktree.list"},
	{Name: "undo.run", Args: Args{"undo": "$undo"}, Before: steps{offDisk("projectDir"), read("undo", "undo.list", "items.undoId")},
		Shows:   []string{`project.list {"project":"$project"} has "name":"fresh"`, `action.list {"project":"$project"} has Deploy`, `workspace.list has Kept`},
		Changes: "action.list action.runs git.branch.list project.list undo.list workspace.list worktree.list"},
	{Name: "project.delete", User: true, Args: Args{"project": "$project"}, Before: steps{onDisk("projectDir")},
		Changes: "action.list action.runs git.branch.list project.list undo.list workspace.list worktree.list"},
}

// offDisk holds that nothing is at the folder of id.
func offDisk(id string) step {
	return func(t *testing.T, w *world) {
		t.Helper()
		if _, err := os.Lstat(w.ids[id]); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("%s is still at %s: %v", id, w.ids[id], err)
		}
	}
}

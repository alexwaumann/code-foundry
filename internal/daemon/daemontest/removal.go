package daemontest

import (
	"os"
	"testing"
)

// removal is a project's removal and its undo. The project comes back as the same project: under
// its id, which its thread still names, so the thread is under it again; with its action, its
// place in a workspace and the worktree made for it, which the removal held back. The list shows
// the undo's label, never what its parts hold, such as an action's command.
var removal = []Action{
	{Name: "project.add", Args: Args{"path": "$app"}, Makes: ids{"project": "id"}, Before: steps{repo("app")},
		Changes: "project.list worktree.list"},
	{Name: "thread.new", Args: Args{"project": "$project", "prompt": "Hello", "name": "First"}, Before: steps{claude("text-table.jsonl")},
		Makes: ids{"thread": "thread.id"}, Until: []string{finished},
		Changes: "thread.list", Later: "thread.list"},
	{Name: "action.add", User: true, Args: Args{"project": "$project", "name": "Deploy", "command": "TOKEN=hunter2 ./deploy"},
		Changes: "action.list"},
	{Name: "worktree.new", Args: Args{"project": "$project", "branch": "side"}, Makes: ids{"side": "path"},
		Changes: "git.branch.list worktree.list"},
	{Name: "workspace.new", Args: Args{"name": "Kept", "projects": []string{"$project"}},
		Changes: "workspace.list"},
	{Name: "project.remove", User: true, Args: Args{"project": "$project"}, Shows: []string{"undo.list has Removed project", "undo.list lacks hunter2"},
		Changes: "action.list action.runs git.branch.list project.list undo.list workspace.list worktree.list"},
	{Name: "undo.run", Args: Args{"undo": "$undo"}, Before: steps{onDisk("side"), read("undo", "undo.list", "items.undoId")},
		Shows:   []string{`project.list {"project":"$project"} has "name":"app"`, `action.list {"project":"$project"} has Deploy`, `workspace.list has Kept`},
		Changes: "action.list action.runs git.branch.list project.list undo.list workspace.list worktree.list"},
}

// onDisk holds that the folder of id is there.
func onDisk(id string) step {
	return func(t *testing.T, w *world) {
		t.Helper()
		if _, err := os.Stat(w.ids[id]); err != nil {
			t.Fatalf("%s is not on disk: %v", id, err)
		}
	}
}

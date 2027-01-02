package daemontest

import (
	"os"
	"path/filepath"
	"testing"
)

// movedFolder is a project whose folder the user moved, with a thread in it: project.locate
// points both at the new folder.
var movedFolder = []Action{
	{Name: "project.add", Args: Args{"path": "$app"}, Makes: ids{"project": "id"}, Before: steps{repo("app")},
		Changes: "project.list worktree.list"},
	{Name: "thread.new", Args: Args{"project": "$project", "prompt": "Hello", "name": "In the folder"}, Before: steps{claude("text-table.jsonl")},
		Makes: ids{"thread": "thread.id"}, Until: []string{finished},
		Changes: "thread.list", Later: "thread.list"},
	{Name: "project.locate", User: true, Args: Args{"project": "$project", "path": "$moved"}, Meanwhile: steps{moveFolder("app", "moved")},
		Changes: "project.list thread.list thread.read worktree.list", Later: "thread.read"},
}

// moveFolder moves the folder from to to, as the user does in Finder, and names it to.
func moveFolder(from, to string) step {
	return func(t *testing.T, w *world) {
		t.Helper()
		if err := os.Rename(filepath.Join(w.Root, from), filepath.Join(w.Root, to)); err != nil {
			t.Fatal(err)
		}
		w.ids[to] = w.Root + "/" + to
	}
}

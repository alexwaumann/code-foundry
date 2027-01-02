package daemontest

import (
	"encoding/json"
	"os"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// The worktree of an archive that may still be undone is kept from the cleanup after its
// project was located at the folder it moved to, as before: the hold reads the thread, which
// follows the folder, and the archive it keeps is the same.
func TestAnArchiveKeepsItsWorktreeAcrossAMove(t *testing.T) {
	d := Start(t, nil)
	w := &world{Daemon: d, t: t, ids: map[string]string{"Root": d.Root}}
	repo("app")(t, w)
	claude("text-table.jsonl")(t, w)
	var added struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal([]byte(d.command(t, true, "project.add", map[string]any{"path": w.ids["app"]})), &added); err != nil {
		t.Fatal(err)
	}
	var made struct {
		Thread struct {
			ID           string `json:"id"`
			WorktreePath string `json:"worktreePath"`
		} `json:"thread"`
	}
	if err := json.Unmarshal([]byte(d.command(t, true, "thread.new", map[string]any{"project": added.ID, "prompt": "Hello", "name": "Kept", "new-worktree": true})), &made); err != nil {
		t.Fatal(err)
	}
	wt := made.Thread.WorktreePath
	if wt == "" || strings.HasPrefix(wt, w.ids["app"]+"/") {
		t.Fatalf("the thread's worktree is %q; want one of the app's own, outside the folder", wt)
	}
	// Its work is in origin's main, so that a cleanup would remove it.
	d.Write(t, strings.TrimPrefix(wt, d.Root+"/")+"/b.txt", "two\n", 0o600)
	d.Git(t, strings.TrimPrefix(wt, d.Root+"/"), "add", ".")
	d.Git(t, strings.TrimPrefix(wt, d.Root+"/"), "commit", "-qm", "two")
	d.Git(t, strings.TrimPrefix(wt, d.Root+"/"), "push", "-q", d.Root+"/app.git", "HEAD:main")
	d.command(t, true, "thread.archive", map[string]any{"thread": made.Thread.ID})

	kept := func(when string) {
		t.Helper()
		// The cleanup runs, as the user confirms it.
		res, err := d.Command.Invoke(t.Context(), connect.NewRequest(&v1.InvokeCommandRequest{
			Name: "worktree.cleanup", Context: &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_CLI}, Yes: true, Confirmed: true, Args: map[string]string{"project": added.ID},
		}))
		if err != nil {
			t.Fatal(err)
		}
		if msg := res.Msg.GetMessage(); strings.Contains(msg, "Removed") || !strings.Contains(msg, "so the archive can be undone") {
			t.Errorf("%s: the cleanup says %q; want the worktree kept for the archive", when, msg)
		}
		if _, err := os.Stat(wt); err != nil {
			t.Errorf("%s: the worktree: %v", when, err)
		}
	}
	kept("before the move")
	moveFolder("app", "moved")(t, w)
	d.command(t, true, "project.locate", map[string]any{"project": added.ID, "path": w.ids["moved"]})
	kept("after the move")
}

// A moved project's id is never another folder's: after the project is removed, another
// repository added at the folder it left is a new project, without its threads, and its own
// folder added again brings the id back, with its threads.
func TestARemovedMovedProjectKeepsItsID(t *testing.T) {
	d := Start(t, nil)
	w := &world{Daemon: d, t: t, ids: map[string]string{"Root": d.Root}}
	repo("app")(t, w)
	claude("text-table.jsonl")(t, w)
	add := func(path string) string {
		t.Helper()
		var p struct {
			ID string `json:"id"`
		}
		if err := json.Unmarshal([]byte(d.command(t, true, "project.add", map[string]any{"path": path})), &p); err != nil {
			t.Fatal(err)
		}
		return p.ID
	}
	threadsOf := func(project string) string {
		t.Helper()
		return d.command(t, true, "thread.list", map[string]any{"project": project, "archived": "include"})
	}
	id := add(w.ids["app"])
	d.command(t, true, "thread.new", map[string]any{"project": id, "prompt": "Hello", "name": "Before the move"})
	moveFolder("app", "moved")(t, w)
	d.command(t, true, "project.locate", map[string]any{"project": id, "path": w.ids["moved"]})
	d.command(t, true, "project.remove", map[string]any{"project": id})

	// Another repository where the project was.
	d.Write(t, "app/c.txt", "other\n", 0o600)
	d.Git(t, "app", "init", "-q")
	d.Git(t, "app", "add", ".")
	d.Git(t, "app", "commit", "-qm", "other")
	other := add(w.ids["app"])
	if other == id {
		t.Fatalf("a repository added at the folder the project left got its id %s", id)
	}
	if got := threadsOf(other); strings.Contains(got, "Before the move") {
		t.Errorf("the new project at the old folder lists the removed project's thread: %s", got)
	}
	if again := add(w.ids["moved"]); again != id {
		t.Errorf("the project's own folder added again is %s; want its id %s back", again, id)
	}
	if got := threadsOf(id); !strings.Contains(got, "Before the move") {
		t.Errorf("the project added again lists %s; want its thread back", got)
	}
}

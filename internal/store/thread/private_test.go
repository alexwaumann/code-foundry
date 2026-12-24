package thread

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

// A sandboxed thread's Claude starts with the app's private files, the other threads' output
// and a resident's own files kept from it, and its own output and the rest of the home left to
// it. One whose Claude, or the last one in its project, said it is not sandboxed starts as
// before.
func TestPrivateSettings(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	out := filepath.Join(home, "output")
	e := newEnv(t, func(o *Options) {
		o.Private = []string{filepath.Join(home, "daemon.token"), filepath.Join(home, "db.sqlite*")}
		o.Output = out
		o.Kept, o.SandboxSaid = []string{filepath.Join(home, "daemon.stopped")}, filepath.Join(home, "sandbox-said.json")
	})
	s := e.stopped("worker")
	other := e.stopped("other")
	ember := e.stopped("ember")
	emberHome := filepath.Join(home, "residents", "ember")
	e.m.mu.Lock()
	e.m.recs[ember.ID].s.Kind, e.m.recs[ember.ID].s.WorktreePath = KindResident, emberHome
	e.m.mu.Unlock()
	for _, id := range []string{s.ID, other.ID} {
		if err := os.MkdirAll(filepath.Join(out, id), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	emberTranscripts := e.paths.projectDir(emberHome)

	settings := func(s Thread) (c claudeSettings, ok bool) {
		t.Helper()
		v := e.m.privateSettings(s)
		if v == "" {
			return c, false
		}
		if err := json.Unmarshal([]byte(v), &c); err != nil {
			t.Fatalf("settings %q: %v", v, err)
		}
		return c, true
	}
	got, ok := settings(s)
	if !ok {
		t.Fatal("no settings for a sandboxed thread")
	}
	rule := func(p string) string { return "Read(/" + p + ")" }
	edit := func(p string) string { return "Edit(/" + p + ")" }
	for _, want := range []string{
		rule(filepath.Join(home, "daemon.token")), rule(filepath.Join(home, "db.sqlite*")),
		rule(filepath.Join(out, other.ID, "**")),
		rule(filepath.Join(emberHome, "**")), rule(filepath.Join(emberTranscripts, "**")),
		edit(filepath.Join(home, "daemon.token")), edit(filepath.Join(home, "db.sqlite*")),
		edit(filepath.Join(home, "daemon.stopped")), edit(filepath.Join(home, "sandbox-said.json")),
	} {
		if !slices.Contains(got.Permissions.Deny, want) {
			t.Errorf("deny %q lacks %q", got.Permissions.Deny, want)
		}
	}
	for _, r := range got.Permissions.Deny {
		if r == rule(filepath.Join(out, s.ID, "**")) || r == rule(home) || r == rule(filepath.Join(home, "daemon.stopped")) {
			t.Errorf("deny %q keeps its own", r)
		}
	}
	if fs := got.Sandbox.Filesystem; !slices.Equal(fs.DenyRead, []string{realPath(out)}) || !slices.Equal(fs.AllowRead, []string{realPath(filepath.Join(out, s.ID))}) {
		t.Errorf("sandbox filesystem %+v", fs)
	}

	// The resident reads its own home and transcripts.
	if got, _ := settings(ember); slices.Contains(got.Permissions.Deny, rule(filepath.Join(emberHome, "**"))) {
		t.Errorf("the resident is kept from its own home: %q", got.Permissions.Deny)
	}

	// Once its Claude said it is not sandboxed, the next spawn is as before, and so is one of
	// another thread of its project that has not said.
	e.m.noteSandbox(s.ID, false)
	if v := e.m.privateSettings(s); v != "" {
		t.Errorf("not sandboxed, settings %q", v)
	}
	if v := e.m.privateSettings(other); v != "" {
		t.Errorf("in a project whose Claude is not sandboxed, settings %q", v)
	}
	// Its own word comes first.
	e.m.noteSandbox(other.ID, true)
	if _, ok := settings(other); !ok {
		t.Error("no settings for a thread whose Claude said it is sandboxed")
	}

	// They reach Claude.
	e2 := newEnv(t, func(o *Options) { o.Private = []string{filepath.Join(home, "daemon.token")} })
	e2.connected(CreateOptions{Name: "fresh"})
	if v := argOf(e2.argvOf(), "--settings"); v == "" {
		t.Errorf("argv %q has no --settings", e2.argvOf())
	}
}

// What Claude said of its sandbox is kept for the first spawn after a restart: in its project,
// and by the last answer in another. A file that cannot be read keeps nothing.
func TestSandboxSaidIsKept(t *testing.T) {
	t.Parallel()
	file := filepath.Join(t.TempDir(), "sandbox-said.json")
	opts := func(o *Options) { o.Private, o.SandboxSaid = []string{"/x/daemon.token"}, file }
	e := newEnv(t, opts)
	s := e.stopped("worker")
	e.m.noteSandbox(s.ID, false)
	if k := loadSandboxSaid(file, e.m.log); k.Projects[s.ProjectID] || k.Last == nil || *k.Last {
		t.Fatalf("kept %+v", k)
	}

	restarted := newEnv(t, opts)
	if v := restarted.m.privateSettings(Thread{ID: "s-000000000001", ProjectID: s.ProjectID}); v != "" {
		t.Errorf("in its project after a restart, settings %q", v)
	}
	if v := restarted.m.privateSettings(Thread{ID: "s-000000000002", ProjectID: "elsewhere"}); v != "" {
		t.Errorf("in another project after a restart, settings %q", v)
	}

	if err := os.WriteFile(file, []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	if v := newEnv(t, opts).m.privateSettings(Thread{ID: "s-000000000001", ProjectID: s.ProjectID}); v == "" {
		t.Error("with a file that cannot be read, no settings")
	}
}

package thread

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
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
		o.Kept = []string{filepath.Join(home, "daemon.stopped"), filepath.Join(home, "settings.toml*"),
			filepath.Join(home, "plugins"), filepath.Join(home, "tmp"), filepath.Join(home, "residents")}
		o.SandboxSaid = filepath.Join(home, "sandbox-said.json")
	})
	s := e.stopped("worker")
	other := e.stopped("other")
	ember := e.stopped("ember")
	emberHome := filepath.Join(home, "residents", "ember")
	e.m.mu.Lock()
	e.m.recs[ember.ID].s.Kind, e.m.recs[ember.ID].s.WorktreePath = KindResident, emberHome
	e.m.mu.Unlock()
	for _, d := range []string{filepath.Join(out, s.ID), filepath.Join(out, other.ID), filepath.Join(home, "tmp", s.ID),
		filepath.Join(home, "tmp", other.ID), emberHome, filepath.Join(home, "residents", "other")} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	// What each was given in the home: its own TMPDIR; the resident, its home.
	own := map[string][]string{s.ID: {filepath.Join(home, "tmp", s.ID)}, ember.ID: {emberHome}}
	emberTranscripts := e.paths.projectDir(emberHome)

	settings := func(s Thread) (c claudeSettings, ok bool) {
		t.Helper()
		v := e.m.privateSettings(s, own[s.ID])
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
		// The home, but what it was given there.
		edit(filepath.Join(home, "settings.toml*")), edit(filepath.Join(home, "plugins", "**")),
		edit(filepath.Join(home, "tmp", other.ID, "**")), edit(filepath.Join(home, "residents", "**")),
	} {
		if !slices.Contains(got.Permissions.Deny, want) {
			t.Errorf("deny %q lacks %q", got.Permissions.Deny, want)
		}
	}
	for _, r := range got.Permissions.Deny {
		if r == rule(filepath.Join(out, s.ID, "**")) || r == rule(home) || r == rule(filepath.Join(home, "daemon.stopped")) ||
			r == edit(filepath.Join(home, "tmp", "**")) || r == edit(filepath.Join(home, "tmp", s.ID, "**")) {
			t.Errorf("deny %q keeps its own", r)
		}
	}
	if fs := got.Sandbox.Filesystem; !slices.Equal(fs.DenyRead, []string{realPath(out)}) || !slices.Equal(fs.AllowRead, []string{realPath(filepath.Join(out, s.ID))}) {
		t.Errorf("sandbox filesystem %+v", fs)
	}

	// The resident reads and writes its own home and transcripts, and writes no other's.
	got, _ = settings(ember)
	for _, r := range []string{rule(filepath.Join(emberHome, "**")), edit(filepath.Join(emberHome, "**")), edit(filepath.Join(home, "residents", "**"))} {
		if slices.Contains(got.Permissions.Deny, r) {
			t.Errorf("the resident is kept from its own home by %q", r)
		}
	}
	if r := edit(filepath.Join(home, "residents", "other", "**")); !slices.Contains(got.Permissions.Deny, r) {
		t.Errorf("deny %q lacks %q", got.Permissions.Deny, r)
	}

	// Once its Claude said it is not sandboxed, the next spawn is as before, and so is one of
	// another thread of its project that has not said.
	e.m.noteSandbox(s.ID, false)
	if v := e.m.privateSettings(s, nil); v != "" {
		t.Errorf("not sandboxed, settings %q", v)
	}
	if v := e.m.privateSettings(other, nil); v != "" {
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
	if v := restarted.m.privateSettings(Thread{ID: "s-000000000001", ProjectID: s.ProjectID}, nil); v != "" {
		t.Errorf("in its project after a restart, settings %q", v)
	}
	if v := restarted.m.privateSettings(Thread{ID: "s-000000000002", ProjectID: "elsewhere"}, nil); v != "" {
		t.Errorf("in another project after a restart, settings %q", v)
	}

	if err := os.WriteFile(file, []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	if v := newEnv(t, opts).m.privateSettings(Thread{ID: "s-000000000001", ProjectID: s.ProjectID}, nil); v == "" {
		t.Error("with a file that cannot be read, no settings")
	}
}

// A folder of a thread's own in the home is open to it, and its neighbours are not; a folder of
// its own that holds the home (a cwd of ~) opens none of it.
func TestKeptPatterns(t *testing.T) {
	home := t.TempDir()
	themes, plugins := filepath.Join(home, "themes"), filepath.Join(home, "plugin-data")
	for _, d := range []string{themes, filepath.Join(plugins, "mine"), filepath.Join(plugins, "theirs")} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	all := func(k string) []string { return []string{k, filepath.Join(k, "**")} }
	for _, tc := range []struct {
		name string
		k    string
		own  []string
		want []string
	}{
		{"none of its own", themes, nil, all(themes)},
		{"given the folder", themes, []string{themes}, nil},
		{"its cwd holds the home", themes, []string{filepath.Dir(home)}, all(themes)},
		{"one in it", plugins, []string{filepath.Join(plugins, "mine")}, all(filepath.Join(plugins, "theirs"))},
		{"deeper in it", plugins, []string{filepath.Join(plugins, "mine", "x")}, all(filepath.Join(plugins, "theirs"))},
		{"files by a pattern", filepath.Join(home, "settings.toml*"), []string{home}, []string{filepath.Join(home, "settings.toml*")}},
	} {
		if got := keptPatterns(tc.k, tc.own); !slices.Equal(got, tc.want) {
			t.Errorf("%s: %q, want %q", tc.name, got, tc.want)
		}
	}
}

// A thread that a sandboxed thread starts is sandboxed whatever its project's Claude said: its
// settings turn the sandbox on, and so do those of the threads that it starts, after a restart
// too. What its own Claude says is not its project's. One that a thread out of the sandbox, or
// the user, starts goes by its project as before.
func TestStartedBySandboxedThread(t *testing.T) {
	t.Parallel()
	file := filepath.Join(t.TempDir(), "sandbox-said.json")
	opts := func(o *Options) { o.Private, o.SandboxSaid = []string{"/x/daemon.token"}, file }
	e := newEnv(t, opts)
	lead, free := e.stopped("lead"), e.stopped("free")
	e.m.noteSandbox(lead.ID, true)
	e.m.noteSandbox(free.ID, false) // the last word in the project: out of the sandbox
	enabled := func(s Thread) bool {
		t.Helper()
		var c claudeSettings
		if v := e.m.privateSettings(s, nil); v == "" {
			return false
		} else if err := json.Unmarshal([]byte(v), &c); err != nil {
			t.Fatalf("settings %q: %v", v, err)
		}
		return c.Sandbox.Enabled
	}

	child := e.connected(CreateOptions{Name: "child", StartedBy: lead.ID})
	if v := argOf(e.spec(child.ID).Argv, "--settings"); !child.Sandboxed || !strings.Contains(v, `"enabled":true`) {
		t.Errorf("a sandboxed thread's child: sandboxed %v, --settings %q", child.Sandboxed, v)
	}
	e.m.noteSandbox(child.ID, true)
	if k := loadSandboxSaid(file, e.m.log); k.Projects[child.ProjectID] || k.Last == nil || *k.Last {
		t.Errorf("the child's word was kept as its project's: %+v", k)
	}
	grandchild := e.create(CreateOptions{Name: "grandchild", StartedBy: child.ID})
	if !grandchild.Sandboxed || !enabled(grandchild) {
		t.Errorf("its child: sandboxed %v", grandchild.Sandboxed)
	}
	for _, by := range []string{free.ID, ""} {
		if s := e.create(CreateOptions{Name: "by " + by, StartedBy: by}); s.Sandboxed || enabled(s) {
			t.Errorf("started by %q: sandboxed", by)
		}
	}

	e.restart(opts)
	if got, err := e.m.Get(e.ctx(), grandchild.ID); err != nil || !got.Sandboxed || !enabled(got) {
		t.Errorf("after a restart: %+v, %v", got.Sandboxed, err)
	}
}

// The fork of a sandboxed thread's child is sandboxed, and so is one that a sandboxed thread
// makes of a thread out of the sandbox; the user's fork of that one is not.
func TestForkStartedBySandboxedThread(t *testing.T) {
	t.Parallel()
	e := newEnv(t, func(o *Options) { o.Private = []string{"/x/daemon.token"} })
	lead := e.stopped("lead")
	forkable := func(o CreateOptions) Thread {
		t.Helper()
		s := e.connected(o)
		cid := argOf(e.spec(s.ID).Argv, "--session-id")
		e.writeTranscript(cid, userLine("hi"))
		e.waitFor(s.ID, "discovered", func(s Thread) bool { return s.ClaudeSessionID == cid })
		if err := e.m.Close(e.ctx(), s.ID); err != nil {
			t.Fatal(err)
		}
		return e.waitFor(s.ID, "stopped", func(s Thread) bool { return s.State == StateDisconnected })
	}
	child, free := forkable(CreateOptions{Name: "child", StartedBy: lead.ID}), forkable(CreateOptions{Name: "free"})
	e.m.noteSandbox(lead.ID, true)
	e.m.noteSandbox(free.ID, false)
	for _, tc := range []struct {
		name   string
		of, by string
		want   bool
	}{
		{"the user's of the child", child.ID, "", true},
		{"a sandboxed thread's of one out of it", free.ID, lead.ID, true},
		{"its own", free.ID, free.ID, false},
		{"the user's of one out of it", free.ID, "", false},
	} {
		f, err := e.m.Fork(e.ctx(), tc.of, ForkOptions{StartedBy: tc.by})
		if err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		if f.Sandboxed != tc.want {
			t.Errorf("%s: sandboxed %v, want %v", tc.name, f.Sandboxed, tc.want)
		}
	}
}

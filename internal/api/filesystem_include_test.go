package api

import (
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// includeHome is a home with a git project "proj" whose ignored files are .env,
// notes/todo.md (notes/ is ignored as a whole) and node_modules/x/.env, a project without
// git, and a Filesystem whose setting patterns are *all.
func includeHome(t *testing.T, all *[]string) (*projectList, *Filesystem) {
	t.Helper()
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(base, "home")
	files := map[string]string{
		"proj/.gitignore":          ".env*\nnotes/\nnode_modules/\n",
		"proj/src/app.ts":          "x",
		"proj/.env":                "x",
		"proj/notes/todo.md":       "x",
		"proj/node_modules/x/.env": "x",
		"plain/.env":               "x",
	}
	for p, s := range files {
		full := filepath.Join(root, p)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(s), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	proj := filepath.Join(root, "proj")
	for _, args := range [][]string{
		{"init", "-q"}, {"add", "."},
		{"-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init"},
	} {
		cmd := exec.Command("git", append([]string{"-C", proj}, args...)...)
		cmd.Env = append(os.Environ(), "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	fake := &projectList{}
	fake.Put(project.Project{ID: "p", Name: "proj", Path: proj, Git: true, Worktrees: []project.Worktree{{ProjectID: "p", Path: proj, IsMain: true}}})
	plain := filepath.Join(root, "plain")
	fake.Put(project.Project{ID: "n", Name: "plain", Path: plain, Worktrees: []project.Worktree{{ProjectID: "n", Path: plain, IsMain: true}}})
	return fake, NewFilesystem(root, fake, testGrants(root)).WithIncludeIgnored(func() []string { return *all })
}

// A search of the app's sources (file.match's) lists the ignored files the setting's and the
// project's patterns include, marked ignored, and the same for one source or several.
func TestSearchIncludesIgnored(t *testing.T) {
	all := []string{".env*"}
	fake, h := includeHome(t, &all)
	type hit struct {
		path    string
		ignored bool
	}
	type request struct {
		projects  []string
		query     string
		filesOnly bool
	}
	search := func(req request) []hit {
		t.Helper()
		var srcs []fsx.Source
		for _, id := range req.projects {
			src, err := h.Source(id, "")
			if err != nil {
				t.Fatal(err)
			}
			srcs = append(srcs, src)
		}
		matches, _, _, err := h.Index().SearchSources(t.Context(), srcs, req.query, 0, req.filesOnly)
		if err != nil {
			t.Fatal(err)
		}
		var out []hit
		for _, m := range matches {
			out = append(out, hit{m.Path, m.Ignored})
		}
		slices.SortFunc(out, func(a, b hit) int {
			if a.path < b.path {
				return -1
			}
			return 1
		})
		return out
	}
	files := request{projects: []string{"p"}, filesOnly: true}
	if got, want := search(files), []hit{{".env", true}, {".gitignore", false}, {"src/app.ts", false}}; !slices.Equal(got, want) {
		t.Errorf("setting only: %v, want %v", got, want)
	}
	p, _ := fake.Snapshot().Project("p")
	p.IncludeIgnored = []string{"notes/"}
	fake.Put(p)
	want := []hit{{".env", true}, {".gitignore", false}, {"notes/todo.md", true}, {"src/app.ts", false}}
	if got := search(files); !slices.Equal(got, want) {
		t.Errorf("with the project's: %v, want %v", got, want)
	}
	if got := search(request{projects: []string{"p", "n"}, filesOnly: true}); !slices.Contains(got, hit{"notes/todo.md", true}) || !slices.Contains(got, hit{".env", false}) {
		t.Errorf("two sources (plain's .env is no ignored file): %v", got)
	}
	if got := search(request{projects: []string{"p"}, query: "notes"}); !slices.Contains(got, hit{"notes", true}) {
		t.Errorf("an included file's folder is listed and marked: %v", got)
	}
	all = nil
	if got, want := search(files), []hit{{".gitignore", false}, {"notes/todo.md", true}, {"src/app.ts", false}}; !slices.Equal(got, want) {
		t.Errorf("setting cleared: %v, want %v", got, want)
	}
}

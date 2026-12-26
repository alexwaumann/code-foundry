package pageop_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/preview"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A home folder that is a project gives a page none of what file.read refuses, of no side and
// under no other name, and says only how many files there were.
func TestGitReadsRefuseWhatFileReadDoes(t *testing.T) {
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	r := repository{base: home, repo: home}
	put := func(rel, text string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(filepath.Join(home, rel)), 0o700); err != nil {
			t.Fatal(err)
		}
		r.write(t, rel, text)
	}
	r.git(t, "init", "-q", "-b", "main")
	put(".ssh/config", "SECRET 1\n")
	put(".ssh/moved", "SECRET moved, long enough to be found again as a rename\n")
	put(".netrc", "SECRET 1\n")
	put(".zshrc", "plain 1\n")
	r.git(t, "add", ".")
	r.git(t, "commit", "-q", "-m", "one")
	put(".ssh/config", "SECRET 2\nSECRET 2\n")
	r.git(t, "add", ".")
	put(".ssh/config", "SECRET 3\nSECRET 3\nSECRET 3\n")
	r.git(t, "mv", ".ssh/moved", "moved")
	put(".ssh/id_new", "SECRET new\n")
	put(".aws/credentials", "SECRET\n")
	put(".code-foundry/daemon.token", "SECRET\n")
	put(".zshrc", "plain 2\nplain 2\n")
	put("notes.txt", "plain\n")
	if err := os.Link(filepath.Join(home, ".ssh/id_new"), filepath.Join(home, "hard")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(".ssh/id_new", filepath.Join(home, "link")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(".ssh", filepath.Join(home, "dir")); err != nil {
		t.Fatal(err)
	}

	d := deps()
	d.Files = preview.PageFiles(home, paths.New(filepath.Join(home, ".code-foundry")), nil)
	store, err := project.Start(t.Context(), project.Options{DB: dbtest.Open(t), Bus: d.Bus, WorktreeRoot: filepath.Join(home, ".code-foundry", "worktrees"),
		AllowedRoot: home, FetchInterval: -1, PollInterval: -1})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	p, err := store.Register(t.Context(), home)
	if err != nil {
		t.Fatal(err)
	}
	d.Git = store
	r.m, r.store, r.id = manager(t, d), store, p.ID

	sides := []string{`"working"`, `"staged"`, `"HEAD"`, `"merge-base"`, `"empty"`}
	for _, file := range []string{".ssh/config", ".SSH/config", ".netrc", ".aws/credentials", ".code-foundry/daemon.token", ".ssh/none", "hard", "link", "dir/config"} {
		path := filepath.Join(home, file)
		want := told(r.m.ReadArtifactResource(t.Context(), "file.read", `{"path":"`+path+`"}`))
		if !strings.HasPrefix(want, "invalid: ") || !strings.Contains(want, "keys and Code Foundry's own data may not be read") {
			t.Fatalf("file.read of %s: %s", file, want)
		}
		for _, side := range sides {
			if got := r.ask(t, "diff.file", `,"path":"`+file+`","side":`+side); got != want {
				t.Errorf("%s of %s: %s, want %s", file, side, got, want)
			}
		}
		if got := r.ask(t, "diff.get", `,"paths":["notes.txt","`+file+`"]`); got != want {
			t.Errorf("comparing only %s: %s, want %s", file, got, want)
		}
	}
	for _, side := range sides[:4] {
		if got := r.ask(t, "diff.file", `,"path":".zshrc","side":`+side); !strings.Contains(got, `"text":"plain `) {
			t.Errorf(".zshrc of %s: %s", side, got)
		}
	}

	for _, tc := range []struct {
		base, head, files string
		refused, added    int
	}{
		// .ssh/config, moved (from .ssh), .ssh/id_new, .aws, the token, hard, link and dir.
		{sides[2], sides[0], ".zshrc notes.txt", 8, 3},
		{sides[2], sides[1], "", 2, 0},
		{sides[1], sides[0], ".zshrc notes.txt", 7, 3},
		{sides[4], sides[2], ".zshrc", 3, 1},
	} {
		got := r.ask(t, "diff.get", `,"base":`+tc.base+`,"head":`+tc.head)
		var v pageapi.Differences
		if err := json.Unmarshal([]byte(got), &v); err != nil {
			t.Fatalf("%s: %v", got, err)
		}
		var files []string
		for _, f := range v.Items {
			files = append(files, f.Path)
		}
		if strings.Join(files, " ") != tc.files || v.RefusedFiles != tc.refused || v.Totals.Files != len(files) || v.Totals.Added != tc.added || v.SkippedNames != 0 {
			t.Errorf("%s to %s: %q, %d refused, totals %+v", tc.base, tc.head, files, v.RefusedFiles, v.Totals)
		}
		named := withoutEtags(t, got)
		for _, name := range []string{"ssh", "netrc", "aws", "token", "hard", "link", "moved"} {
			if strings.Contains(named, name) {
				t.Errorf("%s to %s names %s: %s", tc.base, tc.head, name, got)
			}
		}
	}
	if got := r.ask(t, "diff.get", `,"paths":["."]`); !strings.Contains(got, `"refusedFiles":`) {
		t.Errorf("the whole checkout by its name: %s", got)
	}
}

// withoutEtags is the JSON text got with every etag blanked: an etag is a random-looking word that
// may spell a refused file's name by chance, and the names are sought in everything else.
func withoutEtags(t *testing.T, got string) string {
	t.Helper()
	var v any
	if err := json.Unmarshal([]byte(got), &v); err != nil {
		t.Fatalf("%s: %v", got, err)
	}
	var blank func(any)
	blank = func(v any) {
		switch v := v.(type) {
		case map[string]any:
			for k, x := range v {
				if strings.HasSuffix(strings.ToLower(k), "etag") {
					v[k] = ""
				} else {
					blank(x)
				}
			}
		case []any:
			for _, x := range v {
				blank(x)
			}
		}
	}
	blank(v)
	out, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}

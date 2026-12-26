package pageop_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// oneCheckout is project p with the checkout /p.
func oneCheckout(t *testing.T) (pageop.Deps, *projecttest.GitStatuses) {
	t.Helper()
	d := deps()
	git := projecttest.NewGitStatuses(d.Bus)
	d.Git = git
	git.Set("p", project.GitStatus{State: project.GitCurrent, Checkouts: []project.Checkout{{Path: "/p", State: project.GitCurrent}}})
	return d, git
}

// with is the arguments for that checkout and more members.
func with(more string) string { return `{"project":"p","worktree":"/p"` + more + `}` }

func TestDiffGetArguments(t *testing.T) {
	d, git := oneCheckout(t)
	var got project.CompareRequest
	git.OnCompare = func(_ context.Context, req project.CompareRequest) (project.WorktreeCompare, error) {
		got = req
		return project.WorktreeCompare{}, nil
	}
	m := manager(t, d)
	mergeBase, disk := project.DiffSource{Kind: project.SourceMergeBase}, project.DiffSource{Kind: project.SourceWorkingTree}
	for args, want := range map[string]project.CompareRequest{
		"": {Base: mergeBase, Head: disk},
		`,"base":"index","head":"staged"`: {
			Base: project.DiffSource{Kind: project.SourceRef, Ref: "index"}, Head: project.DiffSource{Kind: project.SourceStaged}},
		`,"base":"empty","head":"merge-base","paths":["b","a","b"]`: {
			Base: project.DiffSource{Kind: project.SourceRef, Ref: project.EmptyTree}, Head: mergeBase, Paths: []string{"a", "b"}},
	} {
		want.ProjectID, want.Path = "p", "/p"
		if res := m.ReadArtifactResource(t.Context(), "diff.get", with(args)); res.Err != nil || fmt.Sprint(got) != fmt.Sprint(want) {
			t.Errorf("%s asks for %+v (%v)", args, got, res.Err)
		}
	}
	for args, want := range map[string]string{
		with(`,"base":{"kind":"index"}`):                          `invalid diff.get argument "base"`,
		with(`,"head":"staged","sha":"a"`):                        `diff.get does not accept "sha"`,
		with(`,"paths":[]`):                                       `paths is empty`,
		with(`,"paths":["a",1]`):                                  `invalid diff.get argument "paths`,
		with(`,"after":"x"`):                                      `after is not the next of an earlier page`,
		`{"project":"p","worktree":""}`:                           `expected a project's id and the path of one of its checkouts`,
		`{"project":"p","worktree":"/p","repo":"o/r","number":1}`: `not both`,
		`{"repo":"o/r","number":1,"head":"main"}`:                 `a pull request's head is the full SHA of its commit`,
		`{"repo":"o/r","number":1,"head":"` + strings.Repeat("a", 40) + `","paths":["a"]}`: `paths is of a checkout`,
	} {
		if got := told(m.ReadArtifactResource(t.Context(), "diff.get", args)); !strings.HasPrefix(got, "invalid: ") || !strings.Contains(got, want) {
			t.Errorf("%s: %q, want %q", args, got, want)
		}
	}
}

func TestDiffGetResult(t *testing.T) {
	d, git := oneCheckout(t)
	m := manager(t, d)
	const base = "1111111111111111111111111111111111111111"
	git.OnCompare = func(context.Context, project.CompareRequest) (project.WorktreeCompare, error) {
		return project.WorktreeCompare{
			TotalFiles: 3, TotalAdded: 4, TotalDeleted: 1, SkippedNames: 2, UnmatchedPaths: []string{"z"},
			Base: project.ResolvedSource{Kind: project.SourceMergeBase, SHA: base}, BaseRef: "origin/main", MergeBase: base,
			Files: []project.CompareChange{
				{Path: "b", OldPath: "a", Status: "R", Added: 1, Deleted: 1, BaseMode: "100644", HeadMode: "100755", BaseRevision: "1", HeadRevision: "2"},
				{Path: "lib", Status: "A", Submodule: true, HeadRevision: "3"},
				{Path: "new", Status: "?", Added: 3, Binary: true, HeadRevision: "4"},
			},
		}, nil
	}
	res := m.ReadArtifactResource(t.Context(), "diff.get", with(""))
	want := `{"base":{"kind":"merge-base","ref":"origin/main","commit":"` + base + `"},"head":{"kind":"working-tree"},"items":[` +
		`{"path":"b","oldPath":"a","status":"renamed","added":1,"deleted":1,"binary":false,"submodule":false,"baseMode":"100644","headMode":"100755","baseEtag":"1","headEtag":"2"},` +
		`{"path":"lib","status":"added","added":0,"deleted":0,"binary":false,"submodule":true,"baseEtag":"none","headEtag":"3"},` +
		`{"path":"new","status":"untracked","added":3,"deleted":0,"binary":true,"submodule":false,"baseEtag":"none","headEtag":"4"}],"more":false,` +
		`"totals":{"files":3,"added":4,"deleted":1},"skippedNames":2,"refusedFiles":0,"unmatchedPaths":["z"],"etag":"0"}`
	if got := told(res); got != want {
		t.Errorf("got  %s\nwant %s", got, want)
	}
	if err := plugintest.CheckResult(pageapi.DiffGet.Operation, res.Data, false); err != nil {
		t.Error(err)
	}
	for _, tc := range []struct {
		err  error
		want string
	}{
		{fmt.Errorf("%w: nope does not name a commit in this checkout", project.ErrNotFound), "not-found: nope does not name a commit in this checkout"},
		{fmt.Errorf("%w: ref \"-x\" cannot start with -", project.ErrInvalidArgument), `invalid: ref "-x" cannot start with -`},
		{project.ErrObjectsMissing, "failed: " + project.ErrObjectsMissing.Error()},
		{fmt.Errorf("git -C /secret diff: exit 128"), "failed: Git failed comparing this checkout"},
	} {
		git.OnCompare = func(context.Context, project.CompareRequest) (project.WorktreeCompare, error) {
			return project.WorktreeCompare{}, tc.err
		}
		if got := told(m.ReadArtifactResource(t.Context(), "diff.get", with(""))); got != tc.want {
			t.Errorf("%v: the page is told %q, want %q", tc.err, got, tc.want)
		}
	}
	for args, want := range map[string]string{
		`{"project":"q","worktree":"/p"}`: `not-found: no project with the id "q"`,
		`{"project":"p","worktree":"/"}`:  `not-found: the project has no checkout at "/"`,
	} {
		if got := told(m.ReadArtifactResource(t.Context(), "diff.get", args)); got != want {
			t.Errorf("%s: %q", args, got)
		}
	}
}

// Two pages that ask for the same comparison at once share it, one that asks after a change
// does not, and one that nobody waits for is stopped. The limit gives a text that says so.
func TestDiffGetIsShared(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d, git := oneCheckout(t)
		var started, stopped atomic.Int32
		git.OnCompare = func(ctx context.Context, _ project.CompareRequest) (project.WorktreeCompare, error) {
			started.Add(1)
			<-ctx.Done()
			stopped.Add(1)
			return project.WorktreeCompare{}, ctx.Err()
		}
		m := manager(t, d)
		ask := func(ctx context.Context, args string) <-chan string {
			out := make(chan string, 1)
			go func() { out <- told(m.ReadArtifactResource(ctx, "diff.get", with(args))) }()
			synctest.Wait()
			return out
		}
		counts := func(when string, wantStarted, wantStopped int32) {
			t.Helper()
			synctest.Wait()
			if started.Load() != wantStarted || stopped.Load() != wantStopped {
				t.Errorf("%s: %d started, %d stopped, want %d and %d", when, started.Load(), stopped.Load(), wantStarted, wantStopped)
			}
		}
		one, leaveOne := context.WithCancel(t.Context())
		two, leaveTwo := context.WithCancel(t.Context())
		first := ask(one, "")
		second := ask(two, `,"base":"merge-base"`) // the default, in full
		counts("the same twice", 1, 0)
		third := ask(t.Context(), `,"base":"staged"`)
		counts("another base", 2, 0)
		git.SetRevision("p", "/p", "1")
		fourth := ask(t.Context(), "")
		counts("after a change", 3, 0)
		leaveOne()
		<-first
		counts("one of two left", 3, 0)
		leaveTwo()
		<-second
		counts("both left", 3, 1)
		for _, late := range []<-chan string{third, fourth} {
			if got := <-late; got != "timeout: Git did not finish comparing this checkout within 15 seconds" {
				t.Errorf("after the limit: %q", got)
			}
		}
		counts("after the limit", 3, 3)
	})
}

// The pages of a long list are one comparison. One that changed meanwhile is never mixed in.
func TestDiffGetPages(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d, git := oneCheckout(t)
		files := make([]project.CompareChange, 4500)
		for i := range files {
			files[i] = project.CompareChange{Path: fmt.Sprintf("%05d", i), Status: "M", HeadRevision: "r"}
		}
		ran := 0
		git.OnCompare = func(context.Context, project.CompareRequest) (project.WorktreeCompare, error) {
			ran++
			return project.WorktreeCompare{TotalFiles: len(files), Files: slices.Clone(files)}, nil
		}
		m := manager(t, d)
		ask := func(after string) (v pageapi.Differences, failed string) {
			t.Helper()
			res := m.ReadArtifactResource(t.Context(), "diff.get", with(`,"after":"`+after+`"`))
			if res.Err != nil {
				return v, told(res)
			}
			if err := json.Unmarshal(res.Data, &v); err != nil {
				t.Fatal(err)
			}
			return v, ""
		}
		all := func(after string) (paths []string) {
			t.Helper()
			for {
				v, failed := ask(after)
				if failed != "" || v.Totals.Files != len(files) {
					t.Fatalf("%s, totals %+v", failed, v.Totals)
				}
				for _, f := range v.Items {
					paths = append(paths, f.Path)
				}
				if v.Next == "" {
					return paths
				}
				after = v.Next
			}
		}
		if got := all(""); len(got) != 4500 || !slices.IsSorted(got) || len(slices.Compact(got)) != 4500 || ran != 1 {
			t.Errorf("%d files from %d comparisons", len(got), ran)
		}
		first, _ := ask("")
		if got := told(m.ReadArtifactResource(t.Context(), "diff.get", with(`,"base":"staged","after":"`+first.Next+`"`))); !strings.HasPrefix(got, "changed: ") {
			t.Errorf("the second page of another comparison: %s", got)
		}
		files[0].HeadRevision = "r2"
		git.SetRevision("p", "/p", "1")
		if v, failed := ask(first.Next); failed != "" || v.Items[0].Path != "02000" {
			t.Errorf("the second page soon after a change: %s", failed)
		}
		time.Sleep(time.Minute)
		if _, failed := ask(first.Next); !strings.HasPrefix(failed, "changed: ") {
			t.Errorf("the second page long after a change: %q", failed)
		}
		first, _ = ask("")
		time.Sleep(time.Minute)
		if v, failed := ask(first.Next); failed != "" || v.Items[0].Path != "02000" {
			t.Errorf("the second page long after, without a change: %s", failed)
		}
		for i := range files {
			files[i].Path = strings.Repeat("long/", 200) + files[i].Path
		}
		git.SetRevision("p", "/p", "2")
		if v, failed := ask(""); failed != "" || len(v.Items) == 0 || len(v.Items) > 1100 {
			t.Errorf("long paths: %d on a page, %s", len(v.Items), failed)
		}
		if got := all(""); len(got) != 4500 {
			t.Errorf("long paths: %d in all", len(got))
		}
	})
}

func TestDiffFileResult(t *testing.T) {
	d, git := oneCheckout(t)
	m := manager(t, d)
	const file = `,"side":"staged","path":"a"`
	for _, tc := range []struct {
		name, args string
		v          project.FileVersion
		want       string
	}{
		{"text", "", project.FileVersion{Present: true, Contents: []byte("<é>\n"), Size: 5, Revision: "r"},
			`{"exists":true,"etag":"r","size":5,"binary":false,"submodule":false,"truncated":false,"mime":"text/plain; charset=utf-8","text":"<é>\n"}`},
		{"empty", "", project.FileVersion{Present: true, Revision: "r"},
			`{"exists":true,"etag":"r","size":0,"binary":false,"submodule":false,"truncated":false,"mime":"text/plain; charset=utf-8","text":""}`},
		{"binary", "", project.FileVersion{Present: true, Contents: []byte("a\x00"), Binary: true, Size: 2, Revision: "r"},
			`{"exists":true,"etag":"r","size":2,"binary":true,"submodule":false,"truncated":false,"mime":"application/octet-stream","contents":"YQA="}`},
		{"not UTF-8", "", project.FileVersion{Present: true, Contents: []byte("\xff"), Size: 1, Revision: "r"},
			`{"exists":true,"etag":"r","size":1,"binary":false,"submodule":false,"truncated":false,"mime":"text/plain; charset=utf-8","contents":"/w=="}`},
		{"cut in a character", "", project.FileVersion{Present: true, Contents: []byte("a\xc3"), Truncated: true, Size: 99, Revision: "r"},
			`{"exists":true,"etag":"r","size":99,"binary":false,"submodule":false,"truncated":true,"mime":"text/plain; charset=utf-8","text":"a"}`},
		{"nothing there", `,"etag":"none"`, project.FileVersion{},
			`{"exists":false,"etag":"none","size":0,"binary":false,"submodule":false,"truncated":false}`},
		{"the same revision", `,"etag":"r"`, project.FileVersion{Present: true, Contents: []byte("a"), Size: 1, Revision: "r"},
			`{"exists":true,"etag":"r","size":1,"binary":false,"submodule":false,"truncated":false,"mime":"text/plain; charset=utf-8","text":"a"}`},
		{"another revision", `,"etag":"q"`, project.FileVersion{Present: true, Revision: "r"}, "changed: a has changed since the comparison"},
		{"there by now", `,"etag":"none"`, project.FileVersion{Present: true, Revision: "r"}, "changed: a has changed since the comparison"},
		{"gone by now", `,"etag":"r"`, project.FileVersion{}, "changed: a has changed since the comparison"},
	} {
		git.OnReadSource = func(_ context.Context, req project.SourceFileRequest) (project.FileVersion, error) {
			if req.ProjectID != "p" || req.Path != "/p" || req.Source != (project.DiffSource{Kind: project.SourceStaged}) || req.File != "a" || req.Check == nil {
				t.Errorf("asks for %+v", req)
			}
			return tc.v, nil
		}
		res := m.ReadArtifactResource(t.Context(), "diff.file", with(file+tc.args))
		if got := told(res); got != tc.want {
			t.Errorf("%s: got  %s\nwant %s", tc.name, got, tc.want)
		}
		if res.Err == nil {
			if err := plugintest.CheckResult(pageapi.DiffFile.Operation, res.Data, false); err != nil {
				t.Errorf("%s: %v", tc.name, err)
			}
		}
	}
	big := bytes.Repeat([]byte("\x01"), 1<<20) // six bytes each as JSON
	git.OnReadSource = func(context.Context, project.SourceFileRequest) (project.FileVersion, error) {
		return project.FileVersion{Present: true, Contents: big, Size: 1 << 20, Revision: "r"}, nil
	}
	var v pageapi.GitFileVersion
	if res := m.ReadArtifactResource(t.Context(), "diff.file", with(file)); res.Err != nil || json.Unmarshal(res.Data, &v) != nil || !v.Truncated || len(*v.Text) < 1<<18 {
		t.Errorf("a file full of escapes: %v, %d bytes", res.Err, len(res.Data))
	}
	for args, want := range map[string]string{
		`,"path":"a"`:                       `diff.file needs "side"`,
		`,"side":"staged"`:                  `diff.file needs "path"`,
		`,"side":"staged","path":""`:        `expected a file's path in the checkout`,
		`,"side":{"kind":"ref"},"path":"a"`: `invalid diff.file argument "side"`,
	} {
		if got := told(m.ReadArtifactResource(t.Context(), "diff.file", with(args))); !strings.HasPrefix(got, "invalid: ") || !strings.Contains(got, want) {
			t.Errorf("%s: %q", args, got)
		}
	}
}

// repository is a real one behind a page, with a branch that changed a few files.
type repository struct {
	m          *plugin.Manager
	store      *project.Git
	id         string
	base, repo string
}

func (r repository) git(t *testing.T, args ...string) {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", r.repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"}, args...)...)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
}

func (r repository) write(t *testing.T, name, text string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(r.repo, name), []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
}

// ask is what the page is told by op with the checkout and more arguments.
func (r repository) ask(t *testing.T, op, more string) string {
	t.Helper()
	return told(r.m.ReadArtifactResource(t.Context(), op, `{"project":"`+r.id+`","worktree":"`+r.repo+`"`+more+`}`))
}

func newRepository(t *testing.T) repository {
	t.Helper()
	return newRepositoryWith(t, func(*project.Options) {})
}

// newRepositoryWith is newRepository with the project store's options as opts leaves them.
func newRepositoryWith(t *testing.T, opts func(*project.Options)) repository {
	t.Helper()
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	r := repository{base: base, repo: filepath.Join(base, "repo")}
	if err := os.Mkdir(r.repo, 0o700); err != nil {
		t.Fatal(err)
	}
	r.git(t, "init", "-q", "-b", "main")
	r.write(t, "a.txt", "one\n")
	r.write(t, "b.txt", "one\n")
	r.write(t, ".gitattributes", "*.txt diff=evil\n")
	r.git(t, "add", ".")
	r.git(t, "commit", "-q", "-m", "one")
	origin := filepath.Join(base, "origin.git")
	r.git(t, "init", "-q", "--bare", "-b", "main", origin)
	r.git(t, "remote", "add", "origin", origin)
	r.git(t, "push", "-q", "-u", "origin", "main")
	r.git(t, "switch", "-q", "-c", "index") // a branch with a name like a side's
	r.write(t, "a.txt", "two\n")
	r.git(t, "commit", "-q", "-am", "two")
	r.write(t, "a.txt", "three\n")
	r.git(t, "add", ".")
	r.write(t, "a.txt", "four\n")
	r.write(t, "new.txt", "new\n")

	d := deps()
	o := project.Options{DB: dbtest.Open(t), Bus: d.Bus, WorktreeRoot: filepath.Join(base, "wt"),
		AllowedRoot: base, FetchInterval: -1, PollInterval: -1}
	opts(&o)
	store, err := project.Start(t.Context(), o)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	p, err := store.Register(t.Context(), r.repo)
	if err != nil {
		t.Fatal(err)
	}
	d.Git = store
	r.m, r.store, r.id = manager(t, d), store, p.ID
	return r
}

// Each kind of side reads what it says, also next to a branch called index.
func TestDiffFileSides(t *testing.T) {
	r := newRepository(t)
	for source, want := range map[string]string{
		`"working"`:    `"text":"four\n"`,
		`"staged"`:     `"text":"three\n"`,
		`"index"`:      `"text":"two\n"`,
		`"merge-base"`: `"text":"one\n"`,
		`"index~1"`:    `"text":"one\n"`,
		`"empty"`:      `{"exists":false,"etag":"none"`,
	} {
		if got := r.ask(t, "diff.file", `,"path":"a.txt","side":`+source); !strings.Contains(got, want) {
			t.Errorf("%s: %s, want %s", source, got, want)
		}
	}
}

// What a page names is a ref and a file, whatever it looks like: nothing it gives is an
// option of git's, leads out of the checkout or into .git.
func TestGitComparisonRefusesWhatLeadsOut(t *testing.T) {
	r := newRepository(t)
	secret := filepath.Join(r.base, "secret.txt")
	if err := os.WriteFile(secret, []byte("SECRET\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	for name, target := range map[string]string{"link": secret, "out": r.base, "dotgit": ".git"} {
		if err := os.Symlink(target, filepath.Join(r.repo, name)); err != nil {
			t.Fatal(err)
		}
	}
	quote := func(s string) string { b, _ := json.Marshal(s); return string(b) }
	out := filepath.Join(r.base, "written")
	for _, ref := range []string{"--output=" + out, "-O" + out, "--upload-pack=touch " + out, "HEAD:a.txt", ":a.txt", "main..index", "^main", "main\n--all", "HEAD@{upstream}x y", "../../x"} {
		side, logSide := quote(ref), `{"kind":"ref","ref":`+quote(ref)+`}` // git.log still takes a side's kind
		for _, ask := range [][2]string{{"diff.get", `,"base":` + side}, {"diff.file", `,"path":"a.txt","side":` + side},
			{"git.log", `,"base":` + logSide}, {"git.log", `,"head":` + logSide}, {"git.log", `,"commit":` + quote(ref)}} {
			if got := r.ask(t, ask[0], ask[1]); !strings.HasPrefix(got, "invalid: ") {
				t.Errorf("%s with the ref %q: %s", ask[0], ref, got)
			}
		}
	}
	for _, side := range []string{`"working"`, `"staged"`, `"main"`} {
		for _, path := range []string{"../secret.txt", secret, "a/../../secret.txt", ".git/config", ".GIT/config", "x/.git/config", "a\x00b"} {
			if got := r.ask(t, "diff.file", `,"side":`+side+`,"path":`+quote(path)); !strings.HasPrefix(got, "invalid: ") {
				t.Errorf("%q of %s: %s", path, side, got)
			}
			if got := r.ask(t, "diff.get", `,"base":`+side+`,"paths":[`+quote(path)+`]`); !strings.HasPrefix(got, "invalid: ") {
				t.Errorf("comparing %q with %s: %s", path, side, got)
			}
		}
		for _, path := range []string{"out/secret.txt", "dotgit/config", "--output=" + out, ":(top)a.txt", "*.txt"} {
			if got := r.ask(t, "diff.file", `,"side":`+side+`,"path":`+quote(path)); !strings.HasPrefix(got, `{"exists":false,`) && !strings.HasPrefix(got, `invalid: file "dotgit/config" is inside .git`) {
				t.Errorf("%q of %s: %s", path, side, got)
			}
			if got := r.ask(t, "diff.get", `,"base":`+side+`,"paths":[`+quote(path)+`]`); !strings.Contains(got, `"items":[]`) {
				t.Errorf("comparing %q with %s: %s", path, side, got)
			}
		}
	}
	// A symlink is its target's name, not what is there.
	if got := r.ask(t, "diff.file", `,"side":"working","path":"link"`); !strings.Contains(got, quote(secret)) || strings.Contains(got, "SECRET") {
		t.Errorf("a symlink out: %s", got)
	}
	if _, err := os.Stat(out); err == nil {
		t.Error("a page's argument made git write a file")
	}
}

// A comparison runs no program that the repository names, and leaves every file of it as it
// was.
func TestGitComparisonRunsAndWritesNothing(t *testing.T) {
	r := newRepository(t)
	canary := filepath.Join(r.base, "canary")
	// The store's own `git status`, which follows the checkout, may have an fsmonitor.
	evil := filepath.Join(r.base, "evil")
	script := "#!/bin/sh\nparent=$(ps -o args= -p $PPID)\ncase \"$parent\" in\n*' status '*) ;;\n*) echo \"$0 under $parent\" >> " + canary + " ;;\nesac\nexit 1\n"
	if err := os.WriteFile(evil, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"diff.external", "diff.evil.command", "diff.evil.textconv", "core.fsmonitor", "core.pager", "pager.diff", "pager.log", "core.sshCommand", "gpg.program"} {
		r.git(t, "config", key, evil)
	}
	r.git(t, "config", "log.showSignature", "true")
	hooks := filepath.Join(r.repo, ".git", "hooks")
	if err := os.MkdirAll(hooks, 0o700); err != nil {
		t.Fatal(err)
	}
	for _, hook := range []string{"post-index-change", "post-checkout", "reference-transaction", "fsmonitor-watchman"} {
		if err := os.Symlink(evil, filepath.Join(hooks, hook)); err != nil {
			t.Fatal(err)
		}
	}
	// Equal contents with another time: git would like to write that down in the index.
	r.write(t, "b.txt", "one\n")
	if err := r.store.Refresh(t.Context(), r.id); err != nil {
		t.Fatal(err)
	}
	_ = os.Remove(canary) // from what the test did
	before := snapshot(t, r.repo)
	sides := []string{`"merge-base"`, `"working"`, `"staged"`, `"HEAD"`, `"empty"`}
	logSides := []string{`{"kind":"merge-base"}`, `{"kind":"working-tree"}`, `{"kind":"index"}`, `{"kind":"ref","ref":"HEAD"}`, `{"kind":"empty"}`}
	for i, base := range sides {
		for j, head := range sides {
			if got := r.ask(t, "diff.get", `,"base":`+base+`,"head":`+head); !strings.HasPrefix(got, "{") {
				t.Errorf("diff.get of %s to %s: %s", base, head, got)
			}
			if got := r.ask(t, "git.log", `,"base":`+logSides[i]+`,"head":`+logSides[j]); !strings.HasPrefix(got, "{") {
				t.Errorf("git.log of %s to %s: %s", base, head, got)
			}
		}
		if got := r.ask(t, "diff.file", `,"path":"a.txt","side":`+base); !strings.HasPrefix(got, "{") {
			t.Errorf("a.txt of %s: %s", base, got)
		}
	}
	var log pageapi.GitHistory
	if err := json.Unmarshal([]byte(r.ask(t, "git.log", "")), &log); err != nil || len(log.Items) != 1 {
		t.Fatalf("git.log: %+v, %v", log, err)
	}
	if got := r.ask(t, "git.log", `,"commit":"`+log.Items[0].SHA+`"`); !strings.HasPrefix(got, "{") {
		t.Errorf("git.log of a commit: %s", got)
	}
	if res := r.m.ReadArtifactResource(t.Context(), "git.branch.list", `{"project":"`+r.id+`"}`); res.Err != nil {
		t.Errorf("git.branch.list: %v", res.Err)
	}
	if ran, err := os.ReadFile(canary); err == nil {
		t.Errorf("a comparison ran:\n%s", ran)
	}
	if after := snapshot(t, r.repo); !maps.Equal(after, before) {
		for p := range after {
			if after[p] != before[p] {
				t.Errorf("%s is another file", p)
			}
		}
		t.Errorf("%d files, %d before", len(after), len(before))
	}
}

// snapshot is every file below dir with its contents and time.
func snapshot(t *testing.T, dir string) map[string]string {
	t.Helper()
	out := map[string]string{}
	err := filepath.WalkDir(dir, func(p string, e fs.DirEntry, err error) error {
		if err != nil || !e.Type().IsRegular() {
			return err
		}
		fi, err := e.Info()
		if err != nil {
			return err
		}
		b, err := os.ReadFile(p)
		out[p] = fi.ModTime().String() + string(b)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// A page follows a checkout as it is told to: a new revision, the list, and the sides with
// the list's revisions. What it holds from before a change is refused, and what did not
// change stays good.
func TestDiffGetFollowsACheckout(t *testing.T) {
	r := newRepository(t)
	ch, err := r.m.WatchData(t.Context(), plugin.DataCall{Resource: "diff.get", Args: `{"project":"` + r.id + `","worktree":"` + r.repo + `","base":"staged"}`})
	if err != nil {
		t.Fatal(err)
	}
	compare := func() map[string]pageapi.ComparedFile {
		t.Helper()
		var v pageapi.Differences
		if err := json.Unmarshal([]byte(r.ask(t, "diff.get", `,"base":"staged"`)), &v); err != nil {
			t.Fatal(err)
		}
		out := map[string]pageapi.ComparedFile{}
		for _, f := range v.Items {
			out[f.Path] = f
		}
		return out
	}
	// until asks again at each new revision until the comparison is as it should be, and
	// fails if the revisions stop before.
	until := func(what string, ok func(map[string]pageapi.ComparedFile) bool) map[string]pageapi.ComparedFile {
		t.Helper()
		for {
			if files := compare(); ok(files) {
				return files
			}
			select {
			case res := <-ch:
				if res.Err != nil {
					t.Fatal(res.Err)
				}
			case <-time.After(10 * time.Second):
				t.Fatalf("%s: no new revision, and the list is %+v", what, compare())
			}
		}
	}
	settled := func(f pageapi.ComparedFile) bool { return f.Path != "" && !strings.HasSuffix(f.HeadEtag, "~") }
	disk := func(name string, f pageapi.ComparedFile) string {
		t.Helper()
		return r.ask(t, "diff.file", `,"side":"working","path":"`+name+`","etag":"`+f.HeadEtag+`"`)
	}
	first := until("at first", func(f map[string]pageapi.ComparedFile) bool { return settled(f["a.txt"]) && settled(f["new.txt"]) })
	if got := disk("a.txt", first["a.txt"]); !strings.Contains(got, `"text":"four\n"`) {
		t.Errorf("the file of the list: %s", got)
	}
	time.Sleep(50 * time.Millisecond) // not the last write's time
	r.write(t, "a.txt", "FOUR\n")     // the same size and counts
	if got := disk("a.txt", first["a.txt"]); !strings.HasPrefix(got, "changed: ") {
		t.Errorf("an edited file: %s", got)
	}
	if got := disk("new.txt", first["new.txt"]); !strings.Contains(got, `"text":"new\n"`) {
		t.Errorf("another file after the edit: %s", got)
	}
	if err := r.store.Refresh(t.Context(), r.id); err != nil {
		t.Fatal(err)
	}
	next := until("after an edit", func(f map[string]pageapi.ComparedFile) bool {
		return settled(f["a.txt"]) && f["a.txt"].HeadEtag != first["a.txt"].HeadEtag
	})
	if got := disk("a.txt", next["a.txt"]); !strings.Contains(got, `"text":"FOUR\n"`) {
		t.Errorf("the file of the next list: %s", got)
	}
	// Its mode alone: a file already listed gets the same status and counts.
	if err := os.Chmod(filepath.Join(r.repo, "a.txt"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := r.store.Refresh(t.Context(), r.id); err != nil {
		t.Fatal(err)
	}
	until("after chmod", func(f map[string]pageapi.ComparedFile) bool { return f["a.txt"].HeadMode == "100755" })
	r.git(t, "add", "a.txt")
	if err := r.store.Refresh(t.Context(), r.id); err != nil {
		t.Fatal(err)
	}
	until("after staging", func(f map[string]pageapi.ComparedFile) bool { return f["a.txt"].Path == "" && settled(f["new.txt"]) })
}

// A side of a checkout's file can be followed: an edit, then staging it, each give the side
// as it is now.
func TestDiffFileFollowsACheckout(t *testing.T) {
	r := newRepository(t)
	args := func(side string) string {
		return `{"project":"` + r.id + `","worktree":"` + r.repo + `","side":"` + side + `","path":"a.txt"}`
	}
	working, err := r.m.WatchData(t.Context(), plugin.DataCall{Resource: "diff.file", Args: args("working")})
	if err != nil {
		t.Fatal(err)
	}
	staged, err := r.m.WatchData(t.Context(), plugin.DataCall{Resource: "diff.file", Args: args("staged")})
	if err != nil {
		t.Fatal(err)
	}
	// until takes the values of ch until one has text, and fails if they stop before.
	until := func(what string, ch <-chan plugin.ResourceSnapshot, text string) {
		t.Helper()
		for {
			select {
			case res := <-ch:
				if res.Err != nil {
					t.Fatal(res.Err)
				}
				if strings.Contains(string(res.Data), `"text":"`+text+`\n"`) {
					return
				}
			case <-time.After(10 * time.Second):
				t.Fatalf("%s: no value with %q", what, text)
			}
		}
	}
	until("on disk", working, "four")
	until("staged", staged, "three")
	r.write(t, "a.txt", "five\n")
	if err := r.store.Refresh(t.Context(), r.id); err != nil {
		t.Fatal(err)
	}
	until("after an edit", working, "five")
	r.git(t, "add", "a.txt")
	if err := r.store.Refresh(t.Context(), r.id); err != nil {
		t.Fatal(err)
	}
	until("after staging", staged, "five")
}

// A page that follows only the etag of a checkout's diff gets it, whatever sides it names.
func TestDiffGetEtagAlone(t *testing.T) {
	r := newRepository(t)
	for _, sides := range []string{``, `,"base":"HEAD"`, `,"base":"staged","head":"working"`} {
		args := `{"project":"` + r.id + `","worktree":"` + r.repo + `"` + sides + `}`
		got := told(r.m.ReadData(t.Context(), plugin.DataCall{Resource: "diff.get", Args: args, Select: []string{"etag"}}))
		if !strings.HasPrefix(got, `{"etag":"`) || strings.Contains(got, "items") {
			t.Errorf("%s: %s, want the etag alone", sides, got)
		}
	}
}

// diff.get reads again for its own checkout and for its project, not for others.
func TestDiffGetIsReadAgain(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d, git := oneCheckout(t)
		git.OnCompare = func(context.Context, project.CompareRequest) (project.WorktreeCompare, error) {
			return project.WorktreeCompare{}, nil
		}
		m := manager(t, d)
		ch, err := m.WatchData(t.Context(), plugin.DataCall{Resource: "diff.get", Args: with("")})
		if err != nil {
			t.Fatal(err)
		}
		next := func() string {
			synctest.Wait()
			select {
			case res := <-ch:
				var v pageapi.Differences
				if res.Err != nil || json.Unmarshal(res.Data, &v) != nil {
					return told(res)
				}
				return "etag " + v.Etag
			default:
				return ""
			}
		}
		want := func(when, value string) {
			t.Helper()
			if got := next(); got != value {
				t.Errorf("%s: the page got %q, want %q", when, got, value)
			}
		}
		want("at first", "etag 0")
		reads := git.Reads()
		git.SetRevision("p", "/other", "9")
		git.SetRevision("q", "/p", "9")
		want("elsewhere", "")
		if n := git.Reads() - reads; n != 0 {
			t.Errorf("changes elsewhere cost %d reads", n)
		}
		git.SetRevision("p", "/p", "1")
		want("a change", "etag 1")
		bus.Publish(d.Bus, project.CheckoutChanged{ProjectID: "p"})
		want("a ref moved and nothing else", "")
		git.Set("p", project.GitStatus{State: project.GitCurrent})
		want("the checkout went", `not-found: the project has no checkout at "/p"`)
		git.Set("p", project.GitStatus{State: project.GitLoading})
		want("the project is read again", `unavailable: the project's checkouts have not been read yet`)
	})
}

// A press that opens a checkout's diff tab has the daemon compare it ahead, as the window, for
// the tab's thread (gui/frontend/src/stores/diffPrefetch.ts), with the arguments that the page's
// first read gives (useComparison: the sides named). The page's read is then the same
// comparison, and a change between the two is in what the page gets.
func TestDiffGetReadAheadForATab(t *testing.T) {
	d, git := oneCheckout(t)
	var compares atomic.Int32
	var changed atomic.Value
	changed.Store("a.ts")
	git.OnCompare = func(context.Context, project.CompareRequest) (project.WorktreeCompare, error) {
		compares.Add(1)
		return project.WorktreeCompare{TotalFiles: 1, Files: []project.CompareChange{{Path: changed.Load().(string), Status: "M", BaseRevision: "1", HeadRevision: "2"}}}, nil
	}
	m := manager(t, d)
	args := with(`,"base":"merge-base","head":"working"`)
	ahead := func() {
		t.Helper()
		if err := m.PrefetchData(t.Context(), plugin.DataCall{Resource: "diff.get", Args: args, Thread: "s-1"}); err != nil {
			t.Fatal(err)
		}
	}
	page := func() string {
		t.Helper()
		res := m.ReadArtifactResource(t.Context(), "diff.get", args)
		if res.Err != nil {
			t.Fatal(res.Err)
		}
		var got pageapi.Differences
		if err := json.Unmarshal(res.Data, &got); err != nil || len(got.Items) != 1 {
			t.Fatalf("%s (%v)", res.Data, err)
		}
		return got.Items[0].Path
	}
	ahead()
	if got := page(); got != "a.ts" || compares.Load() != 1 {
		t.Errorf("the page got %q after %d comparisons, want a.ts after the one read ahead", got, compares.Load())
	}
	ahead()
	changed.Store("b.ts")
	git.SetRevision("p", "/p", "2")
	if got := page(); got != "b.ts" {
		t.Errorf("after a change the page got %q, want b.ts", got)
	}
}

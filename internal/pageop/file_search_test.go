package pageop_test

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/ripgrep"
	"github.com/alexwaumann/code-foundry/internal/ripgrep/ripgreptest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/textsearch"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// finder finds in checkouts as the app does, in projects that the test names.
type finder struct {
	index   *fsx.FileIndex
	text    *textsearch.Searcher
	sources map[string]fsx.Source // by project
}

func (f *finder) Source(project, _ string) (fsx.Source, error) {
	src, ok := f.sources[project]
	if !ok {
		return src, fmt.Errorf("project %s not found", project)
	}
	return src, nil
}
func (f *finder) Index() *fsx.FileIndex      { return f.index }
func (f *finder) Text() *textsearch.Searcher { return f.text }

// findPages is a home folder that is a project itself, with keys in it, and another checkout in
// it. rg is the ripgrep that text is searched with.
func findPages(t *testing.T, rg string) *filePages {
	t.Helper()
	p := newFilePages(t)
	for rel, text := range map[string]string{
		".gitignore":  ".npmrc\ncache/\n/app\n.config/\n",
		".ssh/config": "needle SECRET\n", ".netrc": "needle SECRET\n", ".code-foundry/needle.token": "needle SECRET\n",
		".npmrc": "SECRET", ".config/gh/hosts.yml": "SECRET", ".config/app.toml": "x", "cache/a.txt": "x", "cache/b.txt": "x",
		"src/config.go": "package src\n\n// A needle in café.\n", "notes.txt": "needle one\nnothing\nNeedle two needle\n",
		".claude/skills/plain/SKILL.md":    "---\ndescription: A plain one.\n---\n",
		".claude/commands/deep/ship.md":    "Ships it.\n",
		"app/main.go":                      "package main\n",
		"app/lib/notes.txt":                "a needle here\n",
		"app/.claude/skills/ours/SKILL.md": "---\ndescription: Of the app.\n---\n",
	} {
		p.write(rel, text)
	}
	outside := filepath.Join(t.TempDir(), "config")
	if err := os.WriteFile(outside, []byte("needle OUTSIDE"), 0o600); err != nil {
		t.Fatal(err)
	}
	for link, to := range map[string]string{
		"config-link": ".ssh/config", "config-out": outside, "keys": ".ssh", "cache/key": "../.ssh/config",
		".claude/skills/stolen": "../../.ssh", ".claude/commands/stolen.md": "../../.netrc",
	} {
		if err := os.Symlink(to, p.at(link)); err != nil {
			t.Fatal(err)
		}
	}
	p.write(".ssh/SKILL.md", "---\ndescription: SECRET\n---\n")
	for _, dir := range []string{".", "app"} {
		for _, args := range [][]string{{"init", "-q"}, {"add", "-A"}} {
			cmd := exec.Command("git", append([]string{"-C", p.at(dir)}, args...)...)
			cmd.Env = fsx.GitEnv(os.Environ())
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("%s: %v", out, err)
			}
		}
	}
	index := fsx.NewFileIndex(nil)
	engine := ripgrep.NewEngine(func() (ripgrep.Binary, error) { return ripgrep.Binary{Path: rg, Source: ripgrep.SourceEnv}, nil })
	p.d.Finder = &finder{index: index, text: textsearch.New(index, engine, nil), sources: map[string]fsx.Source{
		"home": {Dir: p.home, Git: true, Name: "home", Include: []string{"cache/", ".npmrc"}},
		"app":  {Dir: p.at("app"), Git: true, Name: "app"},
	}}
	p.d.Checkout = func(path string) (string, string, string) {
		for project, dir := range map[string]string{"app": p.at("app"), "home": p.home} {
			if path == dir {
				return project, dir, ""
			}
		}
		return "home", p.home, "a/file"
	}
	p.m = manager(t, p.d)
	return p
}

// in is the paths of some checkouts.
func (p *filePages) in(rels ...string) []string {
	for i, rel := range rels {
		rels[i] = p.at(rel)
	}
	return rels
}

// A home folder that is a project gives a page no name, no line and no count of what file.read
// refuses, also by way of a link, and none of what a link out of it leads to.
func TestSearchesHideWhatFileReadRefuses(t *testing.T) {
	p := findPages(t, ripgreptest.Real(t))
	home := p.in("")
	for _, rel := range []string{".ssh/config", ".netrc", ".npmrc", ".config/gh/hosts.yml", ".code-foundry/needle.token", "config-link", "config-out", "cache/key"} {
		if _, err := p.read(pageapi.FileReadArgs{FileTarget: target(p.at(rel))}); err == nil {
			t.Fatalf("file.read gives %s", rel)
		}
	}
	for _, tc := range []struct {
		op, name string
		args     any
		want     string
	}{
		{"file.match", "by name", pageapi.FileMatchArgs{Checkouts: home, Query: "config", FilesOnly: true}, "src/config.go"},
		{"file.match", "as many as there are", pageapi.FileMatchArgs{Checkouts: home, Query: "config", FilesOnly: true, Limit: 1}, "src/config.go"},
		{"file.match", "a link to the keys", pageapi.FileMatchArgs{Checkouts: home, Query: "keys"}, ""},
		{"file.match", "an ignored one", pageapi.FileMatchArgs{Checkouts: home, Query: "npmrc"}, ""},
		{"file.search", "", pageapi.FileMatchTextArgs{Checkouts: home, Query: "needle"}, "notes.txt src/config.go"},
		{"file.search", "", pageapi.FileMatchTextArgs{Checkouts: home, Query: "SECRET|OUTSIDE", Regex: true}, ""},
		{"file.infer", "of every checkout", pageapi.FileInferArgs{Checkouts: p.in("app", ""), Path: ".netrc"}, ""},
		{"file.infer", "a link", pageapi.FileInferArgs{Checkouts: home, Path: "config-link"}, ""},
		{"file.ignored", "", pageapi.FileIgnoredArgs{Project: "home"}, ".config cache app"},
		{"file.ignored", "by its name", pageapi.FileIgnoredArgs{Project: "home", Text: ".npmrc"}, ""},
	} {
		t.Run(tc.op+" "+tc.name, func(t *testing.T) {
			got, err := call[struct {
				Items     []struct{ Path string }
				More      bool
				TextFiles int
			}](p, tc.op, tc.args)
			if err != nil {
				t.Fatal(err)
			}
			var paths []string
			for _, m := range got.Items {
				paths = append(paths, m.Path)
			}
			want := strings.Fields(tc.want)
			slices.Sort(paths)
			slices.Sort(want)
			if !slices.Equal(paths, want) || got.More || got.TextFiles != 0 {
				t.Errorf("%+v, want %v and nothing that tells of more", got, want)
			}
		})
	}

	// A count of files in a folder, and of what a pattern would include.
	for text, want := range map[string][2]int{"cache/": {2, 2}, ".config/**": {1, 1}} {
		got, err := call[pageapi.IgnoredFiles](p, "file.ignored", pageapi.FileIgnoredArgs{Project: "home", Text: text, Limit: 1})
		if err != nil || len(got.Items) != 1 || got.Items[0].FileCount != want[0] || got.TextFiles != want[1] {
			t.Errorf("%s: %+v %v, want %v files", text, got, err, want)
		}
	}

	folders := func(prefix string) (string, error) {
		got, err := call[pageapi.DirectoryMatches](p, "file.directories", pageapi.DirectoriesArgs{Prefix: prefix})
		out := got.Completion + ":"
		for _, e := range got.Items {
			out += " " + strings.TrimPrefix(e.Path, p.home+"/")
			if e.Registered {
				out += " registered"
			}
		}
		return out, err
	}
	for prefix, want := range map[string]string{
		"~/":          "~/: app registered cache src",
		"~/k":         "~/k:",
		"~/.s":        "~/.s:",
		"~/.c":        "~/.c: .claude .config", // Code Foundry's own folder is refused, and so is its name
		"~/none/some": "~/none/some:",
	} {
		if got, err := folders(prefix); err != nil || got != want {
			t.Errorf("%s: %q %v, want %q", prefix, got, err, want)
		}
	}
	for _, prefix := range []string{"~/.ssh/", "~/keys/", "~/.ssh/none/x", "/etc/", "relative/"} {
		if got, err := folders(prefix); err == nil || plugin.ReadErrorCode(err) != pageapi.Invalid {
			t.Errorf("%s: %q %v, want it refused", prefix, got, err)
		}
	}

	skills, err := call[pageapi.SkillListResult](p, "skill.list", pageapi.SkillListArgs{Worktree: append(p.in("app"), "/gone"), User: true})
	want := []pageapi.CheckoutSkill{
		{Name: "ours", Description: "Of the app.", Path: p.at("app/.claude/skills/ours/SKILL.md"), ProjectID: "app", Checkout: p.at("app")},
		{Name: "plain", Description: "A plain one.", Path: p.at(".claude/skills/plain/SKILL.md")},
	}
	if err != nil || !reflect.DeepEqual(skills.Folders, want) || len(skills.Items) != 0 {
		t.Errorf("skills: %+v %v, want %+v", skills, err, want)
	}
}

// The app's skills come after a checkout's and the user's, but for one by a name of theirs, and
// without their path, which is in Code Foundry's own data.
func TestSkillListApp(t *testing.T) {
	p := findPages(t, "/no/ripgrep")
	app := p.at(".code-foundry/claude")
	p.write(".code-foundry/claude/.claude/skills/plain/SKILL.md", "---\ndescription: The app's plain.\n---\n")
	p.write(".code-foundry/claude/.claude/skills/orchestrate/SKILL.md", "---\ndescription: Runs threads.\n---\n")
	p.d.AppSkills = app
	p.m = manager(t, p.d)
	names := func(args pageapi.SkillListArgs) string {
		t.Helper()
		got, err := call[pageapi.SkillListResult](p, "skill.list", args)
		if err != nil {
			return err.Error()
		}
		var out []string
		for _, f := range got.Folders {
			name := f.Name
			if f.App {
				name += "(app)"
			}
			if f.App && f.Path != "" {
				name += " with " + f.Path
			}
			out = append(out, name)
		}
		return strings.Join(out, " ") + fmt.Sprintf(" items:%d", len(got.Items))
	}
	for _, tc := range []struct {
		args pageapi.SkillListArgs
		want string
	}{
		{pageapi.SkillListArgs{User: true, App: "include"}, "plain orchestrate(app) items:0"},
		{pageapi.SkillListArgs{Worktree: p.in("app"), App: "include"}, "ours orchestrate(app) plain(app) items:0"},
		{pageapi.SkillListArgs{App: "only"}, "orchestrate(app) plain(app) items:0"},
		{pageapi.SkillListArgs{App: "include"}, "orchestrate(app) plain(app) items:0"},
		{pageapi.SkillListArgs{User: true, App: "only"}, "invalid argument: app only lists the app's skills alone: not with worktree or user"},
	} {
		if got := names(tc.args); !strings.Contains(got, tc.want) {
			t.Errorf("%+v: %s, want %s", tc.args, got, tc.want)
		}
	}
}

// file.infer with paths answers a row for each, with no more than tell one from several.
func TestFileInferRows(t *testing.T) {
	p := findPages(t, "/no/ripgrep")
	p.write("app/b/notes.txt", "x")
	p.d.Finder.Index().Invalidate(p.at("app"))
	got, err := call[pageapi.InferredFiles](p, "file.infer", pageapi.FileInferArgs{Checkouts: p.in("app", ""), Paths: []string{"main.go", "notes.txt", "config.go", "none.go", ".netrc"}})
	if err != nil {
		t.Fatal(err)
	}
	var rows []string
	for _, r := range got.Rows {
		row := r.Path + ":"
		for _, f := range r.Items {
			row += " " + f.ProjectID + "/" + f.Path
		}
		rows = append(rows, row)
	}
	want := []string{"main.go: app/main.go", "notes.txt: app/b/notes.txt app/lib/notes.txt", "config.go: home/src/config.go", "none.go:", ".netrc:"}
	if !slices.Equal(rows, want) || len(got.Items) != 0 || got.More {
		t.Errorf("rows %q (%+v), want %q", rows, got, want)
	}
	for args, want := range map[string]string{
		`{"checkouts":["` + p.home + `"],"paths":["a"],"path":"b"}`:      "paths is in place of path and after",
		`{"checkouts":["` + p.home + `"],"paths":["../a"]}`:              "is not the plain relative path of a file",
		`{"checkouts":["` + p.home + `"],"paths":` + manyPaths(65) + `}`: "65 paths, at most 64",
	} {
		if got := told(p.m.ReadArtifactResource(t.Context(), "file.infer", args)); !strings.Contains(got, want) {
			t.Errorf("%s: %q, want %q", args, got, want)
		}
	}
}

func manyPaths(n int) string {
	return `["` + strings.Join(slices.Repeat([]string{"a"}, n), `","`) + `"]`
}

// file.viewable looks as the app's viewer does for the user, and tells everybody else nothing of
// what file.stat refuses them.
func TestFileViewable(t *testing.T) {
	p := findPages(t, "/no/ripgrep")
	p.write("pic.bin", "\x00\x01")
	args := `{"paths":["` + strings.Join([]string{p.at("notes.txt"), "~/.ssh/config", p.at("none.txt"), p.at(".ssh/none"), p.at("pic.bin"), p.at("src")}, `","`) + `"]}`
	for _, tc := range []struct {
		by   command.Asker
		want string
	}{
		{command.Asker{}, "viewable viewable missing missing - -"},
		{command.Asker{Outside: true}, "viewable - missing - - -"},
		{command.Asker{Agent: true, Thread: "s-1"}, "viewable - missing - - -"},
	} {
		got := value[pageapi.ViewableFiles](t, p.m.ReadData(t.Context(), plugin.DataCall{Resource: "file.viewable", Args: args, By: tc.by}))
		var out []string
		for _, it := range got.Items {
			switch {
			case it.Viewable:
				out = append(out, "viewable")
			case it.Missing:
				out = append(out, "missing")
			default:
				out = append(out, "-")
			}
		}
		if s := strings.Join(out, " "); s != tc.want {
			t.Errorf("by %+v: %s, want %s", tc.by, s, tc.want)
		}
	}
	if got := told(p.m.ReadArtifactResource(t.Context(), "file.viewable", `{"paths":[]}`)); !strings.Contains(got, "expected 1 to 64 paths") {
		t.Errorf("no paths: %s", got)
	}
}

// What a page needs to show a match and to go on from one.
func TestSearchResults(t *testing.T) {
	p := findPages(t, ripgreptest.Real(t))
	both := p.in("app", "")
	same := func(what string, got, want any, err error) {
		t.Helper()
		if err != nil || !reflect.DeepEqual(got, want) {
			text, _ := json.MarshalIndent(got, "", " ")
			t.Errorf("%s: %s %v\nwant %+v", what, text, err, want)
		}
	}
	files, err := call[pageapi.FileMatches](p, "file.match", pageapi.FileMatchArgs{Checkouts: append(both, both...), Query: "notes", Limit: 1})
	same("file.match", files, pageapi.FileMatches{More: true, Items: []pageapi.FileMatch{
		{ProjectID: "home", Checkout: p.home, Path: "notes.txt", PathPositions: []int{0, 1, 2, 3, 4}, ProjectPositions: []int{}},
	}}, err)
	ignored, err := call[pageapi.FileMatches](p, "file.match", pageapi.FileMatchArgs{Checkouts: p.in(""), Query: "a.txt"})
	if err != nil || len(ignored.Items) == 0 || ignored.Items[0].Path != "cache/a.txt" || !ignored.Items[0].Ignored {
		t.Errorf("an included file: %+v %v", ignored, err)
	}

	lines, err := call[pageapi.TextMatches](p, "file.search", pageapi.FileMatchTextArgs{Checkouts: both, Query: "needle", Limit: 2})
	same("file.search", lines, pageapi.TextMatches{More: true, Items: []pageapi.TextFileMatch{
		{ProjectID: "app", Checkout: p.at("app"), Path: "lib/notes.txt", Lines: pageapi.TextLineMatches{Total: new(1), Items: []pageapi.TextLineMatch{
			{Line: 1, Text: "a needle here", Ranges: []pageapi.TextRange{{Start: 2, End: 8}}},
		}}},
		{ProjectID: "home", Checkout: p.home, Path: "notes.txt", Lines: pageapi.TextLineMatches{More: true, Total: new(2), Items: []pageapi.TextLineMatch{
			{Line: 1, Text: "needle one", Ranges: []pageapi.TextRange{{Start: 0, End: 6}}},
		}}},
	}}, err)
	lines, err = call[pageapi.TextMatches](p, "file.search", pageapi.FileMatchTextArgs{Checkouts: p.in(""), Query: "CAFÉ|Needle", Regex: true})
	if err != nil || lines.More || !lines.CaseSensitive || len(lines.Items) != 1 || lines.Items[0].Lines.Items[0].Line != 3 {
		t.Errorf("a regular expression: %+v %v", lines, err)
	}

	inferred, err := call[pageapi.InferredFiles](p, "file.infer", pageapi.FileInferArgs{Checkouts: both, Path: "notes.txt"})
	same("file.infer in the first", inferred, pageapi.InferredFiles{Items: []pageapi.InferredFile{{ProjectID: "app", Checkout: p.at("app"), Path: "lib/notes.txt"}}, Rows: []pageapi.InferredRow{}}, err)
	inferred, err = call[pageapi.InferredFiles](p, "file.infer", pageapi.FileInferArgs{Checkouts: both, Path: "config.go"})
	same("file.infer in another", inferred, pageapi.InferredFiles{Items: []pageapi.InferredFile{{ProjectID: "home", Checkout: p.home, Path: "src/config.go"}}, Rows: []pageapi.InferredRow{}}, err)
	inferred, err = call[pageapi.InferredFiles](p, "file.infer", pageapi.FileInferArgs{Checkouts: append(p.in("app"), "/gone"), Path: "config.go"})
	same("file.infer with one that is gone", inferred, pageapi.InferredFiles{Items: []pageapi.InferredFile{}, Rows: []pageapi.InferredRow{}}, err)

	for i := range 60 {
		p.write(fmt.Sprintf("app/many/%d/same.txt", i), "x")
	}
	p.d.Finder.Index().Invalidate(p.at("app"))
	first, err := call[pageapi.InferredFiles](p, "file.infer", pageapi.FileInferArgs{Checkouts: both, Path: "same.txt"})
	rest, err2 := call[pageapi.InferredFiles](p, "file.infer", pageapi.FileInferArgs{Checkouts: both, Path: "same.txt", After: first.Next})
	if err != nil || err2 != nil || len(first.Items) != 50 || !first.More || len(rest.Items) != 10 || rest.More || rest.Next != "" {
		t.Errorf("file.infer of 60: %d %v, then %d %v (%v %v)", len(first.Items), first.More, len(rest.Items), rest.More, err, err2)
	}
	// Another file before the end of the first page: what follows it is no longer what followed.
	p.write("app/a/same.txt", "x")
	p.d.Finder.Index().Invalidate(p.at("app"))
	if _, err := call[pageapi.InferredFiles](p, "file.infer", pageapi.FileInferArgs{Checkouts: both, Path: "same.txt", After: first.Next}); plugin.ReadErrorCode(err) != pageapi.Changed {
		t.Errorf("file.infer after a page that moved: %v", err)
	}
}

func TestSearchArguments(t *testing.T) {
	p := findPages(t, "/no/ripgrep")
	list := func(n int) string { return `["` + strings.Join(slices.Repeat([]string{p.home}, n), `","`) + `"]` }
	one := list(1)
	for _, tc := range []struct{ op, args, want string }{
		{"file.match", `{"checkouts":[]}`, "invalid: invalid argument: expected the paths of 1 to 16 checkouts"},
		{"file.match", `{"checkouts":` + list(17) + `}`, "1 to 16 checkouts"},
		{"file.match", `{"checkouts":["app"]}`, `the checkout "app" is not an absolute path`},
		{"file.match", `{"checkouts":["/elsewhere"]}`, "not-found: no project has a checkout at /elsewhere"},
		{"file.match", `{"checkouts":` + one + `,"limit":201}`, "limit is at most 200"},
		{"file.match", `{"checkouts":` + one + `,"query":"a b c d e f g h i"}`, "query has 9 words, at most 8"},
		{"file.search", `{"checkouts":` + one + `,"query":""}`, "query is empty"},
		{"file.search", `{"checkouts":` + one + `,"query":"a\nb"}`, "invalid: "},
		{"file.search", `{"checkouts":` + one + `,"query":"a","limit":2001}`, "limit is at most 2000"},
		{"file.infer", `{"checkouts":` + one + `,"path":"../a"}`, "plain relative path"},
		{"file.infer", `{"checkouts":` + one + `,"path":"~/a"}`, "plain relative path"},
		{"file.infer", `{"checkouts":` + one + `,"path":"a","after":"50"}`, "after is not the next of an earlier page"},
		{"file.ignored", `{"project":""}`, "expected a project's id"},
		{"file.ignored", `{"project":"home","limit":101}`, "limit is at most 100"},
	} {
		if got := told(p.m.ReadArtifactResource(t.Context(), tc.op, tc.args)); !strings.Contains(got, tc.want) || strings.HasPrefix(got, "{") {
			t.Errorf("%s %s: %q, want %q", tc.op, tc.args, got, tc.want)
		}
	}
}

// A page that gives up on a search of text ends the process that searches.
func TestTextSearchEndsWithItsPage(t *testing.T) {
	dir := t.TempDir()
	pidFile, rg := filepath.Join(dir, "pid"), filepath.Join(dir, "rg")
	if err := os.WriteFile(rg, []byte("#!/bin/sh\necho $$ > '"+pidFile+".new' && mv '"+pidFile+".new' '"+pidFile+"'\nexec sleep 60\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	p := findPages(t, rg)
	ctx, giveUp := context.WithCancel(t.Context())
	defer giveUp()
	done := make(chan error, 1)
	go func() {
		_, err := callIn[pageapi.TextMatches](p, ctx, "file.search", pageapi.FileMatchTextArgs{Checkouts: p.in("app"), Query: "needle"})
		done <- err
	}()
	var pid int
	until(t, "ripgrep to start", func() bool {
		text, err := os.ReadFile(pidFile)
		pid, _ = strconv.Atoi(strings.TrimSpace(string(text)))
		return err == nil && pid > 0
	})
	giveUp()
	if err := <-done; err == nil {
		t.Error("a search that was given up has a result")
	}
	until(t, "ripgrep to end", func() bool { return syscall.Kill(pid, 0) != nil })
}

func until(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(10 * time.Second); !ok(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("waited for %s", what)
		}
	}
}

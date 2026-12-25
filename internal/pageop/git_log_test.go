package pageop_test

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func TestGitLogResult(t *testing.T) {
	d, git := oneCheckout(t)
	m := manager(t, d)
	at := time.Date(2026, 1, 2, 3, 4, 5, 0, time.FixedZone("", 3600))
	git.OnLog = func(_ context.Context, req project.LogRequest) (project.CommitLog, error) {
		want := project.LogRequest{CompareCommitsRequest: project.CompareCommitsRequest{ProjectID: "p", Path: "/p",
			Base: project.DiffSource{Kind: project.SourceMergeBase}, Head: project.DiffSource{Kind: project.SourceWorkingTree}}}
		if req != want {
			t.Errorf("asks for %+v", req)
		}
		return project.CommitLog{Base: project.ResolvedSource{SHA: "b"}, Head: project.ResolvedSource{SHA: "h"}, BaseRef: "origin/main", Total: 3, Commits: []project.CompareCommit{
			{SHA: "h", ShortSHA: "h1", Parents: []string{"c", "d"}, Subject: "s", Author: "Ann", AuthoredAt: at},
			{SHA: "c", Shallow: true, AuthoredAt: time.Unix(1<<40, 0)}, // a year JSON cannot have
			{SHA: "d", AuthoredAt: time.Unix(-1<<40, 0)},
		}}, nil
	}
	want := `{"base":{"kind":"merge-base","ref":"origin/main","commit":"b"},"head":{"kind":"working-tree","commit":"h"},"items":[` +
		`{"sha":"h","subject":"s","author":{"name":"Ann"},"authoredAt":"2026-01-02T02:04:05Z","shortSha":"h1","parents":["c","d"],"shallow":false},` +
		`{"sha":"c","subject":"","shortSha":"","parents":[],"shallow":true},` +
		`{"sha":"d","subject":"","shortSha":"","parents":[],"shallow":false}],"more":false,"total":3}`
	res := m.ReadArtifactResource(t.Context(), "git.log", with(""))
	if got := told(res); got != want {
		t.Errorf("got  %s\nwant %s", got, want)
	}
	if err := plugintest.CheckResult(pageapi.GitLog.Operation, res.Data, false); err != nil {
		t.Error(err)
	}
	for args, want := range map[string]string{
		`,"head":{"kind":"ref"}`: `invalid: git.log: a side of the kind "ref" needs a ref`,
		`,"after":"x"`:           "invalid: git.log: after is not the next of an earlier page",
	} {
		if got := told(m.ReadArtifactResource(t.Context(), "git.log", with(args))); !strings.HasPrefix(got, "invalid: ") || !strings.HasSuffix(got, want[strings.LastIndex(want, ": ")+2:]) {
			t.Errorf("%s: %q", args, got)
		}
	}
	git.OnLog = func(context.Context, project.LogRequest) (project.CommitLog, error) {
		return project.CommitLog{}, fmt.Errorf("git -C /secret log: exit 128")
	}
	if got := told(m.ReadArtifactResource(t.Context(), "git.log", with(""))); got != "failed: Git failed listing this checkout's commits" {
		t.Errorf("a failure: %q", got)
	}
}

// The pages follow each other also when long messages end them early, and one is refused once
// a side is at another commit.
func TestGitLogPages(t *testing.T) {
	d, git := oneCheckout(t)
	m := manager(t, d)
	const total = 1200
	head, subject := "h", ""
	git.OnLog = func(_ context.Context, req project.LogRequest) (project.CommitLog, error) {
		l := project.CommitLog{Head: project.ResolvedSource{SHA: head}, Total: total}
		for i := req.Skip; i < min(total, req.Skip+project.CompareCommitsMax); i++ {
			l.Commits = append(l.Commits, project.CompareCommit{SHA: fmt.Sprint(i), Subject: subject})
		}
		return l, nil
	}
	ask := func(after string) (v pageapi.GitHistory, failed string) {
		t.Helper()
		res := m.ReadArtifactResource(t.Context(), "git.log", with(`,"after":"`+after+`"`))
		if res.Err != nil {
			return v, told(res)
		}
		if err := json.Unmarshal(res.Data, &v); err != nil {
			t.Fatal(err)
		}
		return v, ""
	}
	for _, subject = range []string{"short", strings.Repeat("\x01", 1000)} {
		n, pages := 0, 0
		for after := ""; pages == 0 || after != ""; pages++ {
			v, failed := ask(after)
			if failed != "" || len(v.Items) == 0 || v.Total != total {
				t.Fatalf("page %d: %d commits of %d, %s", pages, len(v.Items), v.Total, failed)
			}
			for _, c := range v.Items {
				if c.SHA != fmt.Sprint(n) {
					t.Fatalf("commit %d is %s", n, c.SHA)
				}
				n++
			}
			after = v.Next
		}
		if n != total || (pages != 3) != (len(subject) > 100) {
			t.Errorf("%d commits on %d pages", n, pages)
		}
	}
	first, _ := ask("")
	head = "h2"
	if _, failed := ask(first.Next); failed != "changed: a side is at another commit since the first page" {
		t.Errorf("after a commit: %q", failed)
	}
}

// git.log --commit is that commit with its whole message, after the first of its parents.
func TestGitLogOfOneCommit(t *testing.T) {
	d, git := oneCheckout(t)
	m := manager(t, d)
	git.OnCommit = func(_ context.Context, req project.CompareCommitRequest) (project.CommitDetail, error) {
		if req != (project.CompareCommitRequest{ProjectID: "p", Path: "/p", SHA: "c"}) {
			t.Errorf("asks for %+v", req)
		}
		return project.CommitDetail{CompareCommit: project.CompareCommit{SHA: "c", ShortSHA: "c1", Subject: "s", Author: "Ann", AuthorEmail: "ann@example.com", AuthoredAt: time.Unix(0, 0), CommittedAt: time.Unix(60, 0)}, Body: "b"}, nil
	}
	res := m.ReadArtifactResource(t.Context(), "git.log", with(`,"commit":"c"`))
	if got, want := told(res), `{"base":{"kind":"empty"},"head":{"kind":"ref","ref":"c","commit":"c"},"items":[`+
		`{"sha":"c","subject":"s","author":{"name":"Ann","email":"ann@example.com"},"authoredAt":"1970-01-01T00:00:00Z","committedAt":"1970-01-01T00:01:00Z","shortSha":"c1","parents":[],"shallow":false,"body":"b"}`+
		`],"more":false,"total":1}`; got != want {
		t.Errorf("got  %s\nwant %s", got, want)
	}
	if err := plugintest.CheckResult(pageapi.GitLog.Operation, res.Data, false); err != nil {
		t.Error(err)
	}
	if got := told(m.ReadArtifactResource(t.Context(), "git.log", with(`,"commit":"c","limit":5`))); !strings.HasPrefix(got, "invalid: ") {
		t.Errorf("a commit with a limit: %q", got)
	}
}

func TestGitBranchList(t *testing.T) {
	d, git := oneCheckout(t)
	m := manager(t, d)
	refs := project.Refs{Local: []string{"a", "b"}, LocalAt: []time.Time{time.Unix(60, 0), {}}, Remote: []string{"fork/a", "origin/main"}, RemoteAt: make([]time.Time, 2),
		DefaultBranch: "main", DefaultRef: "origin/main"}
	git.OnListRefs = func(context.Context, string) (project.Refs, error) { return refs, nil }
	res := m.ReadArtifactResource(t.Context(), "git.branch.list", `{"project":"p"}`)
	if got, want := told(res), `{"defaultBranch":"main","defaultRef":"origin/main","items":[{"name":"a","remote":false,"committedAt":"1970-01-01T00:01:00Z"},{"name":"b","remote":false},{"name":"fork/a","remote":true},{"name":"origin/main","remote":true}],"more":false,"total":4}`; got != want {
		t.Errorf("got  %s\nwant %s", got, want)
	}
	if err := plugintest.CheckResult(pageapi.GitBranchList.Operation, res.Data, false); err != nil {
		t.Error(err)
	}
	for args, want := range map[string]string{
		`"query":"FORK"`: `"items":[{"name":"fork/a","remote":true}],"more":false,"total":1}`,
		// A branch is there locally, on a remote, or both; a remote's name is no branch's.
		`"branch":"a"`:         `"items":[{"name":"a","remote":false,"committedAt":"1970-01-01T00:01:00Z"},{"name":"fork/a","remote":true}],"more":false,"total":2}`,
		`"branch":"fork/a"`:    `"items":[],"more":false,"total":0}`,
		`"branch":"elsewhere"`: `"items":[],"more":false,"total":0}`,
	} {
		if got := told(m.ReadArtifactResource(t.Context(), "git.branch.list", `{"project":"p",`+args+`}`)); !strings.HasSuffix(got, want) {
			t.Errorf("%s: %s", args, got)
		}
	}

	refs = project.Refs{LocalAt: make([]time.Time, 2500), RemoteAt: make([]time.Time, 2500)}
	for i := range 2500 {
		refs.Local = append(refs.Local, fmt.Sprintf("l%04d", i))
		refs.Remote = append(refs.Remote, fmt.Sprintf("origin/r%04d", i))
	}
	page := func(after string) (v pageapi.ProjectRefs, failed string) {
		t.Helper()
		res := m.ReadArtifactResource(t.Context(), "git.branch.list", `{"project":"p","after":"`+after+`"}`)
		if res.Err != nil {
			return v, told(res)
		}
		if err := json.Unmarshal(res.Data, &v); err != nil {
			t.Fatal(err)
		}
		return v, ""
	}
	var names []string
	for after := ""; len(names) == 0 || after != ""; {
		v, failed := page(after)
		if failed != "" || v.Total != 5000 {
			t.Fatalf("%s, total %d", failed, v.Total)
		}
		for _, r := range v.Items {
			names = append(names, r.Name)
		}
		after = v.Next
	}
	if want := append(append([]string{}, refs.Local...), refs.Remote...); strings.Join(names, " ") != strings.Join(want, " ") {
		t.Errorf("%d names, want %d", len(names), len(want))
	}
	first, _ := page("")
	refs.Local[0] = "other"
	if _, failed := page(first.Next); failed != "changed: the project's branches have changed since the first page" {
		t.Errorf("after a branch was renamed: %q", failed)
	}
	git.Set("p", project.GitStatus{State: project.GitNone})
	if _, failed := page(""); failed != "not-found: the project's folder is not a Git repository" {
		t.Errorf("a plain folder: %q", failed)
	}
}

// What a page lists in a real repository names commits that it can ask for.
func TestGitHistoryOfARepository(t *testing.T) {
	r := newRepository(t)
	var log pageapi.GitHistory
	if err := json.Unmarshal([]byte(r.ask(t, "git.log", "")), &log); err != nil {
		t.Fatal(err)
	}
	if log.Total != 1 || len(log.Items) != 1 || log.Items[0].Subject != "two" || log.Items[0].Author == nil || log.Items[0].Author.Name != "t" ||
		log.Head.Commit != log.Items[0].SHA || len(log.Items[0].Parents) != 1 || log.Items[0].Parents[0] != log.Base.Commit {
		t.Errorf("log = %+v", log)
	}
	// A message without a body: none to leave out.
	if got := r.ask(t, "git.log", `,"commit":"`+log.Items[0].SHA+`"`); !strings.Contains(got, `"subject":"two","author":{"name":"t","email":"t@example.com"}`) || strings.Contains(got, `"body"`) ||
		!strings.Contains(got, `"base":{"kind":"ref","ref":"`+log.Base.Commit) {
		t.Errorf("git.log --commit: %s", got)
	}
	if got := r.ask(t, "git.log", `,"commit":"`+strings.Repeat("0", 40)+`"`); got != "not-found: this commit is not in this checkout" {
		t.Errorf("a commit that is not there: %s", got)
	}
	refs := told(r.m.ReadArtifactResource(t.Context(), "git.branch.list", `{"project":"`+r.id+`"}`))
	refs = regexp.MustCompile(`"committedAt":"20[^"]*Z"`).ReplaceAllString(refs, `"committedAt":"then"`)
	if want := `{"defaultBranch":"main","defaultRef":"main","items":[{"name":"index","remote":false,"committedAt":"then"},{"name":"main","remote":false,"committedAt":"then"},{"name":"origin/main","remote":true,"committedAt":"then"}],"more":false,"total":3}`; refs != want {
		t.Errorf("git.branch.list: %s", refs)
	}
}

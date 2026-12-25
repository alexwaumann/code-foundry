package pageop

import (
	"context"
	"errors"
	"maps"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// oneProject has the project p-1, named Web.
type oneProject struct {
	Projects
}

func (oneProject) Get(ctx context.Context, id string) (*v1.Project, error) {
	return &v1.Project{Id: "p-1", Name: "Web"}, nil
}

// oneThread has the thread s-1, which works in the checkout /w.
type oneThread struct {
	ThreadReads
}

func (oneThread) Get(_ context.Context, id string, withDetail bool) (*v1.Thread, error) {
	if id != "s-1" {
		return nil, connect.NewError(connect.CodeNotFound, errors.New("no such thread"))
	}
	return &v1.Thread{Id: "s-1", ProjectId: "p-1", WorktreePath: "/w"}, nil
}

// What the tab is asked for: only what the page named, "" for a param to take away.
func TestDiffShow(t *testing.T) {
	b := bus.New()
	git := projecttest.NewGitStatuses(b)
	git.Set("p-1", project.GitStatus{State: project.GitCurrent, Checkouts: []project.Checkout{{Path: "/w", State: project.GitCurrent}, {Path: "/other", State: project.GitCurrent}}})
	git.Set("folder", project.GitStatus{State: project.GitNone})
	// HEAD's parent is p1; root is the first commit.
	commits := map[string]string{"HEAD": "c1", "HEAD^": "p1", "root": "r0", project.EmptyTree: project.EmptyTree}
	git.OnCompare = func(_ context.Context, req project.CompareRequest) (project.WorktreeCompare, error) {
		base, okb := commits[req.Base.Ref]
		head, okh := commits[req.Head.Ref]
		if !okb || !okh {
			return project.WorktreeCompare{}, project.ErrNotFound
		}
		return project.WorktreeCompare{Base: project.ResolvedSource{SHA: base}, Head: project.ResolvedSource{SHA: head}}, nil
	}
	op := diffShow{Deps{Bus: b, Git: git, Project: oneProject{}, Thread: oneThread{}}}
	side := func(kind pageapi.DiffSourceKind, ref string) *pageapi.DiffSource {
		return &pageapi.DiffSource{Kind: kind, Ref: ref}
	}
	in := func(worktree string, a diffShowArgs) diffShowArgs {
		a.CheckoutTarget = pageapi.CheckoutTarget{Project: "p-1", Worktree: worktree}
		return a
	}
	for _, tc := range []struct {
		name  string
		args  diffShowArgs
		title string
		want  map[string]string // beside the checkout and seq
	}{
		{"nothing but the checkout", in("/w", diffShowArgs{}), "Diff · Web", nil},
		{"from its own thread", in("/w", diffShowArgs{Thread: "s-1"}), "Diff", map[string]string{"own": "1"}},
		{"from a thread that works elsewhere", in("/other", diffShowArgs{Thread: "s-1"}), "Diff · Web", nil},
		{"from a thread that is gone", in("/w", diffShowArgs{Thread: "s-2"}), "Diff · Web", nil},
		{"the sides of a new tab", in("/w", diffShowArgs{Base: side("merge-base", ""), Head: side("working-tree", "")}), "Diff · Web", map[string]string{"base": "", "head": ""}},
		{"one side", in("/w", diffShowArgs{Head: side("index", "")}), "Diff · Web", map[string]string{"head": "staged"}},
		{"a commit", in("/w", diffShowArgs{Base: side("ref", "HEAD~1"), Head: side("ref", "HEAD")}), "Diff · Web", map[string]string{"base": "ref:HEAD~1", "head": "ref:HEAD"}},
		{"turned round", in("/w", diffShowArgs{Base: side("working-tree", ""), Head: side("merge-base", "")}), "Diff · Web", map[string]string{"base": "working", "head": "merge-base"}},
		{"the first commit", in("/w", diffShowArgs{Base: side("empty", "")}), "Diff · Web", map[string]string{"base": "ref:" + project.EmptyTree}},
		{"a file", in("/w", diffShowArgs{Path: "src/a b.go"}), "Diff · Web", map[string]string{"path": "src/a b.go", "oldPath": ""}},
		{"a file, spelled another way", in("/w", diffShowArgs{Path: "./src//a.go"}), "Diff · Web", map[string]string{"path": "src/a.go", "oldPath": ""}},
		{"a repository in the checkout", in("/w", diffShowArgs{Path: "vendor/lib/"}), "Diff · Web", map[string]string{"path": "vendor/lib/", "oldPath": ""}},
		{"one commit", in("/w", diffShowArgs{Commit: "HEAD"}), "Diff · Web", map[string]string{"commit": "c1", "base": "ref:p1", "head": "ref:c1"}},
		{"the first commit, by itself", in("/w", diffShowArgs{Commit: "root"}), "Diff · Web", map[string]string{"commit": "r0", "base": "ref:" + project.EmptyTree, "head": "ref:r0"}},
		{"a line", in("/w", diffShowArgs{Path: "a.go", lineMark: lineMark{Line: 4}}), "Diff · Web", map[string]string{"path": "a.go", "oldPath": "", "line": "4"}},
		{"a range of the old side", in("/w", diffShowArgs{Path: "a.go", lineMark: lineMark{Line: 4, EndLine: 9, Side: "base"}}), "Diff · Web",
			map[string]string{"path": "a.go", "oldPath": "", "line": "4", "endLine": "9", "side": "base"}},
		{"a line of a commit", in("/w", diffShowArgs{Commit: "HEAD", Path: "a.go", lineMark: lineMark{Line: 4, Side: "head"}}), "Diff · Web",
			map[string]string{"commit": "c1", "base": "ref:p1", "head": "ref:c1", "path": "a.go", "oldPath": "", "line": "4"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := op.Normalize(&tc.args); err != nil {
				t.Fatal(err)
			}
			tb, err := op.Find(t.Context(), tc.args)
			if err != nil {
				t.Fatal(err)
			}
			if seq := tb.Params[layout.SeqParam]; (seq != "") != (tc.args.Path != "") {
				t.Errorf("seq %q for the file %q", seq, tc.args.Path)
			}
			delete(tb.Params, layout.SeqParam)
			want := map[string]string{"project": "p-1", "worktree": tc.args.Worktree}
			if tc.args.Path != "" {
				// A file without a line takes away the line the open tab marks.
				want["line"], want["endLine"], want["side"] = "", "", ""
			}
			maps.Copy(want, tc.want)
			if tb.Kind != "diff" || tb.Title != tc.title || !maps.Equal(tb.Params, want) {
				t.Errorf("%s %q %v, want %q %v", tb.Kind, tb.Title, tb.Params, tc.title, want)
			}
		})
	}

	for _, tc := range []struct {
		name string
		args diffShowArgs
		want string
	}{
		{"no checkout named", diffShowArgs{}, "expected a project's id"},
		{"a ref without its kind", in("/w", diffShowArgs{Base: side("index", "main")}), "has a ref only with the kind"},
		{"a kind without its ref", in("/w", diffShowArgs{Head: side("ref", "")}), "needs a ref"},
		{"a range", in("/w", diffShowArgs{Head: side("ref", "main..HEAD")}), "cannot be a range"},
		{"an option", in("/w", diffShowArgs{Base: side("ref", "--all")}), "cannot start with -"},
		{"a path out of the checkout", in("/w", diffShowArgs{Path: "../a.go"}), "must be a path inside the worktree"},
		{"one of Git's own files", in("/w", diffShowArgs{Path: ".git/config"}), "is inside .git"},
		{"a commit that is an option", in("/w", diffShowArgs{Commit: "--all"}), "cannot start with -"},
	} {
		if err := op.Normalize(&tc.args); err == nil || !strings.Contains(err.Error(), tc.want) || strings.Contains(err.Error(), "invalid argument") {
			t.Errorf("%s: %v, want %q", tc.name, err, tc.want)
		}
	}
	if _, err := op.Find(t.Context(), in("/w", diffShowArgs{Commit: "gone"})); err == nil || !strings.Contains(err.Error(), "gone names no commit") {
		t.Errorf("a commit that names nothing: %v", err)
	}
	for _, to := range []pageapi.CheckoutTarget{{Project: "p-1", Worktree: "/w/src"}, {Project: "p-2", Worktree: "/w"}, {Project: "folder", Worktree: "/w"}} {
		if tb, err := op.Find(t.Context(), diffShowArgs{CheckoutTarget: to}); plugin.ReadErrorCode(err) != pageapi.NotFound {
			t.Errorf("%+v leads to %v, %v", to, tb, err)
		}
	}
}

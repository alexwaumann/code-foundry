package pageop

import (
	"context"
	"errors"
	"maps"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// oneProject has the project p-1, named Web.
type oneProject struct {
	codefoundryv1connect.UnimplementedProjectServiceHandler
}

func (oneProject) Get(context.Context, *connect.Request[v1.GetProjectRequest]) (*connect.Response[v1.GetProjectResponse], error) {
	return connect.NewResponse(&v1.GetProjectResponse{Project: &v1.Project{Id: "p-1", Name: "Web"}}), nil
}

// oneThread has the thread s-1, which works in the checkout /w.
type oneThread struct {
	codefoundryv1connect.UnimplementedThreadServiceHandler
}

func (oneThread) Get(_ context.Context, q *connect.Request[v1.GetThreadRequest]) (*connect.Response[v1.GetThreadResponse], error) {
	if q.Msg.GetId() != "s-1" {
		return nil, connect.NewError(connect.CodeNotFound, errors.New("no such thread"))
	}
	return connect.NewResponse(&v1.GetThreadResponse{Thread: &v1.Thread{Id: "s-1", ProjectId: "p-1", WorktreePath: "/w"}}), nil
}

// What the tab is asked for: only what the page named, "" for a param to take away.
func TestDiffShow(t *testing.T) {
	b := bus.New()
	git := projecttest.NewGitStatuses(b)
	git.Set("p-1", project.GitStatus{State: project.GitCurrent, Checkouts: []project.Checkout{{Path: "/w", State: project.GitCurrent}, {Path: "/other", State: project.GitCurrent}}})
	git.Set("folder", project.GitStatus{State: project.GitNone})
	op := diffShow{Deps{Bus: b, Git: git, Project: oneProject{}, Thread: oneThread{}}}
	side := func(kind pageapi.DiffSourceKind, ref string) *pageapi.DiffSource {
		return &pageapi.DiffSource{Kind: kind, Ref: ref}
	}
	in := func(worktree string, a pageapi.DiffShowArgs) pageapi.DiffShowArgs {
		a.CheckoutTarget = pageapi.CheckoutTarget{ProjectID: "p-1", Worktree: worktree}
		return a
	}
	for _, tc := range []struct {
		name  string
		args  pageapi.DiffShowArgs
		title string
		want  map[string]string // beside the checkout and seq
	}{
		{"nothing but the checkout", in("/w", pageapi.DiffShowArgs{}), "Diff · Web", nil},
		{"from its own thread", in("/w", pageapi.DiffShowArgs{Thread: "s-1"}), "Diff", map[string]string{"own": "1"}},
		{"from a thread that works elsewhere", in("/other", pageapi.DiffShowArgs{Thread: "s-1"}), "Diff · Web", nil},
		{"from a thread that is gone", in("/w", pageapi.DiffShowArgs{Thread: "s-2"}), "Diff · Web", nil},
		{"the sides of a new tab", in("/w", pageapi.DiffShowArgs{Base: side("merge-base", ""), Head: side("working-tree", "")}), "Diff · Web", map[string]string{"base": "", "head": ""}},
		{"one side", in("/w", pageapi.DiffShowArgs{Head: side("index", "")}), "Diff · Web", map[string]string{"head": "staged"}},
		{"a commit", in("/w", pageapi.DiffShowArgs{Base: side("ref", "HEAD~1"), Head: side("ref", "HEAD")}), "Diff · Web", map[string]string{"base": "ref:HEAD~1", "head": "ref:HEAD"}},
		{"turned round", in("/w", pageapi.DiffShowArgs{Base: side("working-tree", ""), Head: side("merge-base", "")}), "Diff · Web", map[string]string{"base": "working", "head": "merge-base"}},
		{"the first commit", in("/w", pageapi.DiffShowArgs{Base: side("empty", "")}), "Diff · Web", map[string]string{"base": "ref:" + project.EmptyTree}},
		{"a file", in("/w", pageapi.DiffShowArgs{Path: "src/a b.go"}), "Diff · Web", map[string]string{"path": "src/a b.go", "oldPath": ""}},
		{"a file, spelled another way", in("/w", pageapi.DiffShowArgs{Path: "./src//a.go"}), "Diff · Web", map[string]string{"path": "src/a.go", "oldPath": ""}},
		{"a repository in the checkout", in("/w", pageapi.DiffShowArgs{Path: "vendor/lib/"}), "Diff · Web", map[string]string{"path": "vendor/lib/", "oldPath": ""}},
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
			maps.Copy(want, tc.want)
			if tb.Kind != "diff" || tb.Title != tc.title || !maps.Equal(tb.Params, want) {
				t.Errorf("%s %q %v, want %q %v", tb.Kind, tb.Title, tb.Params, tc.title, want)
			}
		})
	}

	for _, tc := range []struct {
		name string
		args pageapi.DiffShowArgs
		want string
	}{
		{"no checkout named", pageapi.DiffShowArgs{}, "expected a project's id"},
		{"a ref without its kind", in("/w", pageapi.DiffShowArgs{Base: side("index", "main")}), "has a ref only with the kind"},
		{"a kind without its ref", in("/w", pageapi.DiffShowArgs{Head: side("ref", "")}), "needs a ref"},
		{"a range", in("/w", pageapi.DiffShowArgs{Head: side("ref", "main..HEAD")}), "cannot be a range"},
		{"an option", in("/w", pageapi.DiffShowArgs{Base: side("ref", "--all")}), "cannot start with -"},
		{"a path out of the checkout", in("/w", pageapi.DiffShowArgs{Path: "../a.go"}), "must be a path inside the worktree"},
		{"one of Git's own files", in("/w", pageapi.DiffShowArgs{Path: ".git/config"}), "is inside .git"},
	} {
		if err := op.Normalize(&tc.args); err == nil || !strings.Contains(err.Error(), tc.want) || strings.Contains(err.Error(), "invalid argument") {
			t.Errorf("%s: %v, want %q", tc.name, err, tc.want)
		}
	}
	for _, to := range []pageapi.CheckoutTarget{{ProjectID: "p-1", Worktree: "/w/src"}, {ProjectID: "p-2", Worktree: "/w"}, {ProjectID: "folder", Worktree: "/w"}} {
		if tb, err := op.Find(t.Context(), pageapi.DiffShowArgs{CheckoutTarget: to}); plugin.ReadErrorCode(err) != pageapi.NotFound {
			t.Errorf("%+v leads to %v, %v", to, tb, err)
		}
	}
}

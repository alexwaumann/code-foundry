package command_test

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

func cleanWt(branch, path string) *v1.Worktree {
	return &v1.Worktree{ProjectId: "r1", Branch: branch, Path: path, MergedClean: true, Status: &v1.GitStatus{BaseRef: "origin/main"}}
}

// cleanupFixture is a registry with worktree.cleanup over fakes sharing one call
// log. Project r1 ("proj", origin) has main at /p; r2 ("local") has no remote. dry and
// real are what the dry and the real cleanup answer.
func cleanupFixture(t *testing.T, dry, real *v1.CleanupWorktreesResponse) (*command.Registry, *commandtest.Calls, *commandtest.Project, *commandtest.GitOps) {
	t.Helper()
	shared := &commandtest.Calls{}
	project := &commandtest.Project{
		Calls: commandtest.Calls{Shared: shared},
		Projects: []*v1.Project{
			{Id: "r1", Name: "proj", Path: "/p", Remotes: []string{"origin"}, Git: true, Worktrees: []*v1.Worktree{{Path: "/p", IsMain: true}}},
			{Id: "r2", Name: "local", Path: "/l", Git: true},
		},
		OnCleanup: func(req *v1.CleanupWorktreesRequest) (*v1.CleanupWorktreesResponse, error) {
			id := map[string]string{"proj": "r1", "r1": "r1", "local": "r2", "r2": "r2"}[req.GetProject()]
			if id == "" {
				return nil, connect.NewError(connect.CodeNotFound, errors.New("repository not registered"))
			}
			res := real
			if req.GetDryRun() {
				res = dry
			}
			res = proto.CloneOf(res)
			res.ProjectId = id
			return res, nil
		},
	}
	ops := &commandtest.GitOps{Calls: commandtest.Calls{Shared: shared}}
	reg := newRegistry()
	if err := command.RegisterProjectCleanup(reg, command.ProjectCleanupDeps{
		Project: project, GitOps: ops,
		NotGit: func(c command.Context) bool { return c.ActiveProjectID == "plain" },
	}); err != nil {
		t.Fatal(err)
	}
	return reg, shared, project, ops
}

const inMain = "branch is in origin/main"

func TestWorktreeCleanupArgsAndFlow(t *testing.T) {
	merged := cleanWt("cf/a", "/wt/a")
	dry := &v1.CleanupWorktreesResponse{ProjectId: "r1", Removed: []*v1.RemovedWorktree{{Worktree: merged, Reason: inMain, Kind: v1.CleanupKind_CLEANUP_KIND_MERGED}}}
	tests := []struct {
		name    string
		ctx     command.Context
		args    map[string]string
		real    *v1.CleanupWorktreesResponse
		wantErr string
		// wantSeq is the request types in call order, wantReq the last cleanup request.
		wantSeq []string
		wantReq *v1.CleanupWorktreesRequest
		wantMsg string
	}{
		{
			name: "project by name, every worktree", args: map[string]string{"project": "proj"},
			real:    &v1.CleanupWorktreesResponse{ProjectId: "r1", Removed: []*v1.RemovedWorktree{dry.Removed[0], {Worktree: cleanWt("cf/c", "/wt/c"), Reason: inMain}}},
			wantSeq: []string{"CleanupWorktreesRequest", "ListProjects", "GitFetch", "CleanupWorktreesRequest"},
			wantReq: &v1.CleanupWorktreesRequest{Project: "proj"},
			wantMsg: "Removed 2 worktrees: cf/a, cf/c",
		},
		{
			name: "repo from the context", ctx: command.Context{ActiveProjectID: "r1"}, args: map[string]string{},
			real:    &v1.CleanupWorktreesResponse{ProjectId: "r1", Removed: dry.Removed},
			wantSeq: []string{"CleanupWorktreesRequest", "ListProjects", "GitFetch", "CleanupWorktreesRequest"},
			wantReq: &v1.CleanupWorktreesRequest{Project: "r1"},
			wantMsg: "Removed 1 worktree: cf/a",
		},
		{
			name: "no origin: no fetch", args: map[string]string{"project": "local"},
			real:    &v1.CleanupWorktreesResponse{ProjectId: "r2"},
			wantSeq: []string{"CleanupWorktreesRequest", "ListProjects", "CleanupWorktreesRequest"},
			wantReq: &v1.CleanupWorktreesRequest{Project: "local"},
			wantMsg: "No merged worktrees to remove",
		},
		{name: "project is required", args: map[string]string{}, wantErr: "project"},
		{name: "unknown project: nothing fetched", args: map[string]string{"project": "nope"}, wantErr: "not registered", wantSeq: []string{"CleanupWorktreesRequest"}},
		{name: "project without git", ctx: command.Context{ActiveProjectID: "plain"}, args: map[string]string{}, wantErr: "not a git repository"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, shared, _, _ := cleanupFixture(t, dry, tt.real)
			res, err := reg.Invoke(context.Background(), tt.ctx, "worktree.cleanup", tt.args, command.Confirmed(true))
			if tt.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tt.wantErr) {
					t.Fatalf("err = %v, want it to contain %q", err, tt.wantErr)
				}
			} else if err != nil {
				t.Fatal(err)
			}
			var seq []string
			var last *v1.CleanupWorktreesRequest
			for _, m := range shared.Requests() {
				seq = append(seq, reflect.Indirect(reflect.ValueOf(m)).Type().Name())
				if c, ok := m.(*v1.CleanupWorktreesRequest); ok {
					last = c
				}
			}
			if strings.Join(seq, ",") != strings.Join(tt.wantSeq, ",") {
				t.Errorf("calls = %v, want %v", seq, tt.wantSeq)
			}
			if tt.wantErr != "" {
				return
			}
			if last.GetDryRun() || last.GetProject() != tt.wantReq.GetProject() || last.GetPath() != tt.wantReq.GetPath() {
				t.Errorf("cleanup request = %v, want %v", last, tt.wantReq)
			}
			if res.Message != tt.wantMsg {
				t.Errorf("message = %q, want %q", res.Message, tt.wantMsg)
			}
		})
	}
}

// With project.* registered too, the project arg takes a path inside the project like
// every other project arg; the cleanup gets its id.
func TestWorktreeCleanupTakesAPath(t *testing.T) {
	project := &commandtest.Project{Projects: []*v1.Project{{Id: "135656834808", Name: "repo", Path: "/src/repo", Worktrees: []*v1.Worktree{{Path: "/src/repo", IsMain: true}}}}}
	reg := newRegistry()
	if err := errors.Join(
		command.RegisterProject(reg, project, nil),
		command.RegisterProjectCleanup(reg, command.ProjectCleanupDeps{Project: project, GitOps: &commandtest.GitOps{}}),
	); err != nil {
		t.Fatal(err)
	}
	if _, err := reg.Invoke(context.Background(), command.Context{}, "worktree.cleanup", map[string]string{"project": "/src/repo/sub"}, command.Confirmed(true)); err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, m := range project.Requests() {
		if c, ok := m.(*v1.CleanupWorktreesRequest); ok {
			got = append(got, c.GetProject())
		}
	}
	if strings.Join(got, ",") != "135656834808,135656834808" {
		t.Errorf("cleanup requests named %v, want the project's id twice", got)
	}
}

func TestWorktreeCleanupFetchFailureRemovesNothing(t *testing.T) {
	reg, shared, _, ops := cleanupFixture(t, &v1.CleanupWorktreesResponse{ProjectId: "r1"}, &v1.CleanupWorktreesResponse{ProjectId: "r1"})
	ops.Op = &v1.GitOp{Title: "Fetch origin", State: v1.GitOpState_GIT_OP_STATE_FAILED, Summary: "could not read from remote"}
	_, err := reg.Invoke(context.Background(), command.Context{}, "worktree.cleanup", map[string]string{"project": "proj"}, command.Confirmed(true))
	if err == nil || !strings.Contains(err.Error(), "could not read from remote") {
		t.Fatalf("err = %v, want the fetch failure", err)
	}
	for _, m := range shared.Requests() {
		if c, ok := m.(*v1.CleanupWorktreesRequest); ok && !c.GetDryRun() {
			t.Fatalf("cleanup ran after a failed fetch: %v", c)
		}
	}
}

// The prompt without --yes lists what would go, each with a short why; nothing about
// what stays.
func TestWorktreeCleanupConfirmListsWhatGoes(t *testing.T) {
	a, b, c := cleanWt("cf/a", "/wt/a"), cleanWt("cf/b", "/wt/b"), cleanWt("cf/c", "/wt/c")
	removed := []*v1.RemovedWorktree{
		{Worktree: a, Reason: inMain, Kind: v1.CleanupKind_CLEANUP_KIND_MERGED},
		{Worktree: b, Reason: "a rebased or squash-merged copy is in origin/main", Kind: v1.CleanupKind_CLEANUP_KIND_SQUASH_MERGED},
		{Worktree: c, Reason: "no commits since it was made", Kind: v1.CleanupKind_CLEANUP_KIND_NO_COMMITS},
	}
	tests := []struct {
		name string
		args map[string]string
		dry  *v1.CleanupWorktreesResponse
		want string
	}{
		{
			name: "every worktree", args: map[string]string{"project": "proj"},
			dry: &v1.CleanupWorktreesResponse{ProjectId: "r1", Removed: removed},
			want: "Remove 3 merged worktrees? Their work is already in origin/main. Branches are kept.\n" +
				"- cf/a (merged)\n" +
				"- cf/b (squash-merged)\n" +
				"- cf/c (no commits)",
		},
		{
			name: "one worktree", args: map[string]string{"project": "proj"},
			dry:  &v1.CleanupWorktreesResponse{ProjectId: "r1", Removed: removed[1:2]},
			want: "Remove the merged worktree cf/b? Its work is already in origin/main. The branch is kept.",
		},
		{
			name: "nothing removable yet", args: map[string]string{"project": "proj"},
			dry:  &v1.CleanupWorktreesResponse{ProjectId: "r1"},
			want: "Fetch proj and remove the worktrees Code Foundry made whose work is already in the default branch? Branches are kept.",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, shared, _, _ := cleanupFixture(t, tt.dry, nil)
			_, err := reg.Invoke(context.Background(), command.Context{}, "worktree.cleanup", tt.args)
			var ce *command.ConfirmError
			if !errors.As(err, &ce) {
				t.Fatalf("err = %v, want a confirmation", err)
			}
			if ce.Message != tt.want {
				t.Errorf("prompt = %q\nwant     %q", ce.Message, tt.want)
			}
			for _, m := range shared.Requests() {
				if c, ok := m.(*v1.CleanupWorktreesRequest); !ok || !c.GetDryRun() {
					t.Errorf("confirming made a call other than a dry run: %v", m)
				}
			}
		})
	}
}

// A worktree that an undo keeps for a while is not removed, and the answer says until when,
// also when nothing else goes (asked of nothing).
func TestWorktreeCleanupSaysWhatAnUndoKeeps(t *testing.T) {
	const why = "kept until 3:27 PM, so the archive can be undone"
	kept := []*v1.RemovedWorktree{{Worktree: cleanWt("cf/k", "/wt/k"), Reason: why}}
	merged := &v1.RemovedWorktree{Worktree: cleanWt("cf/a", "/wt/a"), Reason: inMain, Kind: v1.CleanupKind_CLEANUP_KIND_MERGED}
	tests := []struct {
		name      string
		dry, real *v1.CleanupWorktreesResponse
		want      string
	}{
		{"with a removal", &v1.CleanupWorktreesResponse{Removed: []*v1.RemovedWorktree{merged}, Kept: kept}, &v1.CleanupWorktreesResponse{Removed: []*v1.RemovedWorktree{merged}, Kept: kept},
			"Removed 1 worktree: cf/a; cf/k is " + why},
		{"nothing else goes", &v1.CleanupWorktreesResponse{Kept: kept}, &v1.CleanupWorktreesResponse{Kept: kept}, "No merged worktrees to remove; cf/k is " + why},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, _, _, _ := cleanupFixture(t, tt.dry, tt.real)
			res, err := reg.Invoke(context.Background(), cli, "worktree.cleanup", map[string]string{"project": "proj"}, command.Confirmed(true))
			if err != nil {
				t.Fatal(err)
			}
			if res.Message != tt.want {
				t.Errorf("message %q, want %q", res.Message, tt.want)
			}
		})
	}
}

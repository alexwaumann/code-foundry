package command_test

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

const (
	methodMerge  = v1.PullRequestMergeMethod_PULL_REQUEST_MERGE_METHOD_MERGE
	methodSquash = v1.PullRequestMergeMethod_PULL_REQUEST_MERGE_METHOD_SQUASH
	methodRebase = v1.PullRequestMergeMethod_PULL_REQUEST_MERGE_METHOD_REBASE
)

func TestPullRequestMerge(t *testing.T) {
	const shown = "e2e0142e2e0142e2e0142e2e0142e2e0142e2e01"
	args := func(kv ...string) map[string]string {
		m := map[string]string{"repo": "o/r", "number": "142", "head": shown}
		for i := 0; i+1 < len(kv); i += 2 {
			m[kv[i]] = kv[i+1]
		}
		return m
	}
	tests := []struct {
		name      string
		args      map[string]string
		confirmed bool
		backend   func(*commandtest.Gh)
		wantReq   any
		wantMsg   string
		wantErr   error
		wantCode  connect.Code
	}{
		// The daemon refuses any other head, so the cached copy will do for the question.
		{name: "needs confirmation", args: args("method", "squash"),
			wantReq: &v1.GetPullRequestDetailRequest{RepoSlug: "o/r", Number: 142}, wantErr: command.ErrNeedsConfirmation},
		{name: "the head is required", args: map[string]string{"repo": "o/r", "number": "142", "method": "squash"}, confirmed: true,
			wantErr: command.ErrInvalidArgs},
		{name: "squash, delete the branch", args: args("method", "squash", "delete-branch", "true"), confirmed: true,
			wantReq: command.MergePullRequestParams{RepoSlug: "o/r", Number: 142, Method: methodSquash, DeleteBranch: true, ExpectedHeadSHA: shown},
			wantMsg: "Merged #142 (5e1f00d); deleted origin/b"},
		{name: "merge commit", args: args("method", "merge"), confirmed: true,
			wantReq: command.MergePullRequestParams{RepoSlug: "o/r", Number: 142, Method: methodMerge, ExpectedHeadSHA: shown}, wantMsg: "Merged #142 (5e1f00d)"},
		{name: "rebase", args: args("method", "rebase", "delete-branch", "false"), confirmed: true,
			wantReq: command.MergePullRequestParams{RepoSlug: "o/r", Number: 142, Method: methodRebase, ExpectedHeadSHA: shown}, wantMsg: "Merged #142 (5e1f00d)"},
		{name: "no message from the daemon: built from the sha", args: args("method", "squash"), confirmed: true,
			backend: func(g *commandtest.Gh) { g.Merge = &command.MergePullRequestResult{Merged: true, SHA: "abcdef0123"} },
			wantReq: command.MergePullRequestParams{RepoSlug: "o/r", Number: 142, Method: methodSquash, ExpectedHeadSHA: shown}, wantMsg: "Merged #142 (abcdef0)"},
		{name: "method is required", args: args(), confirmed: true, wantErr: command.ErrInvalidArgs},
		{name: "unknown method", args: args("method", "octopus"), confirmed: true, wantErr: command.ErrInvalidArgs},
		{name: "bad number", args: map[string]string{"repo": "o/r", "number": "0", "method": "squash", "head": shown}, confirmed: true,
			wantErr: command.ErrInvalidArgs},
		{name: "head moved passes through", args: args("method", "squash"), confirmed: true,
			backend: func(g *commandtest.Gh) {
				g.Err = connect.NewError(connect.CodeFailedPrecondition, errors.New("pull request #142 has new commits on feature since it was shown, so nothing was merged; look at them before you merge it"))
			},
			wantReq: command.MergePullRequestParams{RepoSlug: "o/r", Number: 142, Method: methodSquash, ExpectedHeadSHA: shown}, wantCode: connect.CodeFailedPrecondition},
		{name: "no write access passes through", args: args("method", "squash"), confirmed: true,
			backend: func(g *commandtest.Gh) {
				g.Err = connect.NewError(connect.CodePermissionDenied, errors.New("Resource not accessible by integration"))
			},
			wantReq: command.MergePullRequestParams{RepoSlug: "o/r", Number: 142, Method: methodSquash, ExpectedHeadSHA: shown}, wantCode: connect.CodePermissionDenied},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, be := newPullRequestRegistry(t)
			if tt.backend != nil {
				tt.backend(be)
			}
			res, err := reg.Invoke(context.Background(), command.Context{}, "pr.merge", tt.args, command.Confirmed(tt.confirmed))
			reqs := be.Requests()
			if tt.wantReq == nil {
				if len(reqs) != 0 {
					t.Errorf("requests = %v, want none", reqs)
				}
			} else if len(reqs) != 1 || !commandtest.Equal(reqs[0], tt.wantReq) {
				t.Errorf("requests = %v, want %v", reqs, tt.wantReq)
			}
			switch {
			case tt.wantErr != nil:
				if !errors.Is(err, tt.wantErr) {
					t.Errorf("err = %v, want %v", err, tt.wantErr)
				}
			case tt.wantCode != 0:
				if connect.CodeOf(err) != tt.wantCode {
					t.Errorf("err = %v, want code %v", err, tt.wantCode)
				}
			case err != nil:
				t.Fatal(err)
			case res.Message != tt.wantMsg:
				t.Errorf("message = %q, want %q", res.Message, tt.wantMsg)
			}
		})
	}
}

// pr.merge's auto is the window's merge dialog's Merge when ready: GitHub's auto-merge, and a
// merge at once when GitHub says it can be merged now.
func TestPullRequestMergeAuto(t *testing.T) {
	const shown = "e2e0142e2e0142e2e0142e2e0142e2e0142e2e01"
	window := command.Context{Window: true, ActiveView: "thread"}
	args := map[string]string{"repo": "o/r", "number": "142", "method": "squash", "head": shown, "auto": "true"}
	autoReq := command.SetPullRequestAutoMergeParams{RepoSlug: "o/r", Number: 142, Enabled: true, Method: methodSquash, ExpectedHeadSHA: shown}
	mergeReq := command.MergePullRequestParams{RepoSlug: "o/r", Number: 142, Method: methodSquash, ExpectedHeadSHA: shown}
	tests := []struct {
		name     string
		ctx      command.Context
		args     map[string]string
		backend  func(*commandtest.Gh)
		wantReqs []any
		wantMsg  string
		wantJSON pageapi.MergeOutcome
		wantErr  error
		wantCode connect.Code
	}{
		{name: "turns auto-merge on", ctx: window, args: args, wantReqs: []any{autoReq},
			wantMsg: "Auto-merge on for #142", wantJSON: pageapi.MergeOutcome{AutoMerge: true}},
		{name: "GitHub would merge it now: merged", ctx: window, args: args,
			backend: func(g *commandtest.Gh) {
				g.AutoMergeErr = connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("pull request #142 can be merged now: %w", gh.ErrMergeableNow))
			},
			wantReqs: []any{autoReq, mergeReq}, wantMsg: "Merged #142 (5e1f00d)", wantJSON: pageapi.MergeOutcome{Merged: true}},
		{name: "another refusal passes through", ctx: window, args: args,
			backend: func(g *commandtest.Gh) {
				g.AutoMergeErr = connect.NewError(connect.CodeFailedPrecondition, errors.New("cannot use auto-merge: the repository does not allow it"))
			},
			wantReqs: []any{autoReq}, wantCode: connect.CodeFailedPrecondition},
		{name: "no branch to delete", ctx: window, args: func() map[string]string {
			a := maps.Clone(args)
			a["delete-branch"] = "true"
			return a
		}(), wantErr: command.ErrInvalidArgs},
		// The public way is pr.auto-merge: nobody but the window has auto.
		{name: "only the window", ctx: command.Context{}, args: args, wantErr: command.ErrInvalidArgs},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, be := newPullRequestRegistry(t)
			if tt.backend != nil {
				tt.backend(be)
			}
			res, err := reg.Invoke(context.Background(), tt.ctx, "pr.merge", tt.args, command.Confirmed(true))
			if reqs := be.Requests(); len(reqs) != len(tt.wantReqs) || !slices.EqualFunc(reqs, tt.wantReqs, commandtest.Equal) {
				t.Errorf("requests = %v, want %v", reqs, tt.wantReqs)
			}
			switch {
			case tt.wantErr != nil:
				if !errors.Is(err, tt.wantErr) {
					t.Errorf("err = %v, want %v", err, tt.wantErr)
				}
			case tt.wantCode != 0:
				if connect.CodeOf(err) != tt.wantCode {
					t.Errorf("err = %v, want code %v", err, tt.wantCode)
				}
			case err != nil:
				t.Fatal(err)
			default:
				if res.Message != tt.wantMsg {
					t.Errorf("message = %q, want %q", res.Message, tt.wantMsg)
				}
				if got, ok := res.JSON.(*pageapi.MergeOutcome); !ok || *got != tt.wantJSON {
					t.Errorf("json = %#v, want %+v", res.JSON, tt.wantJSON)
				}
			}
		})
	}
}

// The palette's row for the pull request in front of the user names it, with its title when
// the daemon knows it; with none in front there is no row.
// TestPullRequestInFront: the palette's Merge and Review rows name the pull request in front of
// the user, and are offered only with one.
func TestPullRequestInFront(t *testing.T) {
	reg, be := newPullRequestRegistry(t)
	be.Titles = map[string]string{"o/r#142": "Fix the race in the session store when two windows " + strings.Repeat("write ", 5)}
	call := func(name string, ctx command.Context) (command.Call, bool) {
		for _, l := range reg.List(ctx, true) {
			for _, c := range l.Calls {
				if c.Call == name {
					return c, true
				}
			}
		}
		return command.Call{}, false
	}
	tests := []struct {
		name      string
		command   string
		ctx       command.Context
		title     string
		available bool
	}{
		{name: "nothing in front", command: "pr.merge", ctx: command.Context{Window: true}, title: "Merge Pull Request"},
		{name: "a pull request with a known title", command: "pr.merge", ctx: command.Context{Window: true, ActivePullRequest: "o/r#142"},
			title: "Merge #142 “Fix the race in the session store when two windows write wr…”", available: true},
		{name: "a title not known yet", command: "pr.merge", ctx: command.Context{Window: true, ActivePullRequest: "o/r#7"}, title: "Merge #7", available: true},
		{name: "review, nothing in front", command: "pr.review", ctx: command.Context{Window: true}, title: "Review Pull Request"},
		{name: "review, a pull request in front", command: "pr.review", ctx: command.Context{Window: true, ActivePullRequest: "o/r#142"},
			title: "Review #142 “Fix the race in the session store when two windows write wr…”", available: true},
		{name: "a review request, nothing in front", command: "pr.request-review", ctx: command.Context{Window: true}, title: "Request a Review"},
		{name: "a review request, a pull request in front", command: "pr.request-review", ctx: command.Context{Window: true, ActivePullRequest: "o/r#7"},
			title: "Request a Review on #7", available: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c, ok := call(tt.command, tt.ctx)
			if !ok {
				t.Fatalf("%s is not listed", tt.command)
			}
			if c.Title != tt.title || c.Available != tt.available || c.NoPalette {
				t.Errorf("got %q available %v noPalette %v, want %q available %v", c.Title, c.Available, c.NoPalette, tt.title, tt.available)
			}
		})
	}
}

func TestPullRequestMergeConfirmMessage(t *testing.T) {
	pr := func(base, head string, fork bool) *v1.PullRequestDetail {
		return &v1.PullRequestDetail{PullRequest: &v1.PullRequest{Number: 142, Title: "Sidebar polish", BaseRef: base, HeadRef: head, IsCrossRepository: fork,
			HeadSha: "e2e0142e2e0142e2e0142e2e0142e2e0142e2e01"}, CommitCount: 3, DefaultBranch: "main"}
	}
	shown := "e2e0142e2e0142e2e0142e2e0142e2e0142e2e01"
	tests := []struct {
		name   string
		detail *v1.PullRequestDetail
		err    error
		args   map[string]string
		want   string
	}{
		{name: "squash, head shown", detail: pr("main", "feat/sidebar", false), args: map[string]string{"method": "squash", "head": shown},
			want: "Merge #142 “Sidebar polish” into main in o/r with squash?"},
		{name: "merge commit, deleting the branch", detail: pr("main", "feat/sidebar", false),
			args: map[string]string{"method": "merge", "delete-branch": "true", "head": shown},
			want: "Merge #142 “Sidebar polish” into main in o/r with a merge commit? Branch origin/feat/sidebar is deleted afterwards."},
		{name: "a fork's branch is not mentioned", detail: pr("develop", "patch-1", true),
			args: map[string]string{"method": "rebase", "delete-branch": "true", "head": shown},
			want: "Merge #142 “Sidebar polish” into develop in o/r with rebase?"},
		{name: "the default branch is not mentioned", detail: pr("release", "main", false),
			args: map[string]string{"method": "squash", "delete-branch": "true", "head": shown},
			want: "Merge #142 “Sidebar polish” into release in o/r with squash?"},
		{name: "the base branch is not mentioned", detail: pr("release", "release", false),
			args: map[string]string{"method": "squash", "delete-branch": "true", "head": shown},
			want: "Merge #142 “Sidebar polish” into release in o/r with squash?"},
		{name: "no title: none quoted", detail: func() *v1.PullRequestDetail { d := pr("main", "x", false); d.PullRequest.Title = ""; return d }(),
			args: map[string]string{"method": "squash", "head": shown}, want: "Merge #142 into main in o/r with squash?"},
		{name: "a long title is cut", detail: func() *v1.PullRequestDetail {
			d := pr("main", "x", false)
			d.PullRequest.Title = strings.Repeat("a", 79) + "bc"
			return d
		}(), args: map[string]string{"method": "squash", "head": shown}, want: "Merge #142 “" + strings.Repeat("a", 79) + "…” into main in o/r with squash?"},
		{name: "detail unreadable: the static message", err: connect.NewError(connect.CodeUnavailable, errors.New("offline")),
			args: map[string]string{"method": "squash", "head": shown}, want: "Merge #142 in o/r with squash?"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, be := newPullRequestRegistry(t)
			be.Detail, be.Err = tt.detail, tt.err
			args := map[string]string{"repo": "o/r", "number": "142"}
			for k, v := range tt.args {
				args[k] = v
			}
			_, err := reg.Invoke(context.Background(), command.Context{}, "pr.merge", args)
			var ce *command.ConfirmError
			if !errors.As(err, &ce) {
				t.Fatalf("err = %v, want a ConfirmError", err)
			}
			if ce.Message != tt.want || ce.Title != "Merge Pull Request" {
				t.Errorf("confirm = %q (%q), want %q", ce.Message, ce.Title, tt.want)
			}
			// Asked calmly: the GUI draws a merge's question in the success tone, never as a warning.
			if ce.Tone != command.ConfirmToneSuccess {
				t.Errorf("tone = %q, want %q", ce.Tone, command.ConfirmToneSuccess)
			}
			if len(be.Requests()) != 1 {
				t.Errorf("requests = %v, want the detail read only", be.Requests())
			}
		})
	}
}

func TestPullRequestMergeJSONAndAvailability(t *testing.T) {
	reg, _ := newPullRequestRegistry(t)
	c, ok := reg.Get("pr.merge")
	if !ok || c.Confirm == "" || !c.Available(command.Context{}) {
		t.Fatalf("pr.merge: registered %t, confirm %q", ok, c.Confirm)
	}
	res, err := reg.Invoke(context.Background(), command.Context{}, "pr.merge",
		map[string]string{"repo": "o/r", "number": "142", "method": "squash", "delete-branch": "true", "head": "e2e0142e2e0142e2e0142e2e0142e2e0142e2e01"}, command.Confirmed(true))
	if err != nil {
		t.Fatal(err)
	}
	if js, _ := res.EncodeJSON(); !strings.Contains(js, `"merged":true`) || !strings.Contains(js, `"branchDeleted":true`) {
		t.Errorf("json = %s", js)
	}
}

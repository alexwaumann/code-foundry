package command_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

// TestPullRequestTaskRoute is pr.task without --thread and --new: where the rule sends the task
// (prwork_test.go has the rule's cases), and what is said and sent.
func TestPullRequestTaskRoute(t *testing.T) {
	const (
		head = "bbbbbbb2222222222"
		old  = "aaaaaaa1111111111"
		mine = "s-mine0000001"
		rev  = "s-rev00000001"
	)
	linked := func(id string) *v1.Thread {
		return &v1.Thread{Id: id, LastActivityAt: timestamppb.Now(), LinkedPullRequests: []*v1.LinkedPullRequest{{Slug: "o/r", Number: 7}}}
	}
	reviewer := func(id, at string) *v1.Thread {
		th := linked(id)
		th.LinkedPullRequests[0].Role, th.LinkedPullRequests[0].ReviewHeadSha = v1.LinkedPullRequestRole_LINKED_PULL_REQUEST_ROLE_REVIEW, at
		return th
	}
	window := command.Context{Window: true, ActiveView: "thread", ActiveThreadID: mine}
	agent := command.Context{Agent: true, Thread: mine, ActiveThreadID: mine}
	listed := &v1.ListThreadsRequest{Filter: &v1.ThreadFilter{All: true}}
	args := func(kind string, more ...string) map[string]string {
		m := map[string]string{"repo": "o/r", "number": "7", "kind": kind}
		for i := 0; i+1 < len(more); i += 2 {
			m[more[i]] = more[i+1]
		}
		return m
	}
	for _, tc := range []struct {
		name    string
		args    map[string]string
		uctx    command.Context
		threads []*v1.Thread
		setup   func(*prThreadFixture)
		// wantThread are the thread requests in order; a create or a send stands for itself
		// without its prompt.
		wantThread []any
		wantMsg    string
		wantJSON   command.PRTaskResult
	}{
		{name: "the window shows a thread that links it: the task is sent there",
			args: args("checks"), uctx: window, threads: []*v1.Thread{linked(mine)},
			wantThread: []any{listed, commandtest.GetThread{ID: mine}, commandtest.GetThread{ID: mine},
				commandtest.PullRequestOwner{ID: mine, RepoSlugs: []string{"o/r"}, Number: 7}, command.SendThreadMessageParams{ThreadID: mine}},
			wantMsg:  "Sent to " + mine,
			wantJSON: command.PRTaskResult{ThreadID: mine, Sent: true}},
		{name: "that thread's own agent asks: it never gets the task back, a thread starts",
			args: args("checks"), uctx: agent, threads: []*v1.Thread{linked(mine)},
			setup:      addFixWorktree,
			wantThread: []any{listed, command.CreateThreadParams{ProjectID: "r1", WorktreePath: "/wt/fix-it", StartedBy: mine}},
			wantMsg:    "Started thread s1 for PR #7",
			wantJSON:   command.PRTaskResult{ThreadID: "s1", ProjectID: "r1", WorktreePath: "/wt/fix-it"}},
		{name: "new: a thread starts, though the thread that asks links it",
			args: args("checks", "new", "true"), uctx: window, threads: []*v1.Thread{linked(mine)},
			setup:      addFixWorktree,
			wantThread: []any{command.CreateThreadParams{ProjectID: "r1", WorktreePath: "/wt/fix-it"}},
			wantMsg:    "Started thread s1 for PR #7",
			wantJSON:   command.PRTaskResult{ThreadID: "s1", ProjectID: "r1", WorktreePath: "/wt/fix-it"}},
		{name: "new=false is no new thread: the rule chooses",
			args: args("checks", "new", "false"), uctx: window, threads: []*v1.Thread{linked(mine)},
			wantThread: []any{listed, commandtest.GetThread{ID: mine}, commandtest.GetThread{ID: mine},
				commandtest.PullRequestOwner{ID: mine, RepoSlugs: []string{"o/r"}, Number: 7}, command.SendThreadMessageParams{ThreadID: mine}},
			wantMsg:  "Sent to " + mine,
			wantJSON: command.PRTaskResult{ThreadID: mine, Sent: true}},
		{name: "a thread that went before the send is left out, and the rule asked again",
			args: args("checks"), uctx: window, threads: []*v1.Thread{linked(mine)},
			setup: func(f *prThreadFixture) {
				addFixWorktree(f)
				f.thread.GetErrs = map[string]error{mine: removedErr(t, &v1.RemovedThread{Id: mine})}
			},
			wantThread: []any{listed, commandtest.GetThread{ID: mine}, command.CreateThreadParams{ProjectID: "r1", WorktreePath: "/wt/fix-it"}},
			wantMsg:    "Started thread s1 for PR #7",
			wantJSON:   command.PRTaskResult{ThreadID: "s1", ProjectID: "r1", WorktreePath: "/wt/fix-it"}},
		{name: "review: a thread already has this head, so it is named and nothing is sent",
			args: args("review"), uctx: agent, threads: []*v1.Thread{reviewer(rev, strings.ToUpper(head))},
			wantThread: []any{listed, commandtest.GetThread{ID: rev}},
			wantMsg:    "Already reviewed at this head (bbbbbbb) in " + rev + ": nothing was sent",
			wantJSON:   command.PRTaskResult{ThreadID: rev, Opened: true}},
		{name: "review: the review thread of an earlier head gets a review of what changed",
			args: args("review"), threads: []*v1.Thread{reviewer(rev, old), linked(mine)},
			wantThread: []any{listed, commandtest.GetThread{ID: rev}, commandtest.GetThread{ID: rev},
				commandtest.PullRequestOwner{ID: rev, RepoSlugs: []string{"o/r"}, Number: 7}, command.SendThreadMessageParams{ThreadID: rev},
				command.LinkThreadPullRequestParams{ID: rev, PullRequest: "o/r#7", Review: true, ReviewHeadSHA: head}},
			wantMsg:  "Sent to " + rev,
			wantJSON: command.PRTaskResult{ThreadID: rev, Sent: true, ReviewHeadSHA: head, ReviewedSince: old}},
		{name: "review: thread sends it even to the thread that has this head",
			args: args("review", "thread", rev), threads: []*v1.Thread{reviewer(rev, head)},
			wantThread: []any{commandtest.GetThread{ID: rev}, commandtest.PullRequestOwner{ID: rev, RepoSlugs: []string{"o/r"}, Number: 7},
				command.SendThreadMessageParams{ThreadID: rev}, command.LinkThreadPullRequestParams{ID: rev, PullRequest: "o/r#7", Review: true, ReviewHeadSHA: head}},
			wantMsg:  "Sent to " + rev,
			wantJSON: command.PRTaskResult{ThreadID: rev, Sent: true, ReviewHeadSHA: head}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newPRThreadFixture(t)
			f.gh.Detail.PullRequest.HeadSha, f.gh.Detail.PullRequest.RepoSlug = head, "o/r"
			f.thread.Others = tc.threads
			if tc.setup != nil {
				tc.setup(f)
			}
			res, err := f.reg.Invoke(context.Background(), tc.uctx, "pr.task", tc.args)
			if err != nil {
				t.Fatal(err)
			}
			got := f.thread.Requests()
			for i, r := range got {
				switch m := r.(type) {
				case command.CreateThreadParams:
					m.InitialPrompt = ""
					got[i] = m
				case command.SendThreadMessageParams:
					m.Text, m.ByThreadID, m.Reply = "", "", 0
					got[i] = m
				}
			}
			if !slices.EqualFunc(got, tc.wantThread, func(a, b any) bool { return commandtest.Equal(a, b) }) {
				t.Errorf("thread requests =\n%v\nwant\n%v", got, tc.wantThread)
			}
			if res.Message != tc.wantMsg {
				t.Errorf("message = %q, want %q", res.Message, tc.wantMsg)
			}
			if j, ok := res.JSON.(command.PRTaskResult); !ok || j != tc.wantJSON {
				t.Errorf("JSON = %#v, want %#v", res.JSON, tc.wantJSON)
			}
		})
	}
}

// addFixWorktree gives the project a worktree on the pull request's head branch.
func addFixWorktree(f *prThreadFixture) {
	f.project.Projects[0].Worktrees = append(f.project.Projects[0].Worktrees, &v1.Worktree{Path: "/wt/fix-it", Branch: "fix/it"})
}

func TestPullRequestTaskNewWithThread(t *testing.T) {
	f := newPRThreadFixture(t)
	_, err := f.reg.Invoke(context.Background(), command.Context{}, "pr.task", map[string]string{"repo": "o/r", "number": "7", "kind": "checks", "thread": "s-1", "new": "true"})
	if !errors.Is(err, command.ErrInvalidArgs) || !strings.Contains(err.Error(), "new is for a new thread") {
		t.Fatalf("err = %v, want new refused beside thread", err)
	}
}

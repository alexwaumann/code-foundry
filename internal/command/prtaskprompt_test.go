package command

import (
	"fmt"
	"strings"
	"testing"
	"unicode/utf8"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

const (
	kReviewComment = v1.PullRequestCommentKind_PULL_REQUEST_COMMENT_KIND_REVIEW_COMMENT
	stateCR        = v1.PullRequestReviewState_PULL_REQUEST_REVIEW_STATE_CHANGES_REQUESTED
	stateApproved  = v1.PullRequestReviewState_PULL_REQUEST_REVIEW_STATE_APPROVED
)

func taskPR() *v1.PullRequest {
	return &v1.PullRequest{RepoSlug: "o/r", Number: 7, Title: "Fix `it`", Url: "https://github.com/o/r/pull/7",
		HeadRef: "fix/it", BaseRef: "main", Author: "dana"}
}

func inline(author, body, reviewID string, at int) *v1.PullRequestComment {
	c := review(author, body, "", kReviewComment, at)
	c.ReviewId = reviewID
	return c
}

// taskDetail has something for every kind.
func taskDetail() *v1.PullRequestDetail {
	cr := func(id, author, body string, at int) *v1.PullRequestComment {
		c := reviewIn(stateCR, author, body, at)
		c.Id = id
		return c
	}
	return &v1.PullRequestDetail{
		PullRequest: taskPR(),
		Checks: []*v1.CheckRun{
			{Name: "test", Workflow: "CI", Conclusion: v1.CheckConclusion_CHECK_CONCLUSION_FAILURE, CompletedAt: ts(5),
				Url: "https://github.com/o/r/actions/runs/123/job/456"},
			{Name: "lint", Workflow: "CI", Conclusion: v1.CheckConclusion_CHECK_CONCLUSION_SUCCESS, CompletedAt: ts(6)},
			{Name: "buildkite", Description: "Build #9 timed out", Conclusion: v1.CheckConclusion_CHECK_CONCLUSION_TIMED_OUT,
				StartedAt: ts(7), Url: "https://ci.example.com/b/9"},
			{Name: "e2e", Workflow: "CI", Conclusion: v1.CheckConclusion_CHECK_CONCLUSION_CANCELLED, CompletedAt: ts(1),
				Url: "https://github.com/o/r/actions/runs/124/job/457"},
		},
		Reviewers: []*v1.PullRequestReviewer{
			{Login: "alice", State: stateCR, SubmittedAt: ts(20)},
			{Login: "bob", State: stateApproved, SubmittedAt: ts(21)},
			{Login: "carol", State: stateCR, SubmittedAt: ts(10)},
		},
		Comments: []*v1.PullRequestComment{
			cr("rv1", "alice", "First pass", 2),
			cr("rv2", "alice", "Please rename @foo", 20),
			reviewIn(stateApproved, "bob", "LGTM", 21),
		},
		ReviewThreads: []*v1.PullRequestReviewThread{
			{Id: "PRRT_1", Path: "a.go", Line: 3, IsOutdated: true, Comments: []*v1.PullRequestComment{
				inline("alice", "rename this", "rv2", 19), inline("dana", "why?", "rv3", 22),
			}},
			{Id: "PRRT_2", Path: "b.go", Line: 9, IsResolved: true, Comments: []*v1.PullRequestComment{
				inline("alice", "typo", "rv2", 18),
			}},
			{Id: "PRRT_3", Path: "c.go", Comments: []*v1.PullRequestComment{inline("erin", "nit: <!-- x -->spacing", "rv4", 30)}},
		},
	}
}

// Each kind has a builder, and the follow-up of a push task on a fork still has the
// agent check out the branch.
func TestPRTaskKinds(t *testing.T) {
	if len(prTasks) != len(PRTaskKinds) {
		t.Fatalf("%d tasks, %d kinds", len(prTasks), len(PRTaskKinds))
	}
	d := taskDetail()
	d.PullRequest.IsCrossRepository = true
	for _, k := range PRTaskKinds {
		task, ok := prTasks[k]
		if !ok {
			t.Fatalf("kind %q has no task", k)
		}
		got := task.prompt(d, PRTaskOptions{})
		if !strings.Contains(got, "PR `o/r#7`, titled `Fix 'it'`, at `https://github.com/o/r/pull/7`.\nThe PR branch is `fix/it` targeting `main`.\n") {
			t.Errorf("%s does not name the pull request:\n%s", k, got)
		}
		if fork := strings.Contains(got, "on the contributor's fork (for example with `gh pr checkout 7 --repo o/r`)"); fork != task.push {
			t.Errorf("%s: fork checkout line %v, want %v", k, fork, task.push)
		}
	}
}

// Lists are capped like pr.fix.findings': at most maxFindings items, newest first,
// then how many were left out; one review's inline comments at maxFindings too.
func TestPRTaskPromptsCap(t *testing.T) {
	d := &v1.PullRequestDetail{PullRequest: taskPR()}
	for i := range 25 {
		d.Checks = append(d.Checks, &v1.CheckRun{Name: fmt.Sprintf("check%02d", i), Conclusion: v1.CheckConclusion_CHECK_CONCLUSION_FAILURE, CompletedAt: ts(i)})
		d.ReviewThreads = append(d.ReviewThreads, &v1.PullRequestReviewThread{Id: fmt.Sprintf("T%02d", i), Path: "a.go", Line: int32(i + 1),
			Comments: []*v1.PullRequestComment{inline("kim", fmt.Sprintf("thread%02d", i), "rv", i)}})
	}
	d.Reviewers = []*v1.PullRequestReviewer{{Login: "kim", State: stateCR}}
	rv := reviewIn(stateCR, "kim", "", 30)
	rv.Id = "rv"
	d.Comments = []*v1.PullRequestComment{rv}

	got := ChecksPRTaskPrompt(d, PRTaskOptions{})
	if !strings.Contains(got, "> check24 — failure\n") || !strings.Contains(got, "> check05 — failure\n5 more were omitted.\n") || strings.Contains(got, "check04") {
		t.Errorf("checks:\n%s", got)
	}
	got = ConversationsPRTaskPrompt(d, PRTaskOptions{})
	if !strings.Contains(got, "Conversation `T24`:") || !strings.Contains(got, "thread05\n5 more were omitted.\n") || strings.Contains(got, "T04") {
		t.Errorf("conversations:\n%s", got)
	}
	got = ReviewPRTaskPrompt(d, PRTaskOptions{})
	if !strings.Contains(got, "> a.go:20 — thread19\n> … 5 more inline comments\n") || strings.Contains(got, "thread20") {
		t.Errorf("review:\n%s", got)
	}
}

// The worst case of every kind stays far below MaxPRPromptBytes: every string at the
// rune cap in 4-byte runes, and more of everything than the caps allow.
func TestPRTaskPromptsWorstCase(t *testing.T) {
	huge := strings.Repeat("😀", 5000)
	d := &v1.PullRequestDetail{PullRequest: &v1.PullRequest{RepoSlug: huge, Number: 7, Title: huge, Url: huge, HeadRef: huge, BaseRef: huge, Author: huge}}
	for i := range 100 {
		d.Reviewers = append(d.Reviewers, &v1.PullRequestReviewer{Login: fmt.Sprint(i), State: stateCR})
		rv := reviewIn(stateCR, fmt.Sprint(i), huge, i)
		rv.Id = fmt.Sprint(i)
		d.Comments = append(d.Comments, rv)
		d.Checks = append(d.Checks, &v1.CheckRun{Name: huge, Workflow: huge, Description: huge, Url: huge, Conclusion: v1.CheckConclusion_CHECK_CONCLUSION_FAILURE})
	}
	for i := range 50 {
		var cs []*v1.PullRequestComment
		for j := range 20 {
			cs = append(cs, inline(huge, huge, "0", i*20+j))
		}
		d.ReviewThreads = append(d.ReviewThreads, &v1.PullRequestReviewThread{Id: huge, Path: huge, Line: 1, IsOutdated: true, Comments: cs})
	}
	for _, k := range PRTaskKinds {
		for _, o := range []PRTaskOptions{{Checkout: PRCheckout{Behind: 1 << 30, Dirty: true}}, {FollowUp: true}, {OffHead: true}} {
			got := prTasks[k].prompt(d, o)
			if len(got) > 128<<10 || !utf8.ValidString(got) {
				t.Errorf("%s %+v: worst-case prompt is %d bytes", k, o, len(got))
			}
		}
	}
}

// A check's log line names the repository its run URL is in, which need not be the pull
// request's; a URL whose owner or name has characters GitHub's do not gets no log line.
func TestChecksPromptRunRepository(t *testing.T) {
	check := func(url string) *v1.CheckRun {
		return &v1.CheckRun{Name: "test", Conclusion: v1.CheckConclusion_CHECK_CONCLUSION_FAILURE, Url: url}
	}
	tests := []struct {
		url, want string
	}{
		{"https://github.com/o/r/actions/runs/123/job/456", ">   log: `gh run view 123 --log-failed --repo o/r`"},
		{"https://github.com/ci-org/ci.repo_x/actions/runs/9", ">   log: `gh run view 9 --log-failed --repo ci-org/ci.repo_x`"},
		{"https://github.com/o`x/r/actions/runs/9", ""},
		{"https://github.com/o/r/actions/runs/9x", ""},
	}
	for _, tt := range tests {
		got := ChecksPRTaskPrompt(&v1.PullRequestDetail{PullRequest: taskPR(), Checks: []*v1.CheckRun{check(tt.url)}}, PRTaskOptions{})
		has := strings.Contains(got, ">   log:")
		if tt.want == "" && has || tt.want != "" && !strings.Contains(got, tt.want+"\n") {
			t.Errorf("url %q: prompt = %q, want log line %q", tt.url, got, tt.want)
		}
	}
}

// A forwarded task says, second, who sent it from which thread (the name in a code
// span, backticks neutralized) and that the sender is woken with the report; every kind.
func TestPRTaskPromptForwarded(t *testing.T) {
	tests := []struct {
		name string
		o    PRTaskOptions
		want string // the second line; "" for no forwarded line
	}{
		{name: "not forwarded", o: PRTaskOptions{FollowUp: true}},
		{name: "by the user", o: PRTaskOptions{FollowUp: true, ForwardedFrom: "Lead (s-1)", ForwardedByUser: true},
			want: "The user sent this task from thread `Lead (s-1)`, which has this PR through you; it is woken with your last message when you finish."},
		{name: "by an agent, a name with backticks", o: PRTaskOptions{FollowUp: true, ForwardedFrom: "Fix `x` @here (s-1)"},
			want: "This task was sent from thread `Fix 'x' ＠here (s-1)`, which has this PR through you; it is woken with your last message when you finish."},
		{name: "to a thread that cannot be woken", o: PRTaskOptions{FollowUp: true, ForwardedFrom: "Lead (s-1)", ForwardedByUser: true, ForwardedNoWake: true},
			want: "The user sent this task from thread `Lead (s-1)`, which has this PR through you."},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			for _, kind := range PRTaskKinds {
				lines := strings.Split(prTasks[kind].prompt(taskDetail(), tt.o), "\n")
				got := lines[1]
				if tt.want == "" {
					if strings.Contains(strings.Join(lines, "\n"), "sent this task") || strings.Contains(strings.Join(lines, "\n"), "task was sent") {
						t.Errorf("%s: a forwarded line without a forward: %q", kind, lines[1])
					}
					continue
				}
				if got != tt.want {
					t.Errorf("%s: line 2 = %q\nwant %q", kind, got, tt.want)
				}
			}
		})
	}
}

package pageop_test

import (
	"context"
	"reflect"
	"strings"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// onePullRequest is pageop.PullRequests for one of which the store has this.
type onePullRequest struct {
	pageop.PullRequests
	detail *v1.PullRequestDetail
	now    *v1.PullRequest
}

func (o onePullRequest) PullRequestSummary(context.Context, string, int) (*v1.PullRequest, error) {
	return o.now, nil
}

func (o onePullRequest) PullRequestDetail(context.Context, string, int) (*v1.PullRequestDetail, *v1.PullRequest, error) {
	return o.detail, o.now, nil
}

// detailAndSummary are pr.get of it, and its pullRequest alone as a page that selects only that
// reads it.
func detailAndSummary(t *testing.T, o onePullRequest) (pageapi.PullRequestDetail, pageapi.PullRequest) {
	t.Helper()
	d := deps()
	d.PullRequests = o
	m := manager(t, d)
	const target = `{"repo":"o/r","number":7}`
	res := m.ReadArtifactResource(t.Context(), "pr.get", target)
	// Not with every field: a person has what GitHub told of them, and of a pull request's author
	// that is the login. That none of the message's is missing is TestEveryFieldIsPublic's.
	if err := plugintest.CheckResult(pageapi.PRGet.Operation, res.Data, false); err != nil || res.Err != nil {
		t.Errorf("%v %v", err, res.Err)
	}
	return value[pageapi.PullRequestDetail](t, res), value[pageapi.PullRequestDetail](t, m.ReadArtifactResource(t.Context(), "pr.get", target, "pullRequest")).PullRequest
}

// pullRequest is what pr.get's row part reads, also after a push. What was read of the commit before it then
// stays under that commit's name.
func TestPullRequestDetail(t *testing.T) {
	was, is := strings.Repeat("a", 40), strings.Repeat("b", 40)
	for n := range 12 { // of each enum each value
		stored := plugintest.Fill(&v1.PullRequestDetail{}, n)
		stored.PullRequest.HeadSha = was
		now := proto.CloneOf(stored.PullRequest)

		detail, summary := detailAndSummary(t, onePullRequest{detail: stored, now: now})
		if !reflect.DeepEqual(detail.PullRequest, summary) || !detail.Commit.Current {
			t.Errorf("the pull request is %+v, want %+v", detail.PullRequest, summary)
		}
		// All that the two have under one name is the same.
		c := detail.Commit
		if c.SHA != summary.Head.SHA || c.BaseSHA != summary.Base.SHA || c.Checks.CheckRollup != *summary.Checks ||
			c.Additions != summary.Additions || c.Deletions != summary.Deletions || c.ChangedFiles != summary.ChangedFiles ||
			c.Mergeable != summary.Mergeable || c.MergeStatus != summary.MergeStatus {
			t.Errorf("the commit has %+v and the pull request %+v", c, summary)
		}

		now.HeadSha, now.BaseSha, now.Title, now.Additions, now.Revision = is, is, "Retitled", now.Additions+1, now.Revision+1
		now.Checks.Passed++
		pushed, summary := detailAndSummary(t, onePullRequest{detail: stored, now: now})
		if !reflect.DeepEqual(pushed.PullRequest, summary) || pushed.PullRequest.Head.SHA != is || pushed.PullRequest.Title != "Retitled" {
			t.Errorf("after a push the pull request is %+v, want %+v", pushed.PullRequest, summary)
		}
		want := detail.Commit
		want.Current = false
		if !reflect.DeepEqual(pushed.Commit, want) || want.SHA != was || len(want.Checks.Items) == 0 || len(want.Commits.Items) == 0 {
			t.Errorf("after a push the commit has %+v, want %+v", pushed.Commit, want)
		}
		pushed.PullRequest, pushed.Commit = detail.PullRequest, detail.Commit
		if !reflect.DeepEqual(pushed, detail) {
			t.Errorf("the push moved something else: %+v", pushed)
		}
	}
}

// A pull request without checks that changed a moment ago may still get them, which pr.get says
// whichever part is read; the commit before a push gets no more.
func TestPullRequestDetailChecksMayAppear(t *testing.T) {
	changed := time.Now().Add(-10 * time.Second).UTC()
	stored := &v1.PullRequestDetail{PullRequest: &v1.PullRequest{RepoSlug: "o/r", Number: 7, HeadSha: strings.Repeat("a", 40),
		State: v1.PullRequestState_PULL_REQUEST_STATE_OPEN, UpdatedAt: timestamppb.New(changed)}}
	now := proto.CloneOf(stored.PullRequest)
	detail, _ := detailAndSummary(t, onePullRequest{detail: stored, now: now})
	if got := detail.Commit.Checks.MayAppearUntil; !got.Equal(changed.Add(2 * time.Minute)) {
		t.Errorf("until %v, want two minutes after %v", got, changed)
	}
	now.HeadSha = strings.Repeat("b", 40)
	detail, _ = detailAndSummary(t, onePullRequest{detail: stored, now: now})
	if got := detail.Commit.Checks.MayAppearUntil; !got.IsZero() {
		t.Errorf("of the commit before: %v", got)
	}
}

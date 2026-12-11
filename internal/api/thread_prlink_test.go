package api

import (
	"context"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// LinkPullRequest with review goes to the store's LinkReviewPullRequest, and the link's
// role, head and time are on the answer and the thread; without it a plain link has none.
func TestLinkPullRequestReview(t *testing.T) {
	fake, c := newThreadServer(t)
	at := time.UnixMilli(1_700_000_000_000)
	fake.Now = func() time.Time { return at }
	fake.Put(thread.Thread{ID: "s1", State: thread.StateConnected})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	plain, err := c.LinkPullRequest(ctx, connect.NewRequest(&v1.LinkThreadPullRequestRequest{Id: "s1", PullRequest: "o/r#4"}))
	if err != nil {
		t.Fatal(err)
	}
	if l := plain.Msg.GetLink(); l.GetRole() != v1.LinkedPullRequestRole_LINKED_PULL_REQUEST_ROLE_UNSPECIFIED || l.GetReviewHeadSha() != "" || l.GetReviewedAt() != nil {
		t.Errorf("plain link = %v; want no review", l)
	}
	res, err := c.LinkPullRequest(ctx, connect.NewRequest(&v1.LinkThreadPullRequestRequest{Id: "s1", PullRequest: "o/r#5", Review: true, ReviewHeadSha: "abc123"}))
	if err != nil {
		t.Fatal(err)
	}
	l := res.Msg.GetLink()
	if !res.Msg.GetLinked() || l.GetRole() != v1.LinkedPullRequestRole_LINKED_PULL_REQUEST_ROLE_REVIEW || l.GetReviewHeadSha() != "abc123" || !l.GetReviewedAt().AsTime().Equal(at) {
		t.Errorf("review link = %v, linked %v; want a new review of abc123 at %v", l, res.Msg.GetLinked(), at)
	}
	ls := res.Msg.GetThread().GetLinkedPullRequests()
	if len(ls) != 2 || ls[1].GetRole() != v1.LinkedPullRequestRole_LINKED_PULL_REQUEST_ROLE_REVIEW || ls[1].GetReviewHeadSha() != "abc123" {
		t.Errorf("thread's links = %v; want the review second", ls)
	}
	if got := fake.Calls(); len(got) == 0 || got[len(got)-1] != "LinkReviewPullRequest s1 o/r#5 abc123" {
		t.Errorf("calls = %v", got)
	}
}

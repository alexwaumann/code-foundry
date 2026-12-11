package thread

import (
	"context"
	"slices"
	"strconv"
	"strings"
)

// A review thread that subscribed itself to its pull request's pushes (thread.subscribe
// --until head_pushed) takes each push it is woken for: once the wake was sent, the new
// head is recorded on its review link (LinkReviewPullRequest), so the bell sees the push
// as taken and posts no "Review again" card for it (docs/notes/notifications-github.md).
// A wake the limit dropped, or one never sent, records nothing. Nothing subscribes a
// thread on its own: a review thread re-reviews a push only when it asked to be woken.

// reviewPushAfter is what a head_pushed wake of sub about p does once it was sent, matched
// the changes it fired on: record the pushed head on the subscriber's review link to p.
// Nil for another condition, or with no head to record.
func (m *Manager) reviewPushAfter(sub Subscription, matched []PullRequestChange, p PullRequestInfo) func(context.Context) {
	if sub.Condition != CondHeadPushed || len(matched) == 0 {
		return nil
	}
	head := p.HeadSHA
	for _, ch := range matched {
		if ch.Kind == PRChangeHeadPushed && ch.NewHeadSHA != "" {
			head = ch.NewHeadSHA
		}
	}
	if strings.TrimSpace(head) == "" || p.Slug == "" || p.Number <= 0 {
		return nil
	}
	subscriber, slug, number := sub.SubscriberID, p.Slug, p.Number
	return func(ctx context.Context) { m.takeReviewPush(ctx, subscriber, slug, number, head) }
}

// takeReviewPush records head on thread id's review link to the pull request (slug,
// number), when it has one whose recorded head differs; a thread without a review link
// to it is left as it is (the wake is all it gets).
func (m *Manager) takeReviewPush(ctx context.Context, id, slug string, number int, head string) {
	t, err := m.Get(ctx, id)
	if err != nil {
		return
	}
	url := pullRequestURL(slug, number)
	i := slices.IndexFunc(t.LinkedPullRequests, func(l LinkedPullRequest) bool {
		return l.Role == LinkReview && SamePullRequestURL(l.URL, url)
	})
	if i < 0 || strings.EqualFold(t.LinkedPullRequests[i].ReviewHeadSHA, head) {
		return
	}
	l := t.LinkedPullRequests[i]
	if _, _, _, err := m.LinkReviewPullRequest(ctx, id, l.Slug+"#"+strconv.Itoa(l.Number), head); err != nil {
		m.log.Warn("record the pushed head on the review link", "thread", id, "pr", l.URL, "head", head, "err", err)
	}
}

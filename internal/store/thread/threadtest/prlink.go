package threadtest

import (
	"context"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// LinkPullRequest records "LinkPullRequest <id> <ref>" and links the pull request by
// hand like the store (thread.ParsePullRequestLink, deduplicated by URL ignoring case,
// LinkedAt Now). A known URL changes nothing and publishes nothing. No propagation up
// the CreatedBy chain.
func (f *Fake) LinkPullRequest(_ context.Context, id, ref string) (thread.Thread, thread.LinkedPullRequest, bool, error) {
	f.mu.Lock()
	if err := f.record(fmt.Sprintf("LinkPullRequest %s %s", id, strings.TrimSpace(ref))); err != nil {
		f.mu.Unlock()
		return thread.Thread{}, thread.LinkedPullRequest{}, false, err
	}
	slug, n, err := thread.ParsePullRequestLink(ref)
	var s thread.Thread
	if err == nil {
		s, err = f.get(id)
	}
	if err != nil {
		f.mu.Unlock()
		return thread.Thread{}, thread.LinkedPullRequest{}, false, err
	}
	l := thread.LinkedPullRequest{Slug: slug, Number: n, URL: "https://github.com/" + slug + "/pull/" + strconv.Itoa(n), Source: thread.LinkManual}
	if i := slices.IndexFunc(s.LinkedPullRequests, func(x thread.LinkedPullRequest) bool { return thread.SamePullRequestURL(x.URL, l.URL) }); i >= 0 {
		f.mu.Unlock()
		return s, s.LinkedPullRequests[i], false, nil
	}
	l.LinkedAt = f.Now()
	s.LinkedPullRequests = append(slices.Clip(s.LinkedPullRequests), l)
	f.byID[id] = s
	f.rebuild()
	f.mu.Unlock()
	bus.Publish[thread.Event](f.bus, thread.Updated{Thread: s})
	return s, l, true, nil
}

// UnlinkPullRequest records "UnlinkPullRequest <id> <ref>" and takes the link out like the
// store, published when the thread had it. Nothing keeps it off here.
func (f *Fake) UnlinkPullRequest(_ context.Context, id, ref string) (thread.Thread, bool, error) {
	f.mu.Lock()
	if err := f.record(fmt.Sprintf("UnlinkPullRequest %s %s", id, strings.TrimSpace(ref))); err != nil {
		f.mu.Unlock()
		return thread.Thread{}, false, err
	}
	slug, n, err := thread.ParsePullRequestLink(ref)
	var s thread.Thread
	if err == nil {
		s, err = f.get(id)
	}
	if err != nil {
		f.mu.Unlock()
		return thread.Thread{}, false, err
	}
	url := "https://github.com/" + slug + "/pull/" + strconv.Itoa(n)
	i := slices.IndexFunc(s.LinkedPullRequests, func(x thread.LinkedPullRequest) bool { return thread.SamePullRequestURL(x.URL, url) })
	if i < 0 {
		f.mu.Unlock()
		return s, false, nil
	}
	s.LinkedPullRequests = slices.Delete(slices.Clone(s.LinkedPullRequests), i, i+1)
	f.byID[id] = s
	f.rebuild()
	f.mu.Unlock()
	bus.Publish[thread.Event](f.bus, thread.Updated{Thread: s})
	return s, true, nil
}

// LinkReviewPullRequest records "LinkReviewPullRequest <id> <ref> <head>" and links the
// pull request as a review like the store: linked by hand when new, then Role
// LinkReview, ReviewHeadSHA head (an empty head keeps the recorded one) and ReviewedAt
// Now, published. No propagation up the CreatedBy chain, no source change.
func (f *Fake) LinkReviewPullRequest(_ context.Context, id, ref, head string) (thread.Thread, thread.LinkedPullRequest, bool, error) {
	f.mu.Lock()
	if err := f.record(fmt.Sprintf("LinkReviewPullRequest %s %s %s", id, strings.TrimSpace(ref), head)); err != nil {
		f.mu.Unlock()
		return thread.Thread{}, thread.LinkedPullRequest{}, false, err
	}
	slug, n, err := thread.ParsePullRequestLink(ref)
	var s thread.Thread
	if err == nil {
		s, err = f.get(id)
	}
	if err != nil {
		f.mu.Unlock()
		return thread.Thread{}, thread.LinkedPullRequest{}, false, err
	}
	now := f.Now()
	l := thread.LinkedPullRequest{Slug: slug, Number: n, URL: "https://github.com/" + slug + "/pull/" + strconv.Itoa(n), Source: thread.LinkManual, LinkedAt: now}
	links := slices.Clone(s.LinkedPullRequests)
	i := slices.IndexFunc(links, func(x thread.LinkedPullRequest) bool { return thread.SamePullRequestURL(x.URL, l.URL) })
	linked := i < 0
	if linked {
		links, i = append(links, l), len(links)
	}
	links[i].Role, links[i].ReviewedAt = thread.LinkReview, now
	if head != "" {
		links[i].ReviewHeadSHA = head
	}
	s.LinkedPullRequests = links
	f.byID[id] = s
	f.rebuild()
	f.mu.Unlock()
	bus.Publish[thread.Event](f.bus, thread.Updated{Thread: s})
	return s, links[i], linked, nil
}

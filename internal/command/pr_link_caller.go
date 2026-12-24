package command

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// A pull request a command opens (pr.create, which also answers with the branch's open
// one; pr.revert) is linked to the thread that it is for, the way thread.pr.link links one:
// deduplicated by URL, never removed, copied up the CreatedBy chain. The thread is
// Context.ActiveThreadID: the thread whose CLI ran the command, unless that named another or
// none (--context-thread=), or the thread selected in the app. No thread, no link.

// ThreadLink is what linking an opened pull request to the calling thread did, in
// pr.create's --json as "threadLink".
type ThreadLink struct {
	ThreadID string `json:"threadId"`
	// Linked is false when the thread had the pull request already (or the link failed).
	Linked bool   `json:"linked"`
	Repo   string `json:"repo,omitempty"`
	Number int32  `json:"number,omitempty"`
	URL    string `json:"url"`
	// Error is why the link failed. The pull request exists all the same.
	Error string `json:"error,omitempty"`
}

// linkCallerPR links the pull request at url to the thread that uctx is about with b. It returns
// the line the command's message gets ("" and nil when there is no thread, no URL or no
// backend) and the link for its JSON. A failed link is logged and reported in the line,
// never returned: the pull request is open either way.
func linkCallerPR(ctx context.Context, b PullRequestLinkBackend, uctx Context, url string) (string, *ThreadLink) {
	id := uctx.ActiveThreadID
	if b == nil || id == "" || url == "" {
		return "", nil
	}
	res, err := b.LinkPullRequest(ctx, connect.NewRequest(&v1.LinkThreadPullRequestRequest{Id: id, PullRequest: url}))
	if err != nil {
		slog.Warn("link the opened pull request to the calling thread", "thread", id, "pr", url, "err", err)
		msg := err.Error()
		if ce := (*connect.Error)(nil); errors.As(err, &ce) {
			msg = ce.Message()
		}
		return fmt.Sprintf("could not link %s to thread %s: %s", url, id, msg), &ThreadLink{ThreadID: id, URL: url, Error: msg}
	}
	l, th := res.Msg.GetLink(), res.Msg.GetThread()
	link := &ThreadLink{ThreadID: cmp.Or(th.GetId(), id), Linked: res.Msg.GetLinked(), Repo: l.GetSlug(), Number: l.GetNumber(), URL: cmp.Or(l.GetUrl(), url)}
	if !link.Linked {
		return fmt.Sprintf("thread %s already has %s#%d linked", threadLabel(th), l.GetSlug(), l.GetNumber()), link
	}
	return fmt.Sprintf("linked %s#%d to thread %s", l.GetSlug(), l.GetNumber(), threadLabel(th)), link
}

// withThreadLink adds the link line to a command's message, after a newline.
func withThreadLink(r Result, line string, link *ThreadLink) Result {
	if link != nil {
		r.Message += "\n" + line
	}
	return r
}

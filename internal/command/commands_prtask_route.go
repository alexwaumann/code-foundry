package command

import (
	"context"
	"fmt"
	"slices"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// pr.task without --thread and --new: the task goes where the rule says (prwork.go), the
// same answer that pr.get's work gives the same caller (prWorkCaller).

// prWorkCaller is who asks where a task goes: the thread that asks (the one the window shows,
// or a page's) and the thread whose agent asks, which is never a candidate.
func prWorkCaller(uctx Context) (asker, self string) {
	if uctx.Agent {
		self = uctx.Thread
	}
	return uctx.ActiveThreadID, self
}

// prWorkThreads are the threads that link the pull request (number, under any of slugs), as the
// rule reads them.
func (d PullRequestThreadDeps) prWorkThreads(ctx context.Context, slugs []string, n int) ([]PRWorkThread, error) {
	res, err := d.Thread.List(ctx, connect.NewRequest(&v1.ListThreadsRequest{Filter: &v1.ThreadFilter{All: true}}))
	if err != nil {
		return nil, wrapStep("list threads", err)
	}
	all := res.Msg.GetThreads()
	ids := make(map[string]bool, len(all))
	for _, t := range all {
		ids[t.GetId()] = true
	}
	return PRWorkThreads(all, func(id string) bool { return ids[id] }, slugs, n), nil
}

// prWorkTries bounds how often routePRTask chooses again after the thread it chose went.
const prWorkTries = 3

// routePRTask hands the task to where the rule sends it: a new thread, a thread it is sent into,
// or, for a review that a thread has of this head already, that thread, with nothing sent. A
// thread that is gone or was archived by the time of the send is left out and the rule asked
// again, rather than the task failing: the caller asked for the work to be done, not for that
// thread. The thread that asks counts even when archived, as the rule has it: the user's send
// takes it out of the archive.
func (d PullRequestThreadDeps) routePRTask(ctx context.Context, uctx Context, a Args, s string, n int, task prTask, detail *v1.PullRequestDetail) (Result, error) {
	slugs := prTaskSlugs(s, detail.GetPullRequest().GetRepoSlug())
	threads, err := d.prWorkThreads(ctx, slugs, n)
	if err != nil {
		return Result{}, err
	}
	asker, self := prWorkCaller(uctx)
	head := detail.GetPullRequest().GetHeadSha()
	for range prWorkTries {
		goes := RoutePRWork(PRWorkInput{Head: head, Asker: asker, Self: self, Threads: threads}).Route(task.review).Goes
		if goes.Thread == "" {
			break
		}
		th, err := d.Thread.Get(ctx, goes.Thread, false)
		if _, removed := removedFrom(err); removed || err == nil && th.GetArchivedAt() != nil && !goes.Asker {
			threads = slices.DeleteFunc(threads, func(t PRWorkThread) bool { return t.ID == goes.Thread })
			continue
		}
		if err != nil {
			return Result{}, wrapStep("find thread "+goes.Thread, err)
		}
		if goes.Opens {
			at := "this head"
			if head != "" {
				at += " (" + shortSHA(head) + ")"
			}
			return Result{
				Message: fmt.Sprintf("Already reviewed at %s in %s: nothing was sent", at, threadLabel(th)),
				JSON:    PRTaskResult{ThreadID: th.GetId(), Opened: true},
			}, nil
		}
		return d.sendPRTask(ctx, uctx, th.GetId(), slugs, n, task, detail)
	}
	return d.startPRTask(ctx, uctx, a, s, n, task, detail)
}

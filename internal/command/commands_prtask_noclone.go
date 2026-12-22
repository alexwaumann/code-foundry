package command

import (
	"context"
	"fmt"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// pr.task --clone=false: a review-request of a repository that no project is a clone of
// starts a thread with no project rather than cloning it. The bell's "Review in new
// thread" passes it (docs/notes/notifications-github.md): a review request from any
// repository on GitHub must not clone it into the projects folder unasked. The thread
// reads the pull request through gh, and is still linked to it as a review. With a
// clone, it changes nothing: the thread starts in the worktree on the head branch.

var prTaskCloneArg = ArgSpec{Name: "clone", Type: Bool,
	Description: "Clone the repository when no project is a clone of it (default); false, for review-request only: start the thread with no project then"}

// checkPRTaskNoClone refuses --clone=false for a task that changes the branch: it needs a
// checkout.
func checkPRTaskNoClone(a Args, task prTask) error {
	if turnedOff(a, "clone") && !task.review {
		return InvalidArg("clone", "--clone=false is for review-request: the other tasks push, which needs a checkout")
	}
	return nil
}

// startPRTaskNoProject starts the review thread with no project (in the home directory),
// focused unless focus is false, and links it as a review.
func (d PullRequestThreadDeps) startPRTaskNoProject(ctx context.Context, a Args, s string, n int, task prTask, detail *v1.PullRequestDetail) (Result, error) {
	prompt := task.prompt(detail, PRTaskOptions{NoCheckout: true})
	if err := checkPRPromptSize(n, prompt); err != nil {
		return Result{}, err
	}
	created, err := d.Thread.Create(ctx, connect.NewRequest(&v1.CreateThreadRequest{
		NoProject: true, Model: a.String("model"), Effort: a.String("effort"),
		ModelDefaulted:  a.String("model") != "" && !a.Given("model"),
		EffortDefaulted: a.String("effort") != "" && !a.Given("effort"),
		InitialPrompt:   prompt,
	}))
	if err != nil {
		return Result{}, wrapStep("start thread", err)
	}
	th := created.Msg.GetThread()
	focusCreated(d.Emitter, a, th)
	return d.markReview(ctx, Result{
		Message: fmt.Sprintf("Started thread %s for PR #%d with no project (no project is a clone of %s)", threadLabel(th), n, s),
		JSON:    PRTaskResult{ThreadID: th.GetId()},
	}, task, th, detail, ""), nil
}

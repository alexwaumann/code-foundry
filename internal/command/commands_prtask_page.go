package command

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// pr.task from a page: the pull request page's buttons hand the task over at once, with no
// dialog of the app's in between. What a page may do with it is what thread.new and thread.send
// let it do already, and no more:
//
//   - Only its call just after the user's click in it runs (AfterClick): a plugin's backend does
//     not call it, as it does not call thread.pr.link.
//   - It speaks to a thread in the user's name, as thread.send does (AnswersForUser).
//   - A thread that it starts and that would run looser than the page's thread asks first
//     (prTaskAsk), as thread.new's does; a plugin's page asks nothing, as for thread.new.
//   - It gives the pull request, the kind, the thread that the user picked in it (a whole id) or
//     new, and for ask the question that the user typed in it (text), as thread.new takes a
//     page's prompt. Nothing of how a thread runs: worktree, model, effort, focus and clone are
//     the command line's. A thread that it starts is not focused: the page stays, and says where
//     the task went.
//   - It never clones a repository, as thread.new does not: that is the user's to do in the Add
//     Project dialog. A review of a repository that no project is a clone of starts with no
//     project, as --clone=false does, and a task that pushes is refused (pagePRTaskNoClone).

// prTaskPageArgs are pr.task's arguments that a page gives.
var prTaskPageArgs = []string{"repo", "number", "kind", "text", "thread", "new"}

// fromPage reports a page's call, a plugin's page's or an HTML page's.
func fromPage(uctx Context) bool {
	return uctx.Origin == OriginPage || uctx.Origin == OriginPlugin
}

// checkPagePRTask refuses a page's call that no click in it started, and a thread that it names
// by less than its whole id: a command takes the end of an id for the whole, which could be
// another thread. It returns the args the call runs with: a thread that a page's call starts is
// not focused, as the page stays and says where the task went.
func checkPagePRTask(uctx Context, a Args) (Args, error) {
	if !fromPage(uctx) {
		return a, nil
	}
	if !uctx.AfterClick {
		return a, Failed(pageapi.Errorf(pageapi.Gesture, "pr.task from a page takes the user's click: a plugin's backend does not call it"))
	}
	if id := a.String("thread"); a.Given("thread") && (len(id) < 3 || !strings.HasPrefix(id, "s-") || strings.ContainsAny(id, " ,\t\r\n")) {
		return a, InvalidArg("thread", "expected a thread's whole id")
	}
	return a.with("focus", false), nil
}

// pagePRTaskNoClone is what a page's task does where a thread would clone the repository first:
// a review starts with no project; a task that pushes is refused, as it needs a checkout that only
// the user's own Add Project makes.
func (d PullRequestThreadDeps) pagePRTaskNoClone(ctx context.Context, uctx Context, a Args, s string, n int, task prTask, detail *v1.PullRequestDetail) (Result, error) {
	if task.review {
		return d.startPRTaskNoProject(ctx, uctx, a, s, n, task, detail)
	}
	canon := detail.GetPullRequest().GetRepoSlug()
	if canon == "" {
		canon = s
	}
	return Result{}, Failed(pageapi.Errorf(pageapi.Failed,
		"no project is a clone of %s, and a page clones nothing: add it as a project first (project.add with ask, from github, repo %s), then hand #%d over again", canon, canon, n))
}

// prTaskAsk is pr.task's question: before a call that starts a thread that would run looser than
// the caller's own, as thread.new asks (looserAsk). A task sent into a thread asks nothing, as
// thread.send does not; where the rule sends a task, it is worked out, and the yes then starts the
// thread that the card says.
func prTaskAsk(d PullRequestThreadDeps) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, uctx Context, a Args) (*request.Ask, error) {
		// A thread's own call asks nothing, as before pages could call: holding an agent to
		// thread.new's rule as well is a change of its own.
		if !fromPage(uctx) {
			return nil, nil
		}
		if d.Gh == nil || d.Thread == nil {
			return nil, connect.NewError(connect.CodeUnimplemented, errors.New("pr.task has no GitHub or thread store here"))
		}
		task, ok := prTasks[a.String("kind")]
		if !ok || a.String("thread") != "" {
			return nil, nil // a kind that Run refuses, or a send into that thread
		}
		ask := looserAsk(ctx, d.Thread, uctx, a, v1.PermissionMode_PERMISSION_MODE_UNSPECIFIED, "pr.task", "Start a thread", "Start thread")
		if ask == nil {
			return nil, nil
		}
		if task.own == nil && !prTaskFresh(a) {
			starts, err := d.routesToNewThread(ctx, uctx, a, task)
			if err != nil {
				return nil, unworkable("where the task goes", err)
			}
			if !starts {
				return nil, nil
			}
			ask.Call.Args["new"] = "true"
		}
		what := strings.TrimSpace(a.String("repo")) + fmt.Sprintf(" #%d", a.Int("number"))
		ask.Note = sentences(ask.Note, "It works on "+legible(what)+".")
		return ask, nil
	}
}

// routesToNewThread reports whether the rule (prwork.go) sends the task to a new thread, as
// routePRTask would at once.
func (d PullRequestThreadDeps) routesToNewThread(ctx context.Context, uctx Context, a Args, task prTask) (bool, error) {
	s, n := strings.TrimSpace(a.String("repo")), a.Int("number")
	detail, err := d.readPR(ctx, s, n, false)
	if err != nil {
		return false, err
	}
	threads, err := d.prWorkThreads(ctx, prTaskSlugs(s, detail.GetPullRequest().GetRepoSlug()), n)
	if err != nil {
		return false, err
	}
	asker, self := prWorkCaller(uctx)
	goes := RoutePRWork(PRWorkInput{Head: detail.GetPullRequest().GetHeadSha(), Asker: asker, Self: self, Threads: threads}).Route(task.review).Goes
	return goes.Thread == "", nil
}

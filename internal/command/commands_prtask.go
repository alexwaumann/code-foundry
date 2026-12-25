package command

import (
	"cmp"
	"context"
	"fmt"
	"math"
	"reflect"
	"slices"
	"strings"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// pr.task: give an agent something to do about a pull request. It reads the pull request and
// builds the prompt for the kind (prtaskprompt.go, prprompt.go). ask, explain and findings start
// a thread of their own, as the pull request's menu does (startPRThread). The other kinds, what
// the readiness rows offer, go into an existing thread (--thread, as thread.send: mid-turn when
// the thread works), or start a thread in the worktree on the pull request's head branch,
// cloning the repository first when no project is a clone of it (--new). Without either, the
// rule in prwork.go chooses, as pr.get's work says it would.

// prTask is one pr.task kind.
type prTask struct {
	// own starts a thread of its own (ask, explain, findings), which nothing is sent into;
	// nil for the kinds below, which can go into a thread.
	own    func(d PullRequestThreadDeps, ctx context.Context, uctx Context, a Args) (Result, error)
	prompt func(*v1.PullRequestDetail, PRTaskOptions) string
	// title is the task in a few words, for a forward's note and wake ("Fix the
	// failing checks").
	title string
	// push: the task changes the branch and pushes it (placement prThreadFix: a fork's
	// head must already be checked out somewhere); otherwise it only reads
	// (prThreadReview). Push tasks also refresh the detail first.
	push bool
	// review: the thread the task goes to gets the pull request linked as a review of
	// its head (commands_prtask_review.go), and a thread that reviewed an earlier head
	// gets a re-review scoped to what changed since (PRTaskOptions.ReviewedSince).
	review bool
}

// prTasks are pr.task's kinds by name; PRTaskKinds lists them in help order.
var prTasks = map[string]prTask{
	"ask": {own: func(d PullRequestThreadDeps, ctx context.Context, uctx Context, a Args) (Result, error) {
		q := sanitizeQuestion(a.String("text"))
		if q == "" {
			return Result{}, InvalidArg("text", "ask needs the question as text")
		}
		return d.startPRThread(ctx, uctx, a, prThreadRead, func(d *v1.PullRequestDetail, _ PRCheckout) string {
			return AskPRPrompt(prPromptInfo(d.GetPullRequest()), q)
		})
	}},
	"explain": {own: func(d PullRequestThreadDeps, ctx context.Context, uctx Context, a Args) (Result, error) {
		return d.startPRThread(ctx, uctx, a, prThreadRead, func(d *v1.PullRequestDetail, _ PRCheckout) string {
			return ExplainPRPrompt(prPromptInfo(d.GetPullRequest()))
		})
	}},
	"findings": {own: func(d PullRequestThreadDeps, ctx context.Context, uctx Context, a Args) (Result, error) {
		return d.startPRThread(ctx, uctx, a, prThreadFix, FixFindingsPRPrompt)
	}},
	"review":        {prompt: ReviewRequestPRTaskPrompt, title: "Review it (read-only)", review: true},
	"checks":        {prompt: ChecksPRTaskPrompt, title: "Fix the failing checks", push: true},
	"changes":       {prompt: ReviewPRTaskPrompt, title: "Address the requested changes", push: true},
	"conversations": {prompt: ConversationsPRTaskPrompt, title: "Address the unresolved conversations", push: true},
	"conflicts":     {prompt: ConflictsPRTaskPrompt, title: "Resolve the conflicts", push: true},
	"behind":        {prompt: BehindPRTaskPrompt, title: "Bring the branch up to date", push: true},
}

// PRTaskKinds are pr.task's kind values.
var PRTaskKinds = []string{"ask", "explain", "review", "findings", "checks", "changes", "conversations", "conflicts", "behind"}

// PRTaskResult is pr.task's result JSON.
type PRTaskResult struct {
	// ThreadID is the thread the task went to: the --thread one (or the thread its link
	// to the pull request came through, ViaThreadID), or the new one.
	ThreadID string `json:"threadId"`
	// ViaThreadID is the --thread thread when the task was forwarded from it to the
	// thread that owns its link to the pull request (ThreadID).
	ViaThreadID string `json:"viaThreadId,omitempty"`
	// Sent: the task went into an existing thread as a message; false when a thread was
	// started for it.
	Sent bool `json:"sent"`
	// Ordinal is the sent message's item ordinal (thread wait --after takes it); 0 when
	// a thread was started.
	Ordinal int64 `json:"ordinal,omitempty"`
	// ProjectID and WorktreePath are where a new thread runs (empty when Sent).
	ProjectID    string `json:"projectId,omitempty"`
	WorktreePath string `json:"worktreePath,omitempty"`
	// CreatedWorktree: a worktree was created on the head branch for the new thread.
	CreatedWorktree bool `json:"createdWorktree,omitempty"`
	// Cloned: no project was a clone of the repository, so it was cloned first.
	Cloned bool `json:"cloned,omitempty"`
	// ReviewHeadSHA is, for review, the head commit the thread was linked as a
	// review of; "" when the link failed (ReviewLinkError says why) or for another kind.
	ReviewHeadSHA   string `json:"reviewHeadSha,omitempty"`
	ReviewLinkError string `json:"reviewLinkError,omitempty"`
	// ReviewedSince is, for a review sent into a thread that reviewed an earlier
	// head, that head: the prompt was a re-review of ReviewedSince..ReviewHeadSHA.
	ReviewedSince string `json:"reviewedSince,omitempty"`
	// Opened: a review that nobody sent anywhere (no --thread, no --new) found ThreadID
	// already handed this head, so nothing was sent (Sent is false) and nothing started.
	Opened bool `json:"opened,omitempty"`
}

// prTaskCommand is pr.task, registered with the other pull request thread commands.
func prTaskCommand(d PullRequestThreadDeps, slug, number, worktree, model, effort ArgSpec) Command {
	args := []ArgSpec{slug, number,
		{Name: "kind", Type: Enum, Enum: PRTaskKinds, Required: true, Positional: true,
			Description: "ask, explain, review (read-only), findings, checks, changes (requested), conversations (unresolved review threads), conflicts, or behind (update with the base)"},
		{Name: "text", Type: String, Description: "The question, for ask"},
		{Name: "pick", Type: Bool, Description: "The user picks the thread in the app's window: what a page's pr.task does"},
		{Name: "thread", Type: String, ID: ThreadID,
			Description: "Send the task into this thread (as thread.send: mid-turn while it works); not for ask, explain and findings. " +
				"When its link to the pull request came from a thread it created, the task goes to that thread instead, " +
				"and this one gets a note and one wake when that thread settles" + IDHelp},
		{Name: "new", Type: Bool,
			Description: "Start a thread for it, wherever it would go otherwise; worktree, model, effort, focus and clone do too. " +
				"Without thread or new it goes where pr.get's work says: into the thread that asks when that links the pull request (never an agent's own), " +
				"to the review thread for a review, else to a new thread"},
		worktree, model, effort, createdFocusArg, prTaskCloneArg,
	}
	// A page gives only the pull request and the kind: the user picks the thread (pick), and
	// what is said to it and how it runs are between the user and the app.
	for i, a := range args {
		if !slices.Contains([]string{"repo", "number", "kind", "pick"}, a.Name) {
			args[i].CLIOnly = true
		}
	}
	return Command{
		Name:      "pr.task",
		JSON:      reflect.TypeFor[PRTaskResult](),
		NoPalette: true,
		Title:     "Hand Pull Request Task to Thread",
		Description: "Give an agent something to do about a pull request. ask (the question in text), explain (for a first-time reviewer) and findings " +
			"(fix the unresolved review comments and failing checks) start a thread of their own. The others are what the pull request needs: " +
			"review it (read-only), fix the failing checks, address the requested changes or the unresolved conversations, resolve conflicts, " +
			"or bring the branch up to date. With thread they are sent into that thread like thread.send. With new a thread starts in the worktree on the pull request's " +
			"branch (created if needed), cloning the repository as a project first when none is, or in the given worktree. Without either they go where pr.get's work says, " +
			"and a review that a thread already has of this head is not sent again: the answer names that thread (opened).",
		Category: "Pull Request",
		Args:     args,
		// The kinds that were commands of their own keep their titles, so that a failure's toast
		// still says what failed. A key gives no number, so none runs them.
		Rows: []Row{
			{Args: map[string]string{"kind": "ask"}, Title: "Ask About Pull Request", NoPalette: true, NoKeybinding: true},
			{Args: map[string]string{"kind": "explain"}, Title: "Explain Pull Request", NoPalette: true, NoKeybinding: true},
			{Args: map[string]string{"kind": "findings"}, Title: "Fix Pull Request Findings", NoPalette: true, NoKeybinding: true},
		},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			if err := checkPullRequestArgs(a); err != nil {
				return Result{}, err
			}
			kind := a.String("kind")
			task, ok := prTasks[kind]
			if !ok {
				return Result{}, InvalidArg("kind", "kind must be one of %s", strings.Join(PRTaskKinds, ", "))
			}
			if a.Bool("pick") {
				return Result{}, InvalidArg("pick", "the user picks the thread in the app's window, from a page's pr.task: name a thread, or new, or neither for where pr.get's work says")
			}
			if a.Given("text") && kind != "ask" {
				return Result{}, InvalidArg("text", "text is the question of ask")
			}
			id := a.String("thread")
			if task.own != nil {
				for _, name := range []string{"thread", "clone"} {
					if a.Given(name) {
						return Result{}, InvalidArg(name, "%s starts a thread of its own, so it takes no %s: to ask a thread that is there, thread.send", kind, name)
					}
				}
				return task.own(d, ctx, uctx, a)
			}
			if err := checkPRTaskArgs(a, id != ""); err != nil {
				return Result{}, err
			}
			// --new=false is no new thread: the rule chooses.
			fresh := a.Bool("new") || slices.ContainsFunc(prTaskNewThreadArgs, func(name string) bool { return name != "new" && a.Given(name) })
			if err := checkPRTaskNoClone(a, task); err != nil {
				return Result{}, err
			}
			s, n := strings.TrimSpace(a.String("repo")), a.Int("number")
			detail, err := d.readPR(ctx, s, n, task.push)
			if err != nil {
				return Result{}, err
			}
			if id != "" {
				return d.sendPRTask(ctx, uctx, id, prTaskSlugs(s, detail.GetPullRequest().GetRepoSlug()), n, task, detail)
			}
			if !fresh {
				return d.routePRTask(ctx, uctx, a, s, n, task, detail)
			}
			return d.startPRTask(ctx, uctx, a, s, n, task, detail)
		},
	}
}

// prTaskNewThreadArgs are pr.task's args that only a new thread uses: given, the task starts one.
var prTaskNewThreadArgs = []string{"new", "worktree", "model", "effort", "focus", "clone"}

// checkPRTaskArgs refuses, before anything is read, an arg that only a new thread uses
// given together with thread: it would be ignored.
func checkPRTaskArgs(a Args, toThread bool) error {
	if !toThread {
		return nil
	}
	for _, name := range prTaskNewThreadArgs {
		if a.Given(name) {
			return InvalidArg(name, "%s is for a new thread; with thread the task goes into that thread as it is", name)
		}
	}
	return nil
}

// sendPRTask sends the task into thread id as a follow-up message, or, when id's link
// to the pull request (number, any of slugs) came through a thread it created, into the
// thread that owns the link (forwardPRTask). The window keeps its selection.
func (d PullRequestThreadDeps) sendPRTask(ctx context.Context, uctx Context, id string, slugs []string, n int, task prTask, detail *v1.PullRequestDetail) (Result, error) {
	prompt := task.prompt(detail, PRTaskOptions{FollowUp: true})
	if err := checkPRPromptSize(n, prompt); err != nil {
		return Result{}, err
	}
	th, err := d.Thread.Get(ctx, id, false)
	if r, ok := removedFrom(err); ok {
		// Exit 1 with thread.send's words. Nothing was sent, so there is no PRTaskResult.
		res := removedWaitResult(r, "")
		res.JSON = nil
		return res, nil
	}
	if err != nil {
		return Result{}, wrapStep("find thread "+id, err)
	}
	if owner := d.prTaskOwner(ctx, th, slugs, n); owner != nil {
		since := reviewedSince(task, owner, slugs, n, detail)
		res, sent, err := d.forwardPRTask(ctx, uctx, th, owner, n, task, detail, since)
		if err != nil {
			return res, err
		}
		if sent {
			return d.markReview(ctx, res, task, owner, detail, since), nil
		}
		// The owner was removed since: the task goes to th, which can delegate.
	}
	since := reviewedSince(task, th, slugs, n, detail)
	if since != "" {
		prompt = task.prompt(detail, PRTaskOptions{FollowUp: true, ReviewedSince: since})
		if err := checkPRPromptSize(n, prompt); err != nil {
			return Result{}, err
		}
	}
	ordinal, removed, err := d.sendPRTaskTo(ctx, uctx, th, prompt)
	if removed != nil {
		return removedWaitResult(removed, ""), nil // removed since the Get
	}
	if err != nil {
		return Result{}, err
	}
	return d.markReview(ctx, d.sentPRTask(ctx, uctx, th, nil, ordinal), task, th, detail, since), nil
}

// prTaskSlugs are the names a thread's link to the pull request may have: the argument
// and GitHub's current one (a renamed repository), once each, case aside.
func prTaskSlugs(arg, canon string) []string {
	if canon == "" || strings.EqualFold(arg, canon) {
		return []string{arg}
	}
	return []string{arg, canon}
}

// prTaskBy is the sending thread of a pr.task message: from a thread's CLI the message
// is that thread's, as thread.send's --by (the user's prompt history leaves it out);
// from the GUI it is the user's own.
func prTaskBy(uctx Context) string {
	if uctx.ActiveView == "" {
		return uctx.CallerThreadID
	}
	return ""
}

// sendPRTaskTo sends prompt into th, as thread.send, and returns the message's ordinal;
// removed when th was removed since it was read.
func (d PullRequestThreadDeps) sendPRTaskTo(ctx context.Context, uctx Context, th *v1.Thread, prompt string) (int64, *v1.RemovedThread, error) {
	// A task from a thread carries no reply wanted: the turn that handles it is the result,
	// and a forward wakes the sender with it.
	req := SendThreadMessageParams{ThreadID: th.GetId(), Text: prompt, ByThreadID: prTaskBy(uctx)}
	if by := req.ByThreadID; by != "" && by != th.GetId() {
		req.Reply = v1.ReplyMark_REPLY_MARK_NONE
	}
	res, err := d.Thread.Send(ctx, req)
	if r, ok := removedFrom(err); ok {
		return 0, r, nil
	}
	if err != nil {
		return 0, nil, wrapStep("send to thread "+threadLabel(th), err)
	}
	return res.GetOrdinal(), nil, nil
}

// sentPRTask is pr.task's answer for a task sent into th as its message ordinal, from
// via when it was forwarded (nil otherwise): "Sent to <th> [for <via>] (#N); <next>",
// next as thread.send's.
func (d PullRequestThreadDeps) sentPRTask(ctx context.Context, uctx Context, th, via *v1.Thread, ordinal int64) Result {
	msg := "Sent to " + threadLabel(th)
	out := PRTaskResult{ThreadID: th.GetId(), Sent: true, Ordinal: ordinal}
	if via != nil {
		msg += " for " + threadLabel(via)
		out.ViaThreadID = via.GetId()
	}
	if ordinal > 0 {
		msg += fmt.Sprintf(" (#%d); %s", ordinal, sendNext(ctx, d.Thread, uctx.CallerThreadID, th.GetId(), ordinal))
	}
	return Result{Message: msg, JSON: out}
}

// startPRTask starts a thread for the task (routing rules 3 and 4 of the pull request
// panel): in the worktree on the pull request's head branch, reused or created, after
// cloning the repository as a project when none is a clone of it. A push task on a
// fork's pull request needs a worktree with its head checked out (as findings); a review
// without one runs off the head in the main worktree. An explicit
// worktree is used as is (nothing is cloned or created).
func (d PullRequestThreadDeps) startPRTask(ctx context.Context, uctx Context, a Args, s string, n int, task prTask, detail *v1.PullRequestDetail) (Result, error) {
	// The worst-case checkout bounds the prompt, whatever the worktree turns out to be.
	worst := PRCheckout{Behind: math.MaxInt32, Dirty: true}
	for _, off := range []bool{false, true} {
		if err := checkPRPromptSize(n, task.prompt(detail, PRTaskOptions{Checkout: worst, OffHead: off})); err != nil {
			return Result{}, err
		}
	}
	kind := prThreadReview
	if task.push {
		kind = prThreadFix
	}
	head := prHeadOf(detail.GetPullRequest())
	explicit := a.Path("worktree")
	var projects []*v1.Project
	switch list, err := d.Project.List(ctx); {
	case err == nil:
		projects = list
	case explicit == "":
		return Result{}, wrapStep("list projects", err)
	} // An explicit worktree only loses its status line in the prompt.
	// Clones match the argument or GitHub's current name for the repository (renamed or
	// transferred since the argument was taken).
	match := s
	if canon := detail.GetPullRequest().GetRepoSlug(); len(clonesOf(projects, s)) == 0 && len(clonesOf(projects, canon)) > 0 {
		match = canon
	}
	var (
		cloned   bool
		clonedAt string
	)
	if explicit == "" && len(clonesOf(projects, match)) == 0 && turnedOff(a, "clone") {
		return d.startPRTaskNoProject(ctx, uctx, a, s, n, task, detail)
	}
	if explicit == "" && len(clonesOf(projects, match)) == 0 {
		canon := detail.GetPullRequest().GetRepoSlug()
		// A project whose origin names the repository but is not recognised as GitHub
		// (an SSH host alias) is most likely a clone: refuse rather than clone it again.
		if err := unrecognisedClone(projects, s, canon); err != nil {
			return Result{}, err
		}
		// Refuse what a fresh clone could not place (a fork's head to push to, no head
		// branch) before cloning: the clone would not help.
		if err := uncloneablePRTask(task, canon, n, head); err != nil {
			return Result{}, err
		}
		p, err := d.Clone(ctx, canon, nil)
		if err != nil {
			return Result{}, wrapStep("clone "+canon, err)
		}
		if p.GetGithubSlug() == "" {
			p = proto.CloneOf(p)
			p.GithubSlug = canon
		}
		projects, cloned, match = []*v1.Project{p}, true, p.GetGithubSlug()
		clonedAt = cmp.Or(p.GetPath(), "the projects folder")
	}
	// A step that fails after a clone says the clone stays a project: a retry finds it.
	afterClone := func(err error) error {
		if !cloned {
			return err
		}
		return wrapStep(fmt.Sprintf("cloned %s into %s, which stays a project", match, clonedAt), err)
	}
	pick, err := pickPRWorktree(kind, projects, match, n, head, explicit, "")
	if err != nil {
		return Result{}, afterClone(err)
	}
	if explicit != "" {
		// A review there reads off the head unless the worktree is known to be on it.
		wt := registeredWorktree(projects, pick.Path)
		pick.OffHead = wt == nil || !head.checkedOutIn(wt)
	}
	status := worktreeStatus(projects, pick.Path)
	if pick.Create {
		wt, err := createPRWorktree(ctx, d, pick, match, head)
		if err != nil {
			return Result{}, afterClone(err)
		}
		pick.ProjectID, pick.Path, status = cmp.Or(wt.GetProjectId(), pick.ProjectID), wt.GetPath(), wt.GetStatus()
	}
	created, err := d.Thread.Create(ctx, CreateThreadParams{
		ProjectID: pick.ProjectID, WorktreePath: pick.Path, Model: a.String("model"), Effort: a.String("effort"),
		ModelDefaulted:  a.String("model") != "" && !a.Given("model"),
		EffortDefaulted: a.String("effort") != "" && !a.Given("effort"),
		InitialPrompt:   task.prompt(detail, PRTaskOptions{Checkout: prCheckoutOf(status), OffHead: pick.OffHead}),
		StartedBy:       callersThread(uctx),
	})
	if err != nil {
		return Result{}, afterClone(wrapStep("start thread", err))
	}
	th := created.Thread
	focusCreated(d.Emitter, a, th)
	msg := fmt.Sprintf("Started thread %s for PR #%d", threadLabel(th), n)
	if cloned {
		msg = fmt.Sprintf("Cloned %s and started thread %s for PR #%d", match, threadLabel(th), n)
	}
	return d.markReview(ctx, Result{Message: msg, JSON: PRTaskResult{
		ThreadID: th.GetId(), ProjectID: th.GetProjectId(), WorktreePath: th.GetWorktreePath(),
		CreatedWorktree: pick.Create, Cloned: cloned,
	}}, task, th, detail, ""), nil
}

// unrecognisedClone refuses (FailedPrecondition) when a project's origin path names one
// of slugs, ending in /<owner>/<repo> (case-insensitively, with or without .git), though
// its github_slug does not: an origin on an SSH host alias (git@github-work:org/repo.git)
// or another host. Cloning would make a second copy of what is most likely a clone.
func unrecognisedClone(projects []*v1.Project, slugs ...string) error {
	for _, p := range projects {
		for _, slug := range slugs {
			if !originNames(p.GetOriginPath(), slug) {
				continue
			}
			return connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf(
				"project %s looks like a clone of %s (its origin is …/%s) but its origin is not a github.com URL, so it is not used and no second clone is made: "+
					"pass --worktree with one of its worktrees, or point its origin at github.com (`git remote set-url origin git@github.com:%s.git`)",
				cmp.Or(p.GetName(), p.GetPath()), slug, strings.TrimLeft(p.GetOriginPath(), "/"), slug))
		}
	}
	return nil
}

// originNames reports whether origin, a remote URL's path, names the repository slug:
// it is <owner>/<repo> or ends in /<owner>/<repo>, case-insensitively, with or without
// a trailing .git or slash.
func originNames(origin, slug string) bool {
	o := strings.TrimSuffix(strings.Trim(strings.ToLower(origin), "/"), ".git")
	slug = strings.ToLower(strings.TrimSpace(slug))
	if o == "" || strings.Count(slug, "/") != 1 {
		return false
	}
	return o == slug || strings.HasSuffix(o, "/"+slug)
}

// uncloneablePRTask refuses (FailedPrecondition), before slug is cloned as a project, a
// push task that a fresh clone could not place either: no head branch, or a fork's head
// (a new clone has no worktree with it checked out). A review always fits.
func uncloneablePRTask(task prTask, slug string, n int, head prHead) error {
	switch {
	case !task.push:
		return nil
	case head.Ref == "":
		return connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("#%d has no head branch to check out: pass --worktree", n))
	case head.Cross:
		return connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf(
			"#%d comes from a fork and %s is not a project yet: clone it (`code-foundry project add --repo %s`), check out the head in a worktree there (`gh pr checkout %d`), and pass --worktree",
			n, slug, slug, n))
	}
	return nil
}

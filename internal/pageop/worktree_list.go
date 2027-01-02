package pageop

import (
	"context"
	"fmt"
	"slices"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/action"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.WorktreeList, worktreeList{d}) })
}

// worktreeList is checkouts, from the project store's snapshot, with the app's Git operations in
// them from its journal. The store follows every registered checkout by itself, so a read starts
// nothing. Its parts cost apart to watch (plugin.Parted): one checkout's status is kept as current
// as one that the app shows while somebody watches it (followCheckout), and an operation's output
// changes as often as it prints. Who selects neither is woken by neither.
type worktreeList struct{ Deps }

// The parts of worktree.list, each a letter of the part's name: "" is all of them.
const (
	worktreePartStatus     = "s" // the checkouts' Git status and setup, and one followed closely
	worktreePartOperations = "o" // the operations in them
	worktreePartOutput     = "w" // what those printed
	worktreePartHold       = "h" // what of the app keeps them from cleanup
	worktreeParts          = worktreePartStatus + worktreePartOperations + worktreePartOutput + worktreePartHold
)

func (p worktreeList) Normalize(a *pageapi.WorktreeListArgs) error {
	a.Thread = strings.TrimSpace(a.Thread)
	if a.Worktree == "" || a.Project != "" {
		return nil
	}
	// The checkout names its project: one spelling for both.
	if a.Project, _, _ = p.Checkout(a.Worktree); a.Project == "" {
		return pageapi.Errorf(pageapi.NotFound, "no project has a checkout at %q", a.Worktree)
	}
	return nil
}

// Part is the least set of parts with fields: an operation's output only when it is selected, the
// operations only when they or it are, the holds only when cleanup or its heldBy is, and the status
// for any other field of a checkout.
func (worktreeList) Part(fields []string) string {
	if len(fields) == 0 {
		return ""
	}
	var status, ops, out, hold bool
	for _, f := range fields {
		switch {
		case f == "items":
			return ""
		case f == "items.operations":
			ops, out = true, true
		case strings.HasPrefix(f, "items.operations.output"):
			ops, out = true, true
		case strings.HasPrefix(f, "items.operations."):
			ops = true
		case f == "items.cleanup":
			status, hold = true, true
		case f == "items.cleanup.heldBy", strings.HasPrefix(f, "items.cleanup.heldBy."):
			hold = true
		case strings.HasPrefix(f, "items."):
			status = true
		}
	}
	var part string
	for _, p := range []struct {
		on   bool
		name string
	}{{status, worktreePartStatus}, {ops, worktreePartOperations}, {out, worktreePartOutput}, {hold, worktreePartHold}} {
		if p.on {
			part += p.name
		}
	}
	if part == worktreeParts {
		return ""
	}
	return part
}

func (p worktreeList) Read(ctx context.Context, a pageapi.WorktreeListArgs) (pageapi.WorktreeListResult, error) {
	return p.ReadPart(ctx, a, "")
}

func (p worktreeList) ReadPart(ctx context.Context, a pageapi.WorktreeListArgs, part string) (pageapi.WorktreeListResult, error) {
	if part == "" {
		part = worktreeParts
	}
	var out pageapi.WorktreeListResult
	var err error
	if a.Thread != "" {
		out, err = p.ofThread(ctx, a)
	} else {
		out.Items, err = p.ofProjects(ctx, a)
	}
	if err != nil {
		return pageapi.WorktreeListResult{}, err
	}
	if out.Items == nil {
		out.Items = []pageapi.Worktree{}
	}
	if strings.Contains(part, worktreePartHold) {
		// Only a removable one: the hold is cleanup's, which keeps every other anyway, and a
		// thread on a main checkout then wakes nobody's page.
		held := p.CleanupHolds()
		kept := p.CleanupKept()
		for i := range out.Items {
			if out.Items[i].Path == "" || !out.Items[i].Cleanup.Removable {
				continue
			}
			if thread, term := held(out.Items[i].Path); thread != "" || term != "" {
				out.Items[i].Cleanup.HeldBy = &pageapi.WorktreeHold{Thread: thread, Terminal: term}
			} else if why := kept(out.Items[i].Path); why != "" {
				// It goes when the undo runs out, unless it is taken back: not removable now, and why.
				out.Items[i].Cleanup.Removable, out.Items[i].Cleanup.Reason = false, why
			}
		}
	}
	if strings.Contains(part, worktreePartOperations) {
		ops := p.Operations.Snapshot()
		output := strings.Contains(part, worktreePartOutput)
		for i := range out.Items {
			out.Items[i].Operations = operationsIn(ops, out.Items[i].Path, output)
		}
	}
	return out, nil
}

// ofProjects is the checkouts of a.Project, or of every project, narrowed to a.Worktree.
func (p worktreeList) ofProjects(ctx context.Context, a pageapi.WorktreeListArgs) ([]pageapi.Worktree, error) {
	ids := []string{a.Project}
	if a.Project == "" {
		list, err := plain(p.Project.List(ctx))
		if err != nil {
			return nil, err
		}
		ids = make([]string, len(list))
		for i, pr := range list {
			ids[i] = pr.GetId()
		}
	}
	runs := p.Actions.Snapshot().Runs
	var out []pageapi.Worktree
	for _, id := range ids {
		st, err := p.gitStatus(id)
		if err != nil {
			// Of all projects, one whose folder cannot be read has no checkouts to list; one that
			// is not read yet is a moment away.
			if a.Project == "" && st.State == project.GitUnavailable {
				continue
			}
			return nil, err
		}
		if st.State == project.GitNone {
			out = append(out, p.folderOf(ctx, id))
			continue
		}
		for _, c := range st.Checkouts {
			out = append(out, worktree(id, c, runs))
		}
	}
	if a.Worktree == "" {
		return out, nil
	}
	i := slices.IndexFunc(out, func(w pageapi.Worktree) bool { return w.Path == a.Worktree })
	if i < 0 {
		return nil, pageapi.Errorf(pageapi.NotFound, "the project has no checkout at %q", a.Worktree)
	}
	return out[i : i+1], nil
}

// folderOf is the one checkout of a project that is no Git repository: its folder.
func (p worktreeList) folderOf(ctx context.Context, id string) pageapi.Worktree {
	w := pageapi.Worktree{Project: id, Main: true, State: pageapi.WorktreeNotGit, Setup: []pageapi.WorktreeSetup{}}
	if pr, err := p.Project.Get(ctx, id); err == nil {
		w.Path = pr.GetPath()
	}
	return w
}

// ofThread is where a thread works: one checkout for each of its projects, with what Git has of
// each from the same snapshot as the others.
func (p worktreeList) ofThread(ctx context.Context, a pageapi.WorktreeListArgs) (pageapi.WorktreeListResult, error) {
	res, err := plain(p.Thread.Checkouts(ctx, a.Thread, ""))
	if err != nil {
		return pageapi.WorktreeListResult{}, err
	}
	var out pageapi.WorktreeListResult
	if res.WorkspaceID != "" {
		out.Workspace = &pageapi.ThreadWorkspace{
			ID: res.WorkspaceID, Name: res.WorkspaceName, Dir: res.WorkspaceDir, DirMissing: res.WorkspaceDirMissing,
			Strays: append([]string{}, res.WorkspaceStrays...),
		}
	}
	runs := p.Actions.Snapshot().Runs
	for _, c := range res.Checkouts {
		if a.Project != "" && c.GetProjectId() != a.Project || a.Worktree != "" && c.GetPath() != a.Worktree {
			continue
		}
		out.Items = append(out.Items, p.threadCheckout(c, runs))
	}
	return out, nil
}

// threadCheckout is c with what Git has of it.
func (p worktreeList) threadCheckout(c *v1.ThreadCheckout, runs []action.Run) pageapi.Worktree {
	w := pageapi.Worktree{Project: c.GetProjectId(), Path: c.GetPath(), State: pageapi.WorktreeMissing, Setup: []pageapi.WorktreeSetup{}}
	if git, ok := p.Git.GitStatus(c.GetProjectId()); ok && c.GetGit() {
		if i := slices.IndexFunc(git.Checkouts, func(g project.Checkout) bool { return g.Path == c.GetPath() }); i >= 0 {
			w = worktree(c.GetProjectId(), git.Checkouts[i], runs)
		}
	} else if ok && !c.GetMissing() {
		w.Main, w.State = true, pageapi.WorktreeNotGit
	}
	w.Thread = &pageapi.WorktreeOfThread{
		Primary: c.GetPrimary(), Own: c.GetWorktreeMode(), CreatedBranch: c.GetCreatedBranch(), Moved: c.GetMoved(), Instructions: c.GetInstructions(),
	}
	return w
}

// operationsIn are the Git operations of the checkout at path: those that run or wait, in the
// order they were asked for, then the last that ended there. output: with what each printed.
func operationsIn(s *operation.Snapshot, path string, output bool) []pageapi.GitOp {
	out := []pageapi.GitOp{}
	in := func(o operation.Op) bool { return o.Kind.Git() && path != "" && o.WorktreePath == path }
	add := func(o operation.Op) {
		op := gitOp(o)
		if output {
			op.Output = &pageapi.GitOperationLog{Text: o.Output, Truncated: operation.Truncated(o.Output)}
		}
		out = append(out, op)
	}
	for _, o := range s.Ops {
		if o.FinishedAt.IsZero() && in(o) {
			add(o)
		}
	}
	for _, o := range s.Last {
		if in(o) {
			add(o)
		}
	}
	return out
}

func (p worktreeList) Changes(a pageapi.WorktreeListArgs) []plugin.Change {
	return p.ChangesPart(a, "")
}

func (p worktreeList) ChangesPart(a pageapi.WorktreeListArgs, part string) []plugin.Change {
	if part == "" {
		part = worktreeParts
	}
	// A thread's are of the projects it works in, which it can be given more of.
	works := func(projectID string) bool {
		if a.Thread == "" {
			return true
		}
		t, _ := p.Threads.Snapshot().Thread(a.Thread)
		return slices.Contains(t.Projects(), projectID)
	}
	of := func(projectID, path string) bool {
		return works(projectID) && (a.Project == "" || projectID == a.Project) && (a.Worktree == "" || path == a.Worktree)
	}
	// Checkouts that come and go, whatever is selected of them.
	changes := []plugin.Change{plugin.On(p.Bus, func(e project.GitStatusChanged) bool {
		return works(e.ProjectID) && (a.Project == "" || e.ProjectID == a.Project && (a.Worktree == "" || e.Path == "" || e.Path == a.Worktree))
	})}
	if a.Thread != "" {
		changes = append(changes, calm(
			p.onThread(a.Thread),
			// Whether its projects are registered.
			plugin.On(p.Bus, func(e project.Event) bool {
				switch e := e.(type) {
				case project.ProjectUpdated:
					return works(e.Project.ID)
				case project.ProjectRemoved:
					return works(e.ID)
				}
				return false
			}),
			plugin.On[workspace.Event](p.Bus, nil), // there are few, and they change seldom
		))
	} else if a.Project == "" {
		changes = append(changes, p.projectChange(""))
	}
	if strings.Contains(part, worktreePartStatus) {
		changes = append(changes, p.setupChange(func(r action.Run) bool { return of(r.ProjectID, r.Worktree) }))
		if a.Worktree != "" && a.Project != "" {
			changes = append(changes, p.followCheckout(pageapi.CheckoutTarget{Project: a.Project, Worktree: a.Worktree}))
		}
	}
	if strings.Contains(part, worktreePartOperations) {
		concerns := func(o operation.Op) bool { return o.Kind.Git() && of(o.ProjectID, o.WorktreePath) }
		changes = append(changes,
			plugin.On(p.Bus, func(e operation.Event) bool { return concerns(e.Op) }),
			p.operationForgotten(concerns),
		)
	}
	if strings.Contains(part, worktreePartOutput) {
		changes = append(changes, plugin.On(p.Bus, func(e operation.OutputChanged) bool {
			o, err := p.operation(e.ID)
			return err == nil && of(o.ProjectID, o.WorktreePath)
		}))
	}
	if strings.Contains(part, worktreePartHold) {
		changes = append(changes, p.holdChanges()...)
	}
	return changes
}

// holdChanges are changes when what keeps a checkout from cleanup may be something else: a thread
// came, went or changed what it is on, or a terminal started, exited, went or moved. Each is the
// few facts that the hold reads, so that a thread that works or a program that writes a title
// wakes nobody.
func (d Deps) holdChanges() []plugin.Change {
	return []plugin.Change{onThreadFact(d, "", threadHoldFact, nil), d.onTerminalFact(terminalHoldFact)}
}

// threadHoldFact is what of t the cleanup hold reads: whether it is archived, and what its
// checkouts come from (thread.CheckoutsOf).
func threadHoldFact(t thread.Thread) string {
	var setup thread.SetupPhase
	if t.Setup != nil {
		setup = t.Setup.Phase
	}
	return fmt.Sprint(t.ArchivedAt.IsZero(), t.WorktreePath, t.Projects(), t.CheckoutPaths, t.CreatedWorktree, t.Branch, setup)
}

// terminalHoldFact is what of t the cleanup hold reads: whether it runs, where, and whose checkout
// it belongs to.
func terminalHoldFact(t terminal.Terminal) string {
	return fmt.Sprint(t.State, t.Cwd, t.Labels[termlabel.Worktree])
}

// worktree is a checkout of project as worktree.list gives it, without its operations. runs are
// the app's, the newest first.
func worktree(projectID string, c project.Checkout, runs []action.Run) pageapi.Worktree {
	out := pageapi.Worktree{
		Project: projectID, Path: c.Path, Main: c.Main, Managed: c.Managed, Branch: c.Branch, Head: c.Head,
		State: pageapi.WorktreeState(c.State), Error: c.Error, ReadAt: utc(c.ReadAt),
		Cleanup: pageapi.WorktreeCleanup{Removable: c.Cleanup.Removable, Reason: c.Cleanup.Reason}, Setup: setup(c.Path, runs),
	}
	if c.State == project.GitLoading || c.State == project.GitUnavailable {
		return out
	}
	s := &pageapi.WorktreeStatus{
		Staged: int32(c.Staged), Modified: int32(c.Modified), Untracked: int32(c.Untracked), Conflicted: int32(c.Conflicted),
	}
	if c.Upstream != "" {
		s.Upstream = &pageapi.WorktreeUpstream{Name: c.Upstream, Gone: c.UpstreamGone, Ahead: int32(c.Ahead), Behind: int32(c.Behind)}
	}
	if c.BaseRef != "" {
		s.Base = &pageapi.WorktreeBase{Name: c.BaseRef, Ahead: int32(c.BaseAhead), Behind: int32(c.BaseBehind), Landed: c.Landed}
	}
	if c.Operation != "" {
		s.Operation = &pageapi.WorktreeOperation{
			Kind: pageapi.GitOperation(c.Operation), Step: int32(c.OperationStep), Total: int32(c.OperationTotal), Branch: c.OperationBranch,
		}
	}
	out.Status = s
	return out
}

// setup is the runs that the worktree at path was set up with: of the last thread it was made
// for, if one was at this path before, and of an action the newest.
func setup(path string, runs []action.Run) []pageapi.WorktreeSetup {
	out, thread, seen := []pageapi.WorktreeSetup{}, "", map[string]bool{}
	for _, r := range runs {
		if r.Trigger != action.TriggerWorktreeCreate || r.Worktree != path || thread != "" && r.ThreadID != thread || seen[r.ActionID] {
			continue
		}
		thread, seen[r.ActionID] = r.ThreadID, true
		s := pageapi.WorktreeSetup{Action: r.ActionName, State: runState(r)}
		if s.State == pageapi.ActionRunFailed {
			s.ExitCode = int32(r.ExitCode)
		}
		out = append(out, s)
	}
	slices.Reverse(out)
	return out
}

// gitStatus is a project's Git state, or why there is none.
func (d Deps) gitStatus(projectID string) (project.GitStatus, error) {
	st, ok := d.Git.GitStatus(projectID)
	if !ok {
		return st, pageapi.Errorf(pageapi.NotFound, "no project with the id %q", projectID)
	}
	switch st.State {
	case project.GitCurrent, project.GitCached, project.GitNone:
		return st, nil
	case project.GitLoading:
		return st, pageapi.Errorf(pageapi.Unavailable, "the project's checkouts have not been read yet")
	}
	return st, pageapi.Errorf(pageapi.Unavailable, "cannot read the project's checkouts: %s", st.Error)
}

// statusChange is a change of the checkout at path, or of any of the project's for "". Either
// way one that came or went is a change.
func (d Deps) statusChange(projectID, path string) plugin.Change {
	return plugin.On(d.Bus, func(e project.GitStatusChanged) bool {
		return e.ProjectID == projectID && (path == "" || e.Path == "" || e.Path == path)
	})
}

// setupChange is a change of what setup gives for the worktrees whose runs are of them.
func (d Deps) setupChange(of func(action.Run) bool) plugin.Change {
	return plugin.On(d.Bus, func(e action.Event) bool {
		switch e := e.(type) {
		case action.RunUpdated:
			return e.Run.Trigger == action.TriggerWorktreeCreate && of(e.Run)
		case action.RunRemoved: // it does not say whose, and a look costs nothing
			return true
		}
		return false
	})
}

// followCheckout is no change: while somebody watches, it has the project store keep the
// checkout as current as one that the app shows.
func (d Deps) followCheckout(a pageapi.CheckoutTarget) plugin.Change {
	return plugin.From(func(ctx context.Context, _ func()) error {
		context.AfterFunc(ctx, d.Git.FollowCheckout(a.Project, a.Worktree))
		return nil
	})
}

// operationForgotten is a change when an operation that is of them made room for a later one,
// which can be of another project.
func (d Deps) operationForgotten(of func(operation.Op) bool) plugin.Change {
	return plugin.On(d.Bus, func(e operation.Forgotten) bool { return slices.ContainsFunc(e.Ops, of) })
}

func (d Deps) operation(id string) (operation.Op, error) {
	s := d.Operations.Snapshot()
	for _, ops := range [][]operation.Op{s.Ops, s.Last} {
		if i := slices.IndexFunc(ops, func(o operation.Op) bool { return o.ID == id && o.Kind.Git() }); i >= 0 {
			return ops[i], nil
		}
	}
	return operation.Op{}, pageapi.Errorf(pageapi.NotFound, "no git operation with the id %q", id)
}

var gitOpStates = map[operation.State]pageapi.GitOpState{
	operation.StateQueued: pageapi.GitOpQueued, operation.StateRunning: pageapi.GitOpRunning,
	operation.StateSucceeded: pageapi.GitOpDone, operation.StateFailed: pageapi.GitOpFailed,
}

func gitOp(o operation.Op) pageapi.GitOp {
	return pageapi.GitOp{
		ID: o.ID, Kind: pageapi.GitOpKind(o.Kind.String()), State: gitOpStates[o.State], Title: o.Title, ProjectID: o.ProjectID,
		WorktreePath: o.WorktreePath, Branch: o.Branch, QueuedAt: utc(o.QueuedAt), StartedAt: utc(o.StartedAt), EndedAt: utc(o.FinishedAt), Summary: o.Summary, URL: o.URL,
	}
}

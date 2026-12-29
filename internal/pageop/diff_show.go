package pageop

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
}

// diffShow is the checkout's Diff tab of the app, which is the user's: only what the page names
// changes in it.
type diffShow struct{ Deps }

func (diffShow) Normalize(a *diffShowArgs) error {
	if err := checkTarget(a.CheckoutTarget); err != nil {
		return err
	}
	for _, s := range []*pageapi.DiffSource{a.Base, a.Head} {
		if s == nil {
			continue
		}
		side, err := source(*s)
		if err != nil {
			return err
		}
		if err := side.Check(); err != nil {
			return bare(err)
		}
	}
	if a.Commit != "" {
		if err := (project.DiffSource{Kind: project.SourceRef, Ref: a.Commit}).Check(); err != nil {
			return bare(err)
		}
	}
	if a.Path == "" {
		return nil
	}
	path, err := project.ComparedPath(a.Path)
	if err != nil {
		return bare(err)
	}
	a.Path = path
	return nil
}

// bare is the project store's refusal of an argument, without its kind.
func bare(err error) error {
	return errors.New(strings.TrimPrefix(err.Error(), project.ErrInvalidArgument.Error()+": "))
}

func (p diffShow) Find(ctx context.Context, a diffShowArgs) (*layout.Tab, error) {
	if _, err := p.findCheckout(a.CheckoutTarget); err != nil {
		return nil, err
	}
	tb := &layout.Tab{Kind: "diff", Title: "Diff", Params: map[string]string{"project": a.Project, "worktree": a.Worktree}}
	if p.worksIn(ctx, a.Thread, a.Worktree) {
		tb.Params["own"] = "1"
	} else {
		res, err := plain(p.Project.Get(ctx, a.Project))
		if err != nil {
			return nil, err
		}
		tb.Title = fmt.Sprintf("Diff · %s", res.GetName())
	}
	if a.Base != nil {
		tb.Params["base"] = sideParam(*a.Base, pageapi.DiffMergeBase)
	}
	if a.Head != nil {
		tb.Params["head"] = sideParam(*a.Head, pageapi.DiffWorkingTree)
	}
	if a.Commit != "" {
		base, head, err := p.commitSides(ctx, a)
		if err != nil {
			return nil, err
		}
		tb.Params["commit"], tb.Params["base"], tb.Params["head"] = head, "ref:"+base, "ref:"+head
	}
	if a.Path != "" {
		tb.Params["path"], tb.Params["oldPath"], tb.Params[layout.SeqParam] = a.Path, "", openedNow()
		a.mark(tb.Params)
	}
	return tb, nil
}

// commitSides are the commit that a.Commit names and its first parent, as SHAs: the empty tree
// for a root commit. The tab's commit mode has both (plugins/bundled/diff-viewer/src/sides.ts,
// toCommit), so that it shows that commit after a branch moves.
func (p diffShow) commitSides(ctx context.Context, a diffShowArgs) (base, head string, err error) {
	compare := func(base string) (project.WorktreeCompare, error) {
		req := project.CompareRequest{ProjectID: a.Project, Path: a.Worktree,
			Base: project.DiffSource{Kind: project.SourceRef, Ref: base}, Head: project.DiffSource{Kind: project.SourceRef, Ref: a.Commit}}
		if a.Path != "" {
			req.Paths = []string{a.Path}
		}
		return p.Git.Compare(ctx, req)
	}
	c, err := compare(a.Commit + "^")
	if errors.Is(err, project.ErrNotFound) {
		// A root commit has no parent: its changes are all of its files.
		c, err = compare(project.EmptyTree)
	}
	if errors.Is(err, project.ErrNotFound) {
		return "", "", fmt.Errorf("%s names no commit in this checkout", a.Commit)
	}
	if err != nil {
		return "", "", err
	}
	return c.Base.SHA, c.Head.SHA, nil
}

// worksIn reports whether worktree is the folder the thread works in, so that its Diff tab
// needs no project's name. False without a thread.
func (d Deps) worksIn(ctx context.Context, thread pageapi.Thread, worktree string) bool {
	if thread == "" {
		return false
	}
	res, err := d.Thread.Get(ctx, string(thread), false)
	return err == nil && res.GetWorktreePath() == worktree
}

// sideParam is a side as the Diff tab's param has it (gui/frontend/src/surfaces/diffTarget.ts),
// "" for the one that a tab without the param compares.
func sideParam(s pageapi.DiffSource, without pageapi.DiffSourceKind) string {
	switch s.Kind {
	case without:
		return ""
	case pageapi.DiffWorkingTree:
		return "working"
	case pageapi.DiffIndex:
		return "staged"
	case pageapi.DiffEmpty:
		return "ref:" + project.EmptyTree
	case pageapi.DiffRef:
		return "ref:" + s.Ref
	}
	return string(s.Kind)
}

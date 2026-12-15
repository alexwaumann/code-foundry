package pageop

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.IntoTab(pageapi.DiffShow, diffShow{d}) })
}

// diffShow is the checkout's Diff tab of the app, which is the user's: only what the page names
// changes in it.
type diffShow struct{ Deps }

func (diffShow) Normalize(a *pageapi.DiffShowArgs) error {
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
			return errors.New(strings.TrimPrefix(err.Error(), project.ErrInvalidArgument.Error()+": "))
		}
	}
	// A repository inside the checkout that is not added ends in /.
	if a.Path != "" && !gh.IsRepoPath(strings.TrimSuffix(a.Path, "/")) {
		return errors.New("path is a file of the comparison, relative to the checkout")
	}
	return nil
}

func (p diffShow) Find(ctx context.Context, a pageapi.DiffShowArgs) (*layout.Tab, error) {
	if err := p.findCheckout(a.CheckoutTarget); err != nil {
		return nil, err
	}
	tb := &layout.Tab{Kind: "diff", Title: "Diff", Params: map[string]string{"project": a.ProjectID, "worktree": a.Worktree}}
	if p.worksIn(ctx, a.Thread, a.Worktree) {
		tb.Params["own"] = "1"
	} else {
		res, err := answer(p.Project.Get(ctx, connect.NewRequest(&v1.GetProjectRequest{Id: a.ProjectID})))
		if err != nil {
			return nil, err
		}
		tb.Title = fmt.Sprintf("Diff · %s", res.GetProject().GetName())
	}
	if a.Base != nil {
		tb.Params["base"] = sideParam(*a.Base, pageapi.DiffMergeBase)
	}
	if a.Head != nil {
		tb.Params["head"] = sideParam(*a.Head, pageapi.DiffWorkingTree)
	}
	if a.Path != "" {
		tb.Params["path"], tb.Params["oldPath"], tb.Params[layout.SeqParam] = a.Path, "", openedNow()
	}
	return tb, nil
}

// worksIn reports whether worktree is the folder the thread works in, so that its Diff tab
// needs no project's name. False without a thread.
func (d Deps) worksIn(ctx context.Context, thread pageapi.Thread, worktree string) bool {
	if thread == "" {
		return false
	}
	res, err := d.Thread.Get(ctx, connect.NewRequest(&v1.GetThreadRequest{Id: string(thread)}))
	return err == nil && res.Msg.GetThread().GetWorktreePath() == worktree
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

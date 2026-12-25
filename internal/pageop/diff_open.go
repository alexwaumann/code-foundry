package pageop

import (
	"context"
	"errors"

	"github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.IntoTab(pageapi.DiffOpen, diffOpen{d}) })
}

// diffOpen is a checkout's Diff tab (diff_show.go), which is the user's: only what the page
// names changes in it; or a pull request's diff tab (pr_navigation.go).
type diffOpen struct{ Deps }

func (p diffOpen) Normalize(a *pageapi.DiffOpenArgs) error {
	checkout, err := target(a.DiffTarget)
	if err != nil {
		return err
	}
	if len(a.Path) > 1 {
		return errors.New("path is one file: the tab lists the whole comparison")
	}
	if !checkout {
		if a.Base != "" || a.Head != "" {
			return errors.New("a pull request's diff is all of it: base and head are a checkout's")
		}
		s := p.prArgs(*a)
		if err := (prDiffShow{}).Normalize(&s); err != nil {
			return err
		}
		a.Repo, a.Thread = s.Repo, ""
		return nil
	}
	s, err := p.showArgs(*a)
	if err != nil {
		return err
	}
	if err := (diffShow(p)).Normalize(&s); err != nil {
		return err
	}
	if s.Path != "" {
		a.Path = []string{s.Path}
	}
	return nil
}

func (diffOpen) prArgs(a pageapi.DiffOpenArgs) prDiffShowArgs {
	s := prDiffShowArgs{PullRequestTarget: pageapi.PullRequestTarget{Repo: a.Repo, Number: a.Number}}
	if len(a.Path) > 0 {
		s.Path = a.Path[0]
	}
	return s
}

func (diffOpen) showArgs(a pageapi.DiffOpenArgs) (diffShowArgs, error) {
	s := diffShowArgs{CheckoutTarget: checkoutTarget(a.DiffTarget), Thread: a.Thread}
	var err error
	if a.Base != "" {
		if s.Base, err = side(a.Base, pageapi.DiffMergeBase); err != nil {
			return s, err
		}
	}
	if a.Head != "" {
		if s.Head, err = side(a.Head, pageapi.DiffWorkingTree); err != nil {
			return s, err
		}
	}
	if len(a.Path) > 0 {
		s.Path = a.Path[0]
	}
	return s, nil
}

func (p diffOpen) Find(ctx context.Context, a pageapi.DiffOpenArgs) (*layout.Tab, error) {
	if a.Repo != "" {
		return prDiffShow{}.Find(ctx, p.prArgs(a))
	}
	s, err := p.showArgs(a)
	if err != nil {
		return nil, err
	}
	return diffShow(p).Find(ctx, s)
}

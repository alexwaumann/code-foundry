package pageop

import (
	"context"
	"errors"
	"fmt"
	"strconv"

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
	if err := (lineMark{a.Line, a.EndLine, a.Side}).check(len(a.Path) == 1); err != nil {
		return err
	}
	if a.Commit != "" && (a.Base != "" || a.Head != "") {
		return errors.New("commit is both sides, the commit and its parent: not with base or head")
	}
	if !checkout {
		if a.Base != "" || a.Head != "" || a.Commit != "" {
			return errors.New("a pull request's diff is all of it: base, head and commit are a checkout's")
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
	s := prDiffShowArgs{PullRequestTarget: pageapi.PullRequestTarget{Repo: a.Repo, Number: a.Number}, lineMark: lineMark{a.Line, a.EndLine, a.Side}}
	if len(a.Path) > 0 {
		s.Path = a.Path[0]
	}
	return s
}

func (diffOpen) showArgs(a pageapi.DiffOpenArgs) (diffShowArgs, error) {
	s := diffShowArgs{CheckoutTarget: checkoutTarget(a.DiffTarget), Commit: a.Commit, lineMark: lineMark{a.Line, a.EndLine, a.Side}, Thread: a.Thread}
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

// check refuses a line that its tab cannot mark: one of no single file, a range that ends
// before it begins, or a side without a line.
func (m lineMark) check(oneFile bool) error {
	switch {
	case m.Line < 0 || m.EndLine < 0:
		return errors.New("a line is counted from 1")
	case m.Line > 0 && !oneFile:
		return errors.New("line is a line of one file: give it with path")
	case m.EndLine > 0 && m.EndLine < m.Line:
		return errors.New("endLine is the last line of a range that begins at line, so from line on")
	case m.Line == 0 && (m.EndLine > 0 || m.Side != ""):
		return errors.New("endLine and side go with line")
	case m.Side != "" && m.Side != "base" && m.Side != "head":
		return fmt.Errorf("side is base or head, not %q", m.Side)
	}
	return nil
}

// mark gives a diff tab that opens at a file the line it marks there
// (gui/frontend/src/surfaces/diffTarget.ts), with the side only when it is the base. A param
// it leaves "" takes away the open tab's (internal/layout's mergeTab).
func (m lineMark) mark(params map[string]string) {
	params["line"], params["endLine"], params["side"] = "", "", ""
	if m.Line == 0 {
		return
	}
	params["line"] = strconv.Itoa(m.Line)
	if m.EndLine > m.Line {
		params["endLine"] = strconv.Itoa(m.EndLine)
	}
	if m.Side == "base" {
		params["side"] = "base"
	}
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

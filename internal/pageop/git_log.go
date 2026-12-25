package pageop

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.GitLog, gitLog{d}) })
}

// gitLog lists the commits between two sides of a checkout. Two commits have the same ones
// between them for ever, so its cursor names these and nothing is kept for the next page. With a
// commit it reads that one: only a SHA names it, which is why that answer holds for ever.
type gitLog struct{ Deps }

func (p gitLog) Normalize(a *pageapi.GitLogArgs) error {
	if a.Worktree == "" {
		return errors.New("expected the path of a checkout")
	}
	if a.Project == "" {
		// The checkout names its project: one spelling for both.
		if a.Project, _, _ = p.Checkout(a.Worktree); a.Project == "" {
			return pageapi.Errorf(pageapi.NotFound, "no project has a checkout at %q", a.Worktree)
		}
	}
	if a.Limit < 0 || a.Limit > project.CompareCommitsMax {
		return fmt.Errorf("limit is from 1 to %d", project.CompareCommitsMax)
	}
	if a.Limit == project.CompareCommitsMax {
		a.Limit = 0 // one spelling of the default
	}
	if a.Commit != "" {
		if a.Base != nil || a.Head != nil || a.After != "" || a.Limit != 0 {
			return errors.New("commit names one commit: give it without base, head, after and limit")
		}
		return nil
	}
	if err := checkSides(&a.Base, &a.Head); err != nil {
		return err
	}
	return checkAfter(a.After)
}

// Names reports that a names one commit, whose answer is the same at any time.
func (gitLog) Names(a pageapi.GitLogArgs) bool { return a.Commit != "" }

func (p gitLog) Read(ctx context.Context, a pageapi.GitLogArgs) (pageapi.GitHistory, error) {
	target := pageapi.CheckoutTarget{Project: a.Project, Worktree: a.Worktree}
	if _, err := p.findCheckout(target); err != nil {
		return pageapi.GitHistory{}, err
	}
	if a.Commit != "" {
		return p.commit(ctx, target, a.Commit)
	}
	base, err := source(*a.Base)
	if err != nil {
		return pageapi.GitHistory{}, err
	}
	head, err := source(*a.Head)
	if err != nil {
		return pageapi.GitHistory{}, err
	}
	from, id, _ := cutCursor(a.After)
	l, err := p.Git.Log(ctx, project.LogRequest{Skip: from, CompareCommitsRequest: project.CompareCommitsRequest{
		ProjectID: a.Project, Path: a.Worktree, Base: base, Head: head}})
	if err != nil {
		return pageapi.GitHistory{}, compareError(ctx, err, "listing this checkout's commits")
	}
	list := digest(a.Project, l.Base.SHA, l.Head.SHA)
	if a.After != "" && id != list {
		return pageapi.GitHistory{}, pageapi.Errorf(pageapi.Changed, "a side is at another commit since the first page")
	}
	if from > l.Total {
		return pageapi.GitHistory{}, errCursor
	}
	out := pageapi.GitHistory{
		Base: resolved(*a.Base, l.Base, l.BaseRef), Head: resolved(*a.Head, l.Head, l.BaseRef),
		Items: make([]pageapi.CheckoutCommit, len(l.Commits)), Total: l.Total,
	}
	for i, c := range l.Commits {
		out.Items[i] = commit(c)
	}
	n, err := pageSize(out.Items, cmp.Or(a.Limit, project.CompareCommitsMax))
	if err != nil {
		return pageapi.GitHistory{}, err
	}
	out.Items = out.Items[:n]
	if out.More = from+n < l.Total; out.More && n > 0 {
		out.Next = cursor(from+n, list)
	}
	return out, nil
}

// commit is one commit with its message, as the only one of a history: from its first parent,
// which is all that it changed.
func (p gitLog) commit(ctx context.Context, a pageapi.CheckoutTarget, sha string) (pageapi.GitHistory, error) {
	c, err := p.Git.Commit(ctx, project.CompareCommitRequest{ProjectID: a.Project, Path: a.Worktree, SHA: sha})
	if err != nil {
		return pageapi.GitHistory{}, compareError(ctx, err, "reading this commit")
	}
	item := commit(c.CompareCommit)
	item.Body = c.Body
	out := pageapi.GitHistory{
		Base:  pageapi.ResolvedSource{Kind: pageapi.DiffEmpty},
		Head:  pageapi.ResolvedSource{Kind: pageapi.DiffRef, Ref: item.SHA, Commit: item.SHA},
		Items: []pageapi.CheckoutCommit{item}, Total: 1,
	}
	if len(item.Parents) > 0 {
		out.Base = pageapi.ResolvedSource{Kind: pageapi.DiffRef, Ref: item.Parents[0], Commit: item.Parents[0]}
	}
	return out, nil
}

// commit is c as a page gets it.
func commit(c project.CompareCommit) pageapi.CheckoutCommit {
	out := pageapi.CheckoutCommit{ShortSHA: c.ShortSHA, Parents: c.Parents, Shallow: c.Shallow, Commit: pageapi.Commit{
		SHA: c.SHA, Subject: c.Subject, Author: commitAuthor(pageapi.CommitAuthor{Name: c.Author, Email: c.AuthorEmail}),
		AuthoredAt: commitTime(c.AuthoredAt), CommittedAt: commitTime(c.CommittedAt),
	}}
	if out.Parents == nil {
		out.Parents = []string{}
	}
	return out
}

// commitAuthor is a, nil when nothing is known of whoever wrote the commit.
func commitAuthor(a pageapi.CommitAuthor) *pageapi.CommitAuthor {
	if a == (pageapi.CommitAuthor{}) {
		return nil
	}
	return &a
}

// commitTime is at in UTC. Whoever makes a commit gives it any time, also one that JSON has no
// text for: that is zero.
func commitTime(at time.Time) time.Time {
	if at = at.UTC(); at.Year() > 0 && at.Before(time.Date(10000, 1, 1, 0, 0, 0, 0, time.UTC)) {
		return at
	}
	return time.Time{}
}

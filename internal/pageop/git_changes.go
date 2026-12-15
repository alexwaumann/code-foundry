package pageop

import (
	"context"
	"errors"
	"log/slog"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.GitChanges, gitChanges{d}) })
}

// gitChanges is a checkout's revision. It is not a field of git.worktrees, whose value would
// then change at every save of a file, and wake each page that only shows counts.
type gitChanges struct{ Deps }

func (gitChanges) Normalize(a *pageapi.CheckoutTarget) error { return checkTarget(*a) }

func (p gitChanges) Read(ctx context.Context, a pageapi.CheckoutTarget) (pageapi.CheckoutChanges, error) {
	if err := p.findCheckout(a); err != nil {
		return pageapi.CheckoutChanges{}, err
	}
	rev, err := p.Git.CheckoutRevision(ctx, a.ProjectID, a.Worktree)
	if err != nil {
		return pageapi.CheckoutChanges{}, compareError(ctx, err, "reading the checkout's status")
	}
	return pageapi.CheckoutChanges{Revision: rev}, nil
}

func (p gitChanges) Changes(a pageapi.CheckoutTarget) []plugin.Change {
	return []plugin.Change{
		plugin.On(p.Bus, func(e project.CheckoutChanged) bool {
			return e.ProjectID == a.ProjectID && (e.Path == "" || e.Path == a.Worktree)
		}),
		// The checkout came or went.
		plugin.On(p.Bus, func(e project.GitStatusChanged) bool { return e.ProjectID == a.ProjectID }),
	}
}

func checkTarget(a pageapi.CheckoutTarget) error {
	if a.ProjectID == "" || a.Worktree == "" {
		return errors.New("expected a project's id and the path of one of its checkouts")
	}
	return nil
}

var errNotGit = pageapi.Errorf(pageapi.NotFound, "the project's folder is not a Git repository")

// findCheckout is nil for a checkout that git.worktrees has, spelled as it has it.
func (d Deps) findCheckout(a pageapi.CheckoutTarget) error {
	st, err := d.gitStatus(a.ProjectID)
	if err != nil {
		return err
	}
	if st.State == project.GitNone {
		return errNotGit
	}
	for _, c := range st.Checkouts {
		if c.Path == a.Worktree {
			return nil
		}
	}
	return pageapi.Errorf(pageapi.NotFound, "the project has no checkout at %q", a.Worktree)
}

// compareError is a failed read of a checkout with a page's code. What git itself said goes
// to the log, since it names the command and the directory.
func compareError(ctx context.Context, err error, doing string) error {
	refusal := func(code pageapi.ErrorCode, sentinel error) error {
		return pageapi.Errorf(code, "%s", strings.TrimPrefix(err.Error(), sentinel.Error()+": "))
	}
	switch {
	case errors.Is(err, project.ErrInvalidArgument):
		return refusal(pageapi.Invalid, project.ErrInvalidArgument)
	case errors.Is(err, project.ErrNotFound):
		return refusal(pageapi.NotFound, project.ErrNotFound)
	case errors.Is(err, project.ErrFailedPrecondition): // git or the folder went since findCheckout
		return refusal(pageapi.NotFound, project.ErrFailedPrecondition)
	case errors.Is(err, context.DeadlineExceeded):
		return pageapi.Errorf(pageapi.Unavailable, "Git did not finish %s within 15 seconds", doing)
	case errors.Is(err, context.Canceled):
		return err
	case errors.Is(err, project.ErrStatusUnread):
		return pageapi.Errorf(pageapi.Unavailable, "the checkout's status could not be read")
	case errors.Is(err, project.ErrObjectsMissing):
		return pageapi.Errorf(pageapi.Failed, "%w", project.ErrObjectsMissing)
	}
	slog.ErrorContext(ctx, "a page's read of a checkout", "doing", doing, "err", err)
	return pageapi.Errorf(pageapi.Failed, "Git failed %s", doing)
}

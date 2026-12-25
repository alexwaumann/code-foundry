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

// checkoutEtag is a checkout's revision: another one whenever a comparison in it could have
// another result. It is no field of worktree.list, whose value would then change at every save
// of a file, and wake each page that only shows counts.
func (d Deps) checkoutEtag(ctx context.Context, a pageapi.CheckoutTarget) (string, error) {
	if _, err := d.findCheckout(a); err != nil {
		return "", err
	}
	rev, err := d.Git.CheckoutRevision(ctx, a.Project, a.Worktree)
	if err != nil && !errors.Is(err, project.ErrStatusUnread) {
		return "", compareError(ctx, err, "reading the checkout's status")
	}
	c, gone := d.findCheckout(a) // again, since the first status may just have been read
	if gone != nil {
		return "", gone
	}
	if err != nil {
		if c.Error != "" {
			return "", pageapi.Errorf(pageapi.Unavailable, "the checkout's status could not be read: %s", c.Error)
		}
		return "", compareError(ctx, err, "reading the checkout's status")
	}
	return rev, nil
}

// checkoutChanges wake who follows what differs in a checkout.
func (d Deps) checkoutChanges(a pageapi.CheckoutTarget) []plugin.Change {
	return []plugin.Change{
		plugin.On(d.Bus, func(e project.CheckoutChanged) bool {
			return e.ProjectID == a.Project && (e.Path == "" || e.Path == a.Worktree)
		}),
		d.statusChange(a.Project, a.Worktree), // it came or went, or cannot be read
		d.followCheckout(a),
	}
}

func checkTarget(a pageapi.CheckoutTarget) error {
	if a.Project == "" || a.Worktree == "" {
		return errors.New("expected a project's id and the path of one of its checkouts")
	}
	return nil
}

var errNotGit = pageapi.Errorf(pageapi.NotFound, "the project's folder is not a Git repository")

// findCheckout is a checkout that worktree.list has, spelled as it has it.
func (d Deps) findCheckout(a pageapi.CheckoutTarget) (project.Checkout, error) {
	st, err := d.gitStatus(a.Project)
	if err != nil {
		return project.Checkout{}, err
	}
	if st.State == project.GitNone {
		return project.Checkout{}, errNotGit
	}
	for _, c := range st.Checkouts {
		if c.Path == a.Worktree {
			return c, nil
		}
	}
	return project.Checkout{}, pageapi.Errorf(pageapi.NotFound, "the project has no checkout at %q", a.Worktree)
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
		return pageapi.Errorf(pageapi.Timeout, "Git did not finish %s within 15 seconds", doing)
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

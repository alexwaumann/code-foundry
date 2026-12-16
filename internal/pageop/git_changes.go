package pageop

import (
	"context"
	"errors"
	"log/slog"
	"path/filepath"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.GitChanges, gitChanges{d}) })
}

// gitChanges is a checkout's uncommitted files and revision. They are not fields of
// git.worktrees, whose value would then change at every save of a file, and wake each page that
// only shows counts.
type gitChanges struct{ Deps }

func (gitChanges) Normalize(a *pageapi.CheckoutTarget) error { return checkTarget(*a) }

func (p gitChanges) Read(ctx context.Context, a pageapi.CheckoutTarget) (pageapi.CheckoutChanges, error) {
	if _, err := p.findCheckout(a); err != nil {
		return pageapi.CheckoutChanges{}, err
	}
	// Before the files: if they change in between, the store says so and they are read again.
	rev, err := p.Git.CheckoutRevision(ctx, a.ProjectID, a.Worktree)
	if err != nil && !errors.Is(err, project.ErrStatusUnread) {
		return pageapi.CheckoutChanges{}, compareError(ctx, err, "reading the checkout's status")
	}
	c, gone := p.findCheckout(a) // again, since the first status may just have been read
	if gone != nil {
		return pageapi.CheckoutChanges{}, gone
	}
	if err != nil {
		if c.Error != "" {
			return pageapi.CheckoutChanges{}, pageapi.Errorf(pageapi.Unavailable, "the checkout's status could not be read: %s", c.Error)
		}
		return pageapi.CheckoutChanges{}, compareError(ctx, err, "reading the checkout's status")
	}
	out := pageapi.CheckoutChanges{Revision: rev}
	if c.Error != "" {
		out.Error, out.ReadAt = c.Error, utc(c.ReadAt)
	}
	files, truncated := p.Git.Uncommitted(a.ProjectID, a.Worktree)
	check := p.Files.CheckEach()
	refused := func(path string) bool { return path != "" && check(filepath.Join(a.Worktree, path)) != nil }
	out.Files = make([]pageapi.ChangedFile, 0, len(files))
	for _, f := range files {
		if !refused(f.Path) && !refused(f.OldPath) {
			out.Files = append(out.Files, pageapi.ChangedFile{Path: f.Path, OldPath: f.OldPath, Status: fileChange(f.Status)})
		}
	}
	n, err := pageSize(out.Files, project.DetailFilesMax)
	if err != nil {
		return pageapi.CheckoutChanges{}, err
	}
	out.FilesTruncated = truncated || n < len(out.Files)
	out.Files = out.Files[:n]
	return out, nil
}

func (p gitChanges) Changes(a pageapi.CheckoutTarget) []plugin.Change {
	return []plugin.Change{
		plugin.On(p.Bus, func(e project.CheckoutChanged) bool {
			return e.ProjectID == a.ProjectID && (e.Path == "" || e.Path == a.Worktree)
		}),
		p.statusChange(a.ProjectID, a.Worktree), // it came or went, or cannot be read
		p.followCheckout(a),
	}
}

func checkTarget(a pageapi.CheckoutTarget) error {
	if a.ProjectID == "" || a.Worktree == "" {
		return errors.New("expected a project's id and the path of one of its checkouts")
	}
	return nil
}

var errNotGit = pageapi.Errorf(pageapi.NotFound, "the project's folder is not a Git repository")

// findCheckout is a checkout that git.worktrees has, spelled as it has it.
func (d Deps) findCheckout(a pageapi.CheckoutTarget) (project.Checkout, error) {
	st, err := d.gitStatus(a.ProjectID)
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

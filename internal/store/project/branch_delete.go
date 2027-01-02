package project

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/detached"
	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// Deleting a branch whose worktree is gone: once `worktree delete` ran,
// --delete-branch had nothing to point at, and an orchestrator told to discard a child's
// work deleted the branch (and origin's) with raw git behind the daemon's back.

// DeleteBranchOptions configures GitChanges.DeleteBranch.
type DeleteBranchOptions struct {
	ProjectID string
	Branch    string
	// Force deletes the branch whatever it holds (unmerged commits are lost). Without
	// it the branch, and with Remote origin's copy, must be merged into the project's
	// default branch (unmergedTip: origin/<default>, else the local one); else nothing
	// is deleted and the error names the commits that are not.
	Force bool
	// Remote also deletes origin's branch (`git push origin --delete <branch>`, leased
	// on the tip that was checked); a branch origin does not have is not an error.
	Remote bool
	// BeforeOrigin runs before a branch goes from an origin on GitHub: every check has
	// passed and nothing is deleted yet, nor will be when it fails (its error is
	// DeleteBranch's). The app's rule for the pull requests based on the branch, which the
	// project store knows nothing of. Nil is nothing.
	BeforeOrigin func(ctx context.Context, b OriginBranch) error
}

// OriginBranch is a branch DeleteBranch is about to delete on GitHub.
type OriginBranch struct {
	Slug   string // "owner/name" of the repository origin pushes to
	Branch string
	// Into is the default branch, which Branch was found merged into; "" with Force, which
	// compares nothing.
	Into string
}

// DeleteBranchResult says what DeleteBranch deleted, and the commits it was at, at which
// RestoreBranch makes it again.
type DeleteBranchResult struct {
	Local, Remote bool
	// LocalTip is the commit the local branch was at, when it went. RemoteTip is origin's, when
	// it went there: "" only when Force went on without reading origin's tip.
	LocalTip, RemoteTip string
}

// DeleteBranch implements GitChanges. The default branch is refused, and so (by git) is a
// branch a worktree has checked out. Neither a local nor (with Remote) an origin branch
// of that name is ErrNotFound. Without Force both tips are checked before anything is
// deleted (fuzz finding git 1: `git branch -d` alone passed a pushed branch, which is
// merged into its own upstream, and origin's copy was never checked at all).
func (g *Git) DeleteBranch(ctx context.Context, o DeleteBranchOptions) (DeleteBranchResult, error) {
	var res DeleteBranchResult
	st := g.project(o.ProjectID)
	if st == nil {
		return res, errNoProject(o.ProjectID)
	}
	m := st.meta.Load()
	if err := requireGit(m); err != nil {
		return res, err
	}
	if err := requireFolder(m); err != nil {
		return res, err
	}
	if err := g.checkBranchName(ctx, m, o.Branch); err != nil {
		return res, err
	}
	if o.Branch == m.DefaultBranch {
		return res, fmt.Errorf("%w: %s is the default branch of %s", ErrInvalidArgument, o.Branch, m.Name)
	}
	// However this ends: it deletes here and then on origin, and one that refuses has
	// fetched what it compared with. The deletion settles its own (finish).
	finishing := false
	defer func() {
		if !finishing {
			g.settleRefs(ctx, m.ID)
		}
	}()
	localTip := g.revParse(ctx, m.Path, "refs/heads/"+o.Branch)
	if localTip != "" {
		// A worktree deleted by hand still "uses" the branch for git.
		g.dropStaleWorktrees(ctx, m, "", o.Branch)
	}
	remoteTip, slug := "", ""
	if o.Remote {
		// The push URL: that is where the branch goes from.
		url, err := g.runner.Run(ctx, m.Path, "remote", "get-url", "--push", "origin")
		if err != nil {
			return res, fmt.Errorf("%w: %s has no origin remote", ErrFailedPrecondition, m.Name)
		}
		slug = ParseGitHubSlug(string(trimNL(url)))
		// Origin's copy may hold commits the remote-tracking ref has not seen: read its tip
		// now, also with Force, since the result and its undo keep it. A failed
		// fetch keeps the ref we have; the push is leased on it, so a copy that moved since is
		// not deleted.
		err = g.fetchRemoteBranch(ctx, m, "origin", o.Branch)
		var ge *GitError
		gone := err != nil && errors.As(err, &ge) && strings.Contains(ge.Stderr, "couldn't find remote ref")
		if gone {
			g.forgetRemoteRef(ctx, m, o.Branch)
		}
		remoteTip = g.revParse(ctx, m.Path, "refs/remotes/origin/"+o.Branch)
		if err != nil && !gone && remoteTip == "" && !o.Force {
			return res, refuse.Passing("%w: could not read origin's %s (--force deletes it unchecked): %w", ErrFailedPrecondition, o.Branch, err)
		}
	}
	if !o.Force {
		for _, tip := range []struct{ label, sha string }{{"branch " + o.Branch, localTip}, {"origin's " + o.Branch, remoteTip}} {
			if tip.sha == "" {
				continue
			}
			if err := g.requireMerged(ctx, m, tip.label, tip.sha); err != nil {
				return res, err
			}
		}
	}
	onOrigin := o.Remote && (o.Force || remoteTip != "")
	finishing = true
	finish := func(ctx context.Context) (DeleteBranchResult, error) {
		defer g.settleRefs(ctx, m.ID)
		return g.deleteBranch(ctx, m, o, localTip, remoteTip, slug, onOrigin)
	}
	if !onOrigin {
		return finish(ctx)
	}
	// From here it changes GitHub: the pull requests on the branch move, then the branch goes. A
	// caller who leaves (a closed page, an interrupted CLI) must not stop it in between, with the
	// pull requests moved and the branch still there, so it goes on to its end.
	return detached.Run(ctx, OriginDeleteTimeout, "Deleting "+o.Branch+" here and on origin", "git.branch.list", finish)
}

// OriginDeleteTimeout bounds what DeleteBranch does once it changes GitHub: the requests that move
// the pull requests based on the branch, each of which may take 30 s, and the push that deletes it.
const OriginDeleteTimeout = fetchTimeout + 2*time.Minute

// deleteBranch is DeleteBranch once every check passed: the pull requests on origin's branch move
// (BeforeOrigin), then the branch goes here and, with onOrigin, on origin.
func (g *Git) deleteBranch(ctx context.Context, m *projectMeta, o DeleteBranchOptions, localTip, remoteTip, slug string, onOrigin bool) (DeleteBranchResult, error) {
	var res DeleteBranchResult
	// git refuses to delete a branch that a worktree has, below: then nothing goes from origin.
	if onOrigin && slug != "" && o.BeforeOrigin != nil && !g.checkedOut(ctx, m, o.Branch) {
		b := OriginBranch{Slug: slug, Branch: o.Branch}
		if !o.Force {
			b.Into = strings.TrimPrefix(shortRef(g.mergeBase(ctx, m)), "origin/")
		}
		if err := o.BeforeOrigin(ctx, b); err != nil {
			return res, err
		}
	}
	// The call's undo is written before anything goes, with what is about to go, and made live
	// with what went: a crash in between leaves a record that the next start settles by what
	// stands (BranchStands).
	var about, went []undo.Part
	if localTip != "" {
		about = append(about, BranchGone{Project: m.ID, Branch: o.Branch, Tip: localTip}.Part())
	}
	if onOrigin && remoteTip != "" {
		about = append(about, BranchGone{Project: m.ID, Branch: o.Branch, Origin: true, Tip: remoteTip}.Part())
	}
	if err := undo.RecordPending(ctx, about...); err != nil {
		return res, err
	}
	defer func() { undo.Happened(ctx, went...) }()
	if localTip != "" {
		// Checked above (or Force): -D, since -d would refuse a squash-merged branch
		// whose upstream is gone. git still refuses a branch a worktree has.
		if err := g.deleteBranchRef(ctx, m, o.Branch); err != nil {
			return res, fmt.Errorf("%w: %w", ErrFailedPrecondition, err)
		}
		res.Local, res.LocalTip = true, localTip
		went = append(went, about[0])
		g.log.Info("branch deleted", "project", m.ID, "branch", o.Branch, "force", o.Force, "tip", localTip)
	}
	if onOrigin {
		pctx, cancel := context.WithTimeout(ctx, fetchTimeout)
		defer cancel()
		// Unleased only when Force went on without reading origin's tip: then the result
		// has no tip of origin's to restore.
		args := []string{"push", "origin", "--delete", o.Branch}
		if remoteTip != "" {
			args = []string{"push", "--force-with-lease=refs/heads/" + o.Branch + ":" + remoteTip, "origin", "--delete", o.Branch}
		}
		_, err := g.runner.Run(pctx, m.Path, args...)
		var ge *GitError
		switch {
		case err == nil:
			res.Remote, res.RemoteTip = true, remoteTip
			if remoteTip != "" {
				went = append(went, about[len(about)-1])
			}
			g.log.Info("branch deleted on origin", "project", m.ID, "branch", o.Branch, "tip", remoteTip)
		case errors.As(err, &ge) && strings.Contains(ge.Stderr, "remote ref does not exist"):
		case errors.As(err, &ge) && strings.Contains(ge.Stderr, "stale info"):
			return res, fmt.Errorf("%w: origin's %s moved while it was checked; nothing deleted there", ErrFailedPrecondition, o.Branch)
		default:
			return res, fmt.Errorf("%w: %w", ErrFailedPrecondition, err)
		}
	}
	if !res.Local && !res.Remote {
		where := "locally"
		if o.Remote {
			where = "locally or on origin"
		}
		return res, fmt.Errorf("%w: no branch %s in %s %s", ErrNotFound, o.Branch, m.Name, where)
	}
	return res, nil
}

// checkBranchName refuses what cannot be a branch's name, and an option for one.
func (g *Git) checkBranchName(ctx context.Context, m *projectMeta, branch string) error {
	if branch == "" || strings.HasPrefix(branch, "-") {
		return fmt.Errorf("%w: invalid branch name %q", ErrInvalidArgument, branch)
	}
	if _, err := g.runner.Run(ctx, m.Path, "check-ref-format", "--branch", branch); err != nil {
		return fmt.Errorf("%w: invalid branch name %q", ErrInvalidArgument, branch)
	}
	return nil
}

// revParse is ref's commit, or "" when there is none.
func (g *Git) revParse(ctx context.Context, dir, ref string) string {
	out, err := g.runner.Run(ctx, dir, "rev-parse", "--verify", "--quiet", ref+"^{commit}")
	if err != nil {
		return ""
	}
	return string(trimNL(out))
}

// checkedOut reports whether a worktree, the main one included, has branch checked out.
func (g *Git) checkedOut(ctx context.Context, m *projectMeta, branch string) bool {
	out, err := g.runner.Run(ctx, m.Path, "for-each-ref", "--format=%(worktreepath)", "refs/heads/"+branch)
	return err == nil && len(trimNL(out)) > 0
}

// mergeBase is the ref a branch must be merged into before it is deleted without force:
// origin/<default>, else the local default branch, else "" (nothing to compare with).
func (g *Git) mergeBase(ctx context.Context, m *projectMeta) string {
	def := m.DefaultBranch
	if def == "" {
		_, err := g.runner.Run(ctx, m.Path, "remote", "get-url", "origin")
		def = g.defaultBranch(ctx, m.Path, "", err == nil)
	}
	for _, ref := range []string{"refs/remotes/origin/" + def, "refs/heads/" + def} {
		if g.refExists(ctx, m.Path, ref) {
			return ref
		}
	}
	return ""
}

// unmerged counts tip's commits that are not in base: 0 when tip is reachable from
// base or its changes landed there as a rebased or squash-merged copy
// (mergedByContent), the rule worktree cleanup uses.
func (g *Git) unmerged(ctx context.Context, dir, tip, base string) (int, error) {
	_, err := g.runner.Run(ctx, dir, "merge-base", "--is-ancestor", tip, base)
	switch {
	case err == nil:
		return 0, nil
	case !isExit(err, 1):
		return 0, err
	case g.mergedByContent(ctx, dir, tip, base):
		return 0, nil
	}
	out, err := g.runner.Run(ctx, dir, "rev-list", "--count", base+".."+tip)
	if err != nil {
		return 0, err
	}
	n, err := strconv.Atoi(string(trimNL(out)))
	if err != nil {
		return 0, fmt.Errorf("rev-list --count: %w", err)
	}
	return n, nil
}

// unmergedTip counts tip's commits not in the project's default branch (mergeBase,
// unmerged), and names that branch ("origin/main"). A tip compared with
// origin/<default> is counted once more after fetching that branch when it is not
// merged, so a branch just merged on GitHub is not refused for a stale ref. No default
// branch to compare with is an error.
func (g *Git) unmergedTip(ctx context.Context, m *projectMeta, tip string) (n int, base string, err error) {
	ref := g.mergeBase(ctx, m)
	if ref == "" {
		return 0, "", fmt.Errorf("%s has no default branch to compare with", m.Name)
	}
	base = shortRef(ref)
	n, err = g.unmerged(ctx, m.Path, tip, ref)
	if err == nil && n > 0 {
		if def, ok := strings.CutPrefix(ref, "refs/remotes/origin/"); ok && g.fetchRemoteBranch(ctx, m, "origin", def) == nil {
			n, err = g.unmerged(ctx, m.Path, tip, ref)
		}
	}
	if err != nil {
		return 0, base, fmt.Errorf("compare with %s: %w", base, err)
	}
	return n, base, nil
}

// requireMerged is nil when tip (what label names: "branch x", "origin's x") is in the
// project's default branch (unmergedTip), else a FailedPrecondition naming the commits
// that are not and pointing at --force.
func (g *Git) requireMerged(ctx context.Context, m *projectMeta, label, tip string) error {
	n, base, err := g.unmergedTip(ctx, m, tip)
	switch {
	case err != nil:
		return fmt.Errorf("%w: %s: %w; --force deletes it unchecked", ErrFailedPrecondition, label, err)
	case n > 0:
		return fmt.Errorf("%w: %s has %s not in %s; --force deletes it anyway", ErrFailedPrecondition, label, commits(n), base)
	}
	return nil
}

// commits is "1 commit" or "n commits".
func commits(n int) string {
	if n == 1 {
		return "1 commit"
	}
	return strconv.Itoa(n) + " commits"
}

// shortRef drops refs/remotes/ or refs/heads/ from ref.
func shortRef(ref string) string {
	if s, ok := strings.CutPrefix(ref, "refs/remotes/"); ok {
		return s
	}
	return strings.TrimPrefix(ref, "refs/heads/")
}

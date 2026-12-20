package gitops

import (
	"cmp"
	"context"
	"fmt"
	"path/filepath"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/repolock"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
)

// label names a worktree in titles: its branch, else its directory name.
func (t target) label() string {
	if t.branch != "" {
		return t.branch
	}
	return filepath.Base(t.path)
}

// resolveRemote is resolve for operations that talk to a remote: a worktree of a
// local-only repository fails with ErrNoRemote before any git probe or operation is
// recorded.
func (m *Manager) resolveRemote(worktreePath string, needBranch bool) (target, error) {
	t, wt, found, err := m.resolvePath(worktreePath)
	if err != nil {
		return target{}, err
	}
	if !t.own && IsLocalOnly(t.project) {
		return target{}, fmt.Errorf("%s: %w", t.project.Name, ErrNoRemote)
	}
	if needBranch {
		m.resolveBranch(&t, wt, found)
	}
	return t, nil
}

// Fetch implements Store: `git fetch --prune`, or `git fetch --prune -- <remote>
// [+refs/heads/<branch>:refs/remotes/<remote>/<branch>]`.
func (m *Manager) Fetch(ctx context.Context, o FetchOptions) (operation.Op, error) {
	args, err := fetchArgs(o)
	if err != nil {
		return operation.Op{}, err
	}
	t, err := m.resolveRemote(o.WorktreePath, o.Branch == "")
	if err != nil {
		return operation.Op{}, err
	}
	title, part := "Fetch "+t.label(), repolock.RemoteRefs
	if o.Branch != "" {
		title, part = "Fetch "+o.Remote+"/"+o.Branch, repolock.RemoteRef(o.Remote, o.Branch)
	}
	return m.submit(ctx, operation.KindFetch, title, t, postOp{moves: movesRemoteRefs}, func(ctx context.Context, x *Run) (string, string, error) {
		res, err := x.gitHolding(ctx, part, args...)
		if err != nil {
			return "", "", err
		}
		return fetchSummary(res.Combined), "", nil
	})
}

// fetchArgs builds Fetch's git arguments. A remote or branch that could be read as an
// option, or a branch that is not a plain ref name, is operation.ErrInvalidArgument.
func fetchArgs(o FetchOptions) ([]string, error) {
	args := []string{"fetch", "--prune"}
	if o.Remote == "" {
		if o.Branch != "" {
			return nil, fmt.Errorf("%w: a branch to fetch needs a remote", operation.ErrInvalidArgument)
		}
		return args, nil
	}
	if !validRefPart(o.Remote) || strings.Contains(o.Remote, "/") {
		return nil, fmt.Errorf("%w: invalid remote name %q", operation.ErrInvalidArgument, o.Remote)
	}
	args = append(args, "--", o.Remote)
	if o.Branch != "" {
		if !validRefPart(o.Branch) {
			return nil, fmt.Errorf("%w: invalid branch name %q", operation.ErrInvalidArgument, o.Branch)
		}
		args = append(args, "+refs/heads/"+o.Branch+":refs/remotes/"+o.Remote+"/"+o.Branch)
	}
	return args, nil
}

// validRefPart is a conservative git check-ref-format: no leading "-", no characters
// git forbids in ref names (and none that would change a refspec), no "..", "@{", "//",
// and no component that starts with "." or ends with ".lock".
func validRefPart(s string) bool {
	if s == "" || s == "@" || strings.HasPrefix(s, "-") || strings.HasPrefix(s, "/") || strings.HasSuffix(s, "/") || strings.HasSuffix(s, ".") ||
		strings.Contains(s, "..") || strings.Contains(s, "@{") || strings.Contains(s, "//") {
		return false
	}
	for _, r := range s {
		if r <= ' ' || r == 0x7f || strings.ContainsRune("~^:?*[\\", r) {
			return false
		}
	}
	for c := range strings.SplitSeq(s, "/") {
		if strings.HasPrefix(c, ".") || strings.HasSuffix(c, ".lock") {
			return false
		}
	}
	return true
}

// errRebasing refuses a pull. The rebase is the user's, with whatever they resolved in it.
var errRebasing = &opError{summary: "a rebase is in progress in this worktree: continue or abort it, then pull"}

// Pull implements Store: `git pull --ff-only`, or `--rebase`. A rebase of the pull's that
// stops on conflicts is aborted so the worktree is left as it was. git pull is a fetch and a
// merge (or rebase) in one process, so other fetches in the repository wait for both. With
// o.Fetched there is only the merge, and nobody waits for its hooks.
func (m *Manager) Pull(ctx context.Context, o PullOptions) (operation.Op, error) {
	t, err := m.resolveRemote(o.WorktreePath, o.Title == "")
	if err != nil {
		return operation.Op{}, err
	}
	title := "Pull " + t.label()
	mode := "--ff-only"
	if o.Rebase {
		title, mode = "Pull --rebase "+t.label(), "--rebase"
	}
	title = cmp.Or(o.Title, title)
	return m.submit(ctx, operation.KindPull, title, t, postOp{moves: movesRemoteRefs}, func(ctx context.Context, x *Run) (string, string, error) {
		if o.Fetched {
			return x.fastForward(ctx)
		}
		res, err := x.gitHoldingIf(ctx, repolock.RemoteRefs, func(ctx context.Context) error {
			if o.Rebase && x.rebaseInProgress(ctx) {
				return errRebasing
			}
			return nil
		}, "pull", mode)
		if err == nil {
			return pullSummary(res.Combined, o.Rebase), "", nil
		}
		if o.Rebase && err != errRebasing && ctx.Err() == nil && x.rebaseInProgress(ctx) {
			if _, aerr := x.git(ctx, "rebase", "--abort"); aerr == nil {
				return "", "", &opError{summary: "rebase stopped on conflicts and was aborted; the worktree is unchanged"}
			}
		}
		return "", "", err
	})
}

// fastForward is what `git pull --ff-only` does once it has fetched.
func (x *Run) fastForward(ctx context.Context) (string, string, error) {
	res, err := x.git(ctx, "merge", "--ff-only", "@{upstream}")
	if err != nil {
		return "", "", err
	}
	if on, _ := x.probe(ctx, "config", "--type=bool", "submodule.recurse"); on == "true" {
		if _, err := x.git(ctx, "submodule", "update", "--recursive", "--checkout"); err != nil {
			return "", "", err
		}
	}
	return pullSummary(res.Combined, false), "", nil
}

// rebaseInProgress reports whether the worktree is in the middle of a rebase.
func (x *Run) rebaseInProgress(ctx context.Context) bool {
	for _, p := range []string{"rebase-merge", "rebase-apply"} {
		out, ok := x.probe(ctx, "rev-parse", "--path-format=absolute", "--git-path", p)
		if ok && dirExists(out) {
			return true
		}
	}
	return false
}

// Push implements Store.
func (m *Manager) Push(ctx context.Context, o PushOptions) (operation.Op, error) {
	t, err := m.resolveRemote(o.WorktreePath, true)
	if err != nil {
		return operation.Op{}, err
	}
	title := "Push " + t.label()
	if o.ForceWithLease {
		title = "Force-push " + t.label()
	}
	return m.submit(ctx, operation.KindPush, title, t, afterPush(m.slug(t)), func(ctx context.Context, x *Run) (string, string, error) {
		branch, err := x.CurrentBranch(ctx)
		if err != nil {
			return "", "", err
		}
		summary, err := x.Push(ctx, branch, o.ForceWithLease)
		return summary, "", err
	})
}

// CurrentBranch returns the checked-out branch, which becomes the operation's, failing on a
// detached HEAD. It reads .git/HEAD directly (0 subprocesses) and only falls back to `git
// symbolic-ref` when HEAD cannot be parsed directly.
func (x *Run) CurrentBranch(ctx context.Context) (string, error) {
	b, err := x.currentBranch(ctx)
	if err == nil {
		x.Branch = b
	}
	return b, err
}

func (x *Run) currentBranch(ctx context.Context) (string, error) {
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	if b, attached, ok := readHeadBranch(x.Dir); ok {
		if !attached {
			return "", &opError{summary: "HEAD is detached: check out a branch first"}
		}
		return b, nil
	}
	out, ok := x.probe(ctx, "symbolic-ref", "--quiet", "--short", "HEAD")
	switch {
	case ctx.Err() != nil:
		return "", ctx.Err()
	case !ok:
		return "", &opError{summary: "HEAD is detached: check out a branch first"}
	}
	return out, nil
}

// Push pushes branch and returns a summary of what that did. Without an upstream it pushes to origin and then makes what it pushed
// to the upstream (track), so a new feature branch (created with --no-track by the project
// store) has one; with one it runs plain `git push`.
//
// The push itself holds nothing: it can take minutes (a pre-push hook, a slow network), and
// the one thing of the repository's it writes is its branch's remote-tracking ref, without
// minding what that was. Where remote.origin.push is set, only git knows what the branch is
// called on origin, and `git push -u` writes the config as well, without its turn.
func (x *Run) Push(ctx context.Context, branch string, force bool) (string, error) {
	args := []string{"push"}
	if force {
		args = append(args, "--force-with-lease")
	}
	remote, track := "origin", false
	up, hasUpstream := x.probe(ctx, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}")
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	if !hasUpstream {
		if _, ok := x.probe(ctx, "remote", "get-url", "origin"); !ok {
			if ctx.Err() != nil {
				return "", ctx.Err()
			}
			return "", &opError{summary: "no upstream and no remote named origin"}
		}
		x.Note("# %s has no upstream: pushing to origin and setting one", branch)
		if _, named := x.probe(ctx, "config", "--get", "remote.origin.push"); named {
			args = append(args, "-u")
		} else {
			track = true
		}
		args = append(args, "origin", branch)
	} else if r, name, ok := strings.Cut(up, "/"); ok {
		remote = r
		if name != branch && x.pushesByName(ctx) {
			// Git refuses it too, but advises first how to push to the upstream, which is usually main.
			return "", &opError{summary: fmt.Sprintf("%s tracks %s, a branch of another name, so nothing was pushed; to push it under its own name: git push -u origin %s", branch, up, branch)}
		}
	}
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	res, err := x.git(ctx, args...)
	if err != nil {
		return "", err
	}
	summary := pushSummary(res.Combined, branch, remote)
	x.pushed = summary != UpToDate || !hasUpstream
	if track {
		if err := x.track(ctx, branch); err != nil {
			return "", err
		}
	}
	return summary, nil
}

// pushesByName reports whether `git push` takes only a branch that has the name of its upstream
// (push.default=simple, which is the default): nothing is set that says otherwise.
func (x *Run) pushesByName(ctx context.Context) bool {
	set, _ := x.probe(ctx, "config", "--get-regexp", `^(push\.default|remote\.pushdefault|remote\..*\.push|branch\..*\.pushremote)$`)
	return set == "" || set == "push.default simple"
}

// PushOwn is Push for a branch that must arrive under its own name, as the head of a pull
// request has to. One that tracks a branch of another name (`git switch -c feat origin/main`
// has git set that up) goes to origin's branch of its own name, which it tracks from then on.
func (x *Run) PushOwn(ctx context.Context, branch string) (string, error) {
	ref := "refs/heads/" + branch
	tracked, ok := x.probe(ctx, "config", "--get", "branch."+branch+".merge")
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	if !ok || tracked == ref {
		return x.Push(ctx, branch, false)
	}
	x.Note("# %s tracks %s: pushing it to origin under its own name", branch, strings.TrimPrefix(tracked, "refs/heads/"))
	// Both sides, in full: with push.default=upstream, `git push origin <branch>` goes to the
	// branch it tracks.
	res, err := x.git(ctx, "push", "origin", ref+":"+ref)
	if err != nil {
		return "", err
	}
	x.pushed = true
	return pushSummary(res.Combined, branch, "origin"), x.track(ctx, branch)
}

// DefaultBranch asks origin for its default branch. What the repository has of it here may be
// from before it was changed there.
func (x *Run) DefaultBranch(ctx context.Context) (string, error) {
	res, err := x.git(ctx, "ls-remote", "--symref", "origin", "HEAD")
	if err != nil {
		return "", err
	}
	for _, l := range operation.Lines(res.Stdout) {
		if ref, ok := strings.CutPrefix(l, "ref: refs/heads/"); ok {
			return strings.TrimSuffix(strings.TrimSpace(ref), "\tHEAD"), nil
		}
	}
	return "", &opError{summary: "origin has no default branch yet: push that one first"}
}

// OnOrigin reports whether origin's branch has all of HEAD's commits, as far as is known here.
func (x *Run) OnOrigin(ctx context.Context, branch string) bool {
	_, ok := x.probe(ctx, "merge-base", "--is-ancestor", "HEAD", "refs/remotes/origin/"+branch)
	return ok
}

// track makes origin's branch the upstream of branch, which was just pushed there: what
// `git push -u` writes after its push. It writes it as git does, rather than have `git
// branch` work it out from a remote-tracking ref, which need not exist nor be origin's
// branch. Failing to write it fails no push, there as here, and the transcript says why. The
// error is that ctx ended.
func (x *Run) track(ctx context.Context, branch string) error {
	section := "branch." + branch + "."
	settings := [][2]string{{section + "remote", "origin"}, {section + "merge", "refs/heads/" + branch}}
	if v, _ := x.probe(ctx, "config", "--get", "branch.autoSetupRebase"); v == "remote" || v == "always" {
		settings = append(settings, [2]string{section + "rebase", "true"})
	}
	err := x.m.opts.Repos.Do(ctx, x.Dir, repolock.Config, func(ctx context.Context) error {
		for _, s := range settings {
			if _, err := x.git(ctx, "config", "--replace-all", s[0], s[1]); err != nil {
				return err
			}
		}
		return nil
	})
	if ctx.Err() == nil {
		return nil
	}
	return err
}

// HeadSubject returns the subject of HEAD's commit, which may be empty.
func (x *Run) HeadSubject(ctx context.Context) (string, error) {
	res, err := x.git(ctx, "log", "-1", "--format=%s")
	return strings.TrimSpace(res.Stdout), err
}

// Job is another package's work on a checkout (internal/workflow/pr).
type Job struct {
	Kind         operation.Kind
	WorktreePath string
	// Title gets the checkout's branch, else its directory's name, after it.
	Title string
	// Pushes: Body pushes the branch (Run.Push), so what follows a push follows the job.
	Pushes bool
	// Body has the checkout to itself, so it pushes with Run.Push: Manager.Push would wait
	// for the turn the job holds.
	Body func(ctx context.Context, x *Run) (summary, url string, err error)
}

// Do runs j as one operation, in its checkout's turn, and waits for it. Like every
// operation that needs a remote, it is refused with ErrNoRemote where there is none.
func (m *Manager) Do(ctx context.Context, j Job) (operation.Op, error) {
	t, err := m.resolveRemote(j.WorktreePath, true)
	if err != nil {
		return operation.Op{}, err
	}
	slug := m.slug(t)
	var post postOp
	if j.Pushes {
		post = afterPush(slug)
	}
	return m.submit(ctx, j.Kind, j.Title+" "+t.label(), t, post, func(ctx context.Context, x *Run) (string, string, error) {
		x.GitHubSlug = slug
		return j.Body(ctx, x)
	})
}

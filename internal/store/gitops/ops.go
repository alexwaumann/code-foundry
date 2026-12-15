package gitops

import (
	"cmp"
	"context"
	"fmt"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/repolock"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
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
	if IsLocalOnly(t.project) {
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
	return m.submit(ctx, operation.KindFetch, title, t, postOp{refresh: refreshProject}, func(ctx context.Context, x *run) (string, string, error) {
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
	return m.submit(ctx, operation.KindPull, title, t, postOp{refresh: refreshProject}, func(ctx context.Context, x *run) (string, string, error) {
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
func (x *run) fastForward(ctx context.Context) (string, string, error) {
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
func (x *run) rebaseInProgress(ctx context.Context) bool {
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
	post := postOp{
		refresh:       refreshPush,
		notifyGH:      true,
		githubSlug:    t.project.GitHubSlug,
		defaultBranch: t.project.DefaultBranch,
		worktreePath:  t.worktreePath,
	}
	return m.submit(ctx, operation.KindPush, title, t, post, func(ctx context.Context, x *run) (string, string, error) {
		branch, err := x.branch(ctx)
		if err != nil {
			return "", "", err
		}
		x.Branch = branch
		return x.push(ctx, branch, o.ForceWithLease)
	})
}

// branch returns the checked-out branch, failing on a detached HEAD. It reads .git/HEAD
// directly (0 subprocesses) and only falls back to `git symbolic-ref` when HEAD cannot
// be parsed directly.
func (x *run) branch(ctx context.Context) (string, error) {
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

// push pushes branch. Without an upstream it pushes to origin and then makes what it pushed
// to the upstream (track), so a new feature branch (created with --no-track by the project
// store) has one; with one it runs plain `git push`.
//
// The push itself holds nothing: it can take minutes (a pre-push hook, a slow network), and
// the one thing of the repository's it writes is its branch's remote-tracking ref, without
// minding what that was. Where remote.origin.push is set, only git knows what the branch is
// called on origin, and `git push -u` writes the config as well, without its turn.
func (x *run) push(ctx context.Context, branch string, force bool) (string, string, error) {
	args := []string{"push"}
	if force {
		args = append(args, "--force-with-lease")
	}
	remote, track := "origin", false
	up, hasUpstream := x.probe(ctx, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}")
	if ctx.Err() != nil {
		return "", "", ctx.Err()
	}
	if !hasUpstream {
		if _, ok := x.probe(ctx, "remote", "get-url", "origin"); !ok {
			if ctx.Err() != nil {
				return "", "", ctx.Err()
			}
			return "", "", &opError{summary: "no upstream and no remote named origin"}
		}
		x.Note("# %s has no upstream: pushing to origin and setting one", branch)
		if _, named := x.probe(ctx, "config", "--get", "remote.origin.push"); named {
			args = append(args, "-u")
		} else {
			track = true
		}
		args = append(args, "origin", branch)
		x.setUpstream = true
	} else if r, _, ok := strings.Cut(up, "/"); ok {
		remote = r
	}
	res, err := x.git(ctx, args...)
	if err != nil {
		return "", "", err
	}
	if track {
		if err := x.track(ctx, branch); err != nil {
			return "", "", err
		}
	}
	return pushSummary(res.Combined, branch, remote), "", nil
}

// track makes origin's branch the upstream of branch, which was just pushed there: what
// `git push -u` writes after its push. It writes it as git does, rather than have `git
// branch` work it out from a remote-tracking ref, which need not exist nor be origin's
// branch. Failing to write it fails no push, there as here, and the transcript says why. The
// error is that ctx ended.
func (x *run) track(ctx context.Context, branch string) error {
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

// CreatePR implements Store: push the branch (setting its upstream if needed), then
// `gh pr create`. An existing pull request for the branch counts as success and
// returns its URL.
func (m *Manager) CreatePR(ctx context.Context, o CreatePROptions) (operation.Op, error) {
	t, err := m.resolveRemote(o.WorktreePath, true)
	if err != nil {
		return operation.Op{}, err
	}
	slug := t.project.GitHubSlug
	post := postOp{
		refresh:       refreshPush,
		notifyGH:      true,
		githubSlug:    slug,
		defaultBranch: t.project.DefaultBranch,
		worktreePath:  t.worktreePath,
	}
	return m.submit(ctx, operation.KindPRCreate, "Create PR for "+t.label(), t, post, func(ctx context.Context, x *run) (string, string, error) {
		ghBin, err := m.gh()
		if err != nil {
			return "", "", err
		}
		branch, err := x.branch(ctx)
		if err != nil {
			return "", "", err
		}
		x.Branch = branch
		title := strings.TrimSpace(o.Title)
		if title == "" {
			res, err := x.git(ctx, "log", "-1", "--format=%s")
			if err != nil {
				return "", "", err
			}
			if title = strings.TrimSpace(res.Stdout); title == "" {
				return "", "", &opError{summary: "no title given and HEAD has no commit subject"}
			}
		}
		if _, _, err := x.push(ctx, branch, false); err != nil {
			return "", "", err
		}
		args := []string{"pr", "create", "--head", branch, "--title", title, "--body", o.Body}
		if o.Draft {
			args = append(args, "--draft")
		}
		if o.Base != "" {
			args = append(args, "--base", o.Base)
		}
		if slug != "" {
			args = append(args, "--repo", slug)
		}
		res, err := x.Exec(ctx, operation.Cmd{Name: ghBin, Args: args})
		if err != nil {
			if u, n := findPRURL(res.Combined); u != "" && strings.Contains(res.Combined, "already exists") {
				return "pull request #" + n + " already exists", u, nil
			}
			return "", "", err
		}
		u, n := findPRURL(res.Stdout)
		if u == "" {
			return "created pull request", "", nil
		}
		kind := "pull request"
		if o.Draft {
			kind = "draft pull request"
		}
		return fmt.Sprintf("created %s #%s", kind, n), u, nil
	})
}

// OpenPR implements Store: find the branch's pull request in the GitHub cache (0ms
// latency, no gh subprocess) when available, falling back to `gh pr view` on a cache
// miss, and open it in the default browser.
func (m *Manager) OpenPR(ctx context.Context, worktreePath string) (operation.Op, error) {
	t, err := m.resolveRemote(worktreePath, true)
	if err != nil {
		return operation.Op{}, err
	}
	slug := t.project.GitHubSlug
	return m.submit(ctx, operation.KindPROpen, "Open PR for "+t.label(), t, postOp{}, func(ctx context.Context, x *run) (string, string, error) {
		branch, err := x.branch(ctx)
		if err != nil {
			return "", "", err
		}
		x.Branch = branch
		if m.opts.GitHub != nil && slug != "" {
			if u, num, ok := m.opts.GitHub.OpenBranchPR(slug, branch); ok && u != "" {
				n := strconv.Itoa(num)
				if num <= 0 {
					_, n = findPRURL(u)
				}
				x.Note("# cached open pull request #%s: %s", n, u)
				if _, err := x.Exec(ctx, operation.Cmd{Name: m.opts.Open, Args: []string{u}}); err != nil {
					return "", u, err
				}
				return "opened pull request #" + n, u, nil
			}
		}
		ghBin, err := m.gh()
		if err != nil {
			return "", "", err
		}
		args := []string{"pr", "view", branch, "--json", "url,number", "--jq", ".url"}
		if slug != "" {
			args = append(args, "--repo", slug)
		}
		res, err := x.Exec(ctx, operation.Cmd{Name: ghBin, Args: args})
		if err != nil {
			return "", "", err
		}
		u, n := findPRURL(res.Stdout)
		if u == "" {
			return "", "", &opError{summary: "gh returned no pull request URL"}
		}
		if _, err := x.Exec(ctx, operation.Cmd{Name: m.opts.Open, Args: []string{u}}); err != nil {
			return "", u, err
		}
		return "opened pull request #" + n, u, nil
	})
}

// gh returns the gh executable.
func (m *Manager) gh() (string, error) {
	if m.opts.Gh != "" {
		return m.opts.Gh, nil
	}
	p, err := gh.LookPath()
	if err != nil {
		return "", &opError{summary: "gh is not installed (brew install gh)"}
	}
	return p, nil
}

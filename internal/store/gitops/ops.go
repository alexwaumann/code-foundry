package gitops

import (
	"cmp"
	"context"
	"fmt"
	"path/filepath"
	"strconv"
	"strings"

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
	title := "Fetch " + t.label()
	if o.Branch != "" {
		title = "Fetch " + o.Remote + "/" + o.Branch
	}
	return m.submit(ctx, operation.KindFetch, title, t, postOp{refresh: refreshProject}, func(ctx context.Context, x *run) (string, string, error) {
		res, err := x.git(ctx, args...)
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

// Pull implements Store: `git pull --ff-only`, or `--rebase`. A rebase that stops on
// conflicts is aborted so the worktree is left as it was.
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
		res, err := x.git(ctx, "pull", mode)
		if err == nil {
			return pullSummary(res.Combined, o.Rebase), "", nil
		}
		if o.Rebase && ctx.Err() == nil && x.rebaseInProgress(ctx) {
			if _, aerr := x.git(ctx, "rebase", "--abort"); aerr == nil {
				return "", "", &opError{summary: "rebase stopped on conflicts and was aborted; the worktree is unchanged"}
			}
		}
		return "", "", err
	})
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

// push pushes branch. Without an upstream it runs `git push -u origin <branch>`, so a
// new feature branch (created with --no-track by the project store) gets origin/<branch>
// as its upstream; with one it runs plain `git push`.
func (x *run) push(ctx context.Context, branch string, force bool) (string, string, error) {
	args := []string{"push"}
	if force {
		args = append(args, "--force-with-lease")
	}
	remote := "origin"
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
		x.Note("# %s has no upstream: pushing to origin/%s and setting it as upstream", branch, branch)
		args = append(args, "-u", "origin", branch)
		x.setUpstream = true
	} else if r, _, ok := strings.Cut(up, "/"); ok {
		remote = r
	}
	res, err := x.git(ctx, args...)
	if err != nil {
		return "", "", err
	}
	return pushSummary(res.Combined, branch, remote), "", nil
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

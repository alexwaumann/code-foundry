package pageop

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider {
		return plugin.Watched(pageapi.DiffGet, diffGet{Deps: d, compare: &gitCompare{Deps: d}})
	})
}

// diffGet is what differs in a checkout or in a pull request. A checkout's list is what the
// project store compares (git_compare.go), followed by its revision (git_changes.go); a pull
// request's is the parts of its patch (pr_diff.go), which never change at one head commit.
type diffGet struct {
	Deps
	compare *gitCompare
}

// target is whether a names a checkout, or else a pull request.
func target(t pageapi.DiffTarget) (checkout bool, err error) {
	switch byCheckout, byPR := t.Project != "" || t.Worktree != "", t.Repo != "" || t.Number != 0; {
	case byCheckout && byPR:
		return false, errors.New("expected a checkout (project and worktree) or a pull request (repo and number), not both")
	case byCheckout:
		return true, checkTarget(checkoutTarget(t))
	case byPR:
		pr := pageapi.PullRequestTarget{Repo: t.Repo, Number: t.Number}
		return false, normalizeTarget(&pr)
	}
	return false, errors.New("expected a checkout (project and worktree) or a pull request (repo and number)")
}

// side is a side of a checkout's comparison as diff.get names it ("" for def).
func side(s string, def pageapi.DiffSourceKind) (*pageapi.DiffSource, error) {
	out := &pageapi.DiffSource{Kind: def}
	switch s {
	case "":
	case "working":
		out.Kind = pageapi.DiffWorkingTree
	case "staged":
		out.Kind = pageapi.DiffIndex
	case "merge-base":
		out.Kind = pageapi.DiffMergeBase
	case "empty":
		out.Kind = pageapi.DiffEmpty
	default:
		out.Kind, out.Ref = pageapi.DiffRef, s
	}
	_, err := source(*out)
	return out, err
}

// commitSHA is a side of a pull request: its full commit, in lower case.
func commitSHA(s, name string) (string, error) {
	if !gh.IsCommitSHA(s) {
		return "", fmt.Errorf("a pull request's %s is the full SHA of its commit", name)
	}
	return strings.ToLower(s), nil
}

func (p diffGet) Normalize(a *pageapi.DiffGetArgs) error {
	checkout, err := target(a.DiffTarget)
	if err != nil {
		return err
	}
	if !checkout {
		if a.Paths != nil {
			return errors.New("paths is of a checkout: a pull request's patch is all of it")
		}
		if a.Head != "" {
			if a.Head, err = commitSHA(a.Head, "head"); err != nil {
				return err
			}
		}
		if a.Base != "" {
			if a.Base, err = commitSHA(a.Base, "base"); err != nil {
				return err
			}
		}
		pr := pageapi.PullRequestTarget{Repo: a.Repo, Number: a.Number}
		_ = normalizeTarget(&pr)
		a.Repo = pr.Repo
		if _, _, _, err := patchAfter(a.After); err != nil {
			return err
		}
		return nil
	}
	c := compareArgs{CheckoutTarget: checkoutTarget(a.DiffTarget), Paths: a.Paths, After: a.After}
	if c.Base, err = side(a.Base, pageapi.DiffMergeBase); err != nil {
		return err
	}
	if c.Head, err = side(a.Head, pageapi.DiffWorkingTree); err != nil {
		return err
	}
	if err := p.compare.Normalize(&c); err != nil {
		return err
	}
	a.Paths = c.Paths
	return nil
}

// patchAfter is a pull request's after: the byte of the patch and the file of its list to go
// on at, and the patch's etag.
func patchAfter(after string) (offset, item int, etag string, err error) {
	if after == "" {
		return 0, 0, "", nil
	}
	parts := strings.SplitN(after, ".", 3)
	if len(parts) == 3 {
		offset, err = strconv.Atoi(parts[0])
		if err == nil {
			item, err = strconv.Atoi(parts[1])
		}
		etag = parts[2]
	}
	if len(parts) != 3 || err != nil || offset <= 0 || item < 0 || etag == "" {
		return 0, 0, "", errors.New("after is not the next of an earlier page")
	}
	return offset, item, etag, nil
}

func (p diffGet) Read(ctx context.Context, a pageapi.DiffGetArgs) (pageapi.Differences, error) {
	if a.Repo != "" {
		return p.patch(ctx, a)
	}
	// Before the files: if they change in between, the store says so and they are read again.
	etag, err := p.checkoutEtag(ctx, checkoutTarget(a.DiffTarget))
	if err != nil {
		return pageapi.Differences{}, err
	}
	out, err := p.compare.Read(ctx, compareOf(a))
	if err != nil {
		return pageapi.Differences{}, err
	}
	out.Etag = etag
	return out, nil
}

// compareOf is the comparison of a checkout that a names, normalized.
func compareOf(a pageapi.DiffGetArgs) compareArgs {
	c := compareArgs{CheckoutTarget: checkoutTarget(a.DiffTarget), Paths: a.Paths, After: a.After}
	c.Base, _ = side(a.Base, pageapi.DiffMergeBase)
	c.Head, _ = side(a.Head, pageapi.DiffWorkingTree)
	return c
}

// prPageBytes bounds a page's files of a pull request, written as JSON, so that they and the
// part of the patch beside them stay under the host's limit for a result.
const prPageBytes = 512 << 10

// patch is a page of a pull request's diff: its files, as a checkout's are listed, and a part of
// its patch, each going on where the page before ended. Without a head it is the pull request's
// head now.
func (p diffGet) patch(ctx context.Context, a pageapi.DiffGetArgs) (pageapi.Differences, error) {
	offset, item, etag, _ := patchAfter(a.After)
	t := pageapi.PullRequestTarget{Repo: a.Repo, Number: a.Number}
	head := a.Head
	if head == "" {
		res, err := p.pullRequest(ctx, t)
		if err != nil {
			return pageapi.Differences{}, err
		}
		if head = strings.ToLower(res.GetDetail().GetPullRequest().GetHeadSha()); !gh.IsCommitSHA(head) {
			return pageapi.Differences{}, pageapi.Errorf(pageapi.Unavailable, "the pull request's head commit is not known yet")
		}
	}
	part, err := prDiff{p.Deps}.Read(ctx, prDiffArgs{
		prRevision: prRevision{PullRequestTarget: t, HeadSHA: head},
		BaseSHA:    a.Base, Offset: offset, Etag: etag,
	})
	if err != nil {
		return pageapi.Differences{}, err
	}
	files, skipped := patchFiles(part.whole)
	out := pageapi.Differences{
		Base:  pageapi.ResolvedSource{Kind: pageapi.DiffRef, Ref: a.Base, Commit: part.BaseSHA},
		Head:  pageapi.ResolvedSource{Kind: pageapi.DiffRef, Ref: a.Head, Commit: part.HeadSHA},
		Items: []pageapi.ComparedFile{}, SkippedNames: skipped, UnmatchedPaths: []string{}, Etag: part.Etag,
		Totals: pageapi.CompareTotals{Files: len(files)},
		Patch:  &pageapi.Patch{Size: part.Size, Offset: offset, Truncated: part.Truncated, FileContents: part.FileContents},
	}
	if item > len(files) {
		return pageapi.Differences{}, pageapi.Errorf(pageapi.Invalid, "the patch has only %d files", len(files))
	}
	for _, f := range files {
		out.Totals.Added += f.Added
		out.Totals.Deleted += f.Deleted
	}
	used := 0
	for _, f := range files[item:] {
		f.HeadEtag = part.HeadSHA
		raw, _ := json.Marshal(f) // a struct of strings, numbers and booleans always encodes
		if len(out.Items) == comparePageFiles || len(out.Items) > 0 && used+len(raw) > prPageBytes {
			break
		}
		used += len(raw)
		out.Items = append(out.Items, f)
	}
	if at, next := cmp.Or(part.Next, part.Size), item+len(out.Items); part.Next > 0 || next < len(files) {
		// Once the patch is done and its files are not, the pages after have its end, and no part.
		out.More, out.Next = true, fmt.Sprintf("%d.%d.%s", at, next, part.Etag)
	}
	return out, nil
}

// etagPart is the part of a checkout's diff.get that is its etag alone: a page that follows only
// that, to read the list again at its own pace, costs a status and no comparison.
const etagPart = "etag"

func (diffGet) Part(fields []string) string {
	if len(fields) == 1 && fields[0] == etagPart {
		return etagPart
	}
	return ""
}

func (p diffGet) ReadPart(ctx context.Context, a pageapi.DiffGetArgs, part string) (pageapi.Differences, error) {
	if part != etagPart || a.Repo != "" {
		return p.Read(ctx, a)
	}
	etag, err := p.checkoutEtag(ctx, checkoutTarget(a.DiffTarget))
	if err != nil {
		return pageapi.Differences{}, err
	}
	// The rest is left out of what the page gets, and is still a record of its type: the sides
	// as they were asked for.
	base, _ := side(a.Base, pageapi.DiffMergeBase)
	head, _ := side(a.Head, pageapi.DiffWorkingTree)
	return pageapi.Differences{
		Base: pageapi.ResolvedSource{Kind: base.Kind, Ref: base.Ref}, Head: pageapi.ResolvedSource{Kind: head.Kind, Ref: head.Ref},
		Items: []pageapi.ComparedFile{}, UnmatchedPaths: []string{}, Etag: etag,
	}, nil
}

// ChangesPart: the etag alone keeps no comparison.
func (p diffGet) ChangesPart(a pageapi.DiffGetArgs, part string) []plugin.Change {
	if part == etagPart && a.Repo == "" {
		return p.checkoutChanges(checkoutTarget(a.DiffTarget))
	}
	return p.Changes(a)
}

// Names: a pull request's head commit alone has another patch each time its base moves, and
// without a head it is of the head that the pull request has now.
func (diffGet) Names(a pageapi.DiffGetArgs) bool { return a.Repo == "" || a.Base != "" && a.Head != "" }

func (p diffGet) Changes(a pageapi.DiffGetArgs) []plugin.Change {
	switch {
	case a.Repo == "":
		changes := p.checkoutChanges(checkoutTarget(a.DiffTarget))
		if key, err := compareKey(compareOf(a)); err == nil {
			changes = append(changes, p.compare.same.held(key))
		}
		return changes
	case a.Base == "" || a.Head == "":
		// The patch is of the base, or the head, that the pull request has now.
		return []plugin.Change{p.pullRequestMoved(pageapi.PullRequestTarget{Repo: a.Repo, Number: a.Number})}
	}
	return nil // the commits it names never change
}

// diffFile is one side of one file of a checkout (git_file.go), or of a pull request at its
// head commit (pr_file.go).
type diffFile struct{ Deps }

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.DiffFile, diffFile{d}) })
}

// Changes: a side of a checkout can be another one whenever the checkout changes. A pull
// request's file is at a commit.
func (p diffFile) Changes(a pageapi.DiffFileArgs) []plugin.Change {
	if a.Repo != "" {
		return nil
	}
	return p.checkoutChanges(checkoutTarget(a.DiffTarget))
}

// Names: a pull request's file is at a commit, which never changes. A side of a checkout can.
func (diffFile) Names(a pageapi.DiffFileArgs) bool { return a.Repo != "" }

func (p diffFile) Normalize(a *pageapi.DiffFileArgs) error {
	checkout, err := target(a.DiffTarget)
	if err != nil {
		return err
	}
	if a.Side == "" {
		return errors.New("expected the side to read")
	}
	if !checkout {
		if a.Side, err = commitSHA(a.Side, "side"); err != nil {
			return err
		}
		if !gh.IsRepoPath(a.Path) {
			return errors.New("expected a repository-relative file path")
		}
		pr := pageapi.PullRequestTarget{Repo: a.Repo, Number: a.Number}
		_ = normalizeTarget(&pr)
		a.Repo, a.Etag = pr.Repo, ""
		return nil
	}
	f, err := p.fileArgs(*a)
	if err != nil {
		return err
	}
	return gitFile(p).Normalize(&f)
}

func (diffFile) fileArgs(a pageapi.DiffFileArgs) (gitFileArgs, error) {
	s, err := side(a.Side, pageapi.DiffWorkingTree)
	if err != nil {
		return gitFileArgs{}, err
	}
	return gitFileArgs{CheckoutTarget: checkoutTarget(a.DiffTarget), Source: *s, Path: a.Path, Etag: a.Etag}, nil
}

func (p diffFile) Read(ctx context.Context, a pageapi.DiffFileArgs) (pageapi.GitFileVersion, error) {
	if a.Repo == "" {
		f, err := p.fileArgs(a)
		if err != nil {
			return pageapi.GitFileVersion{}, err
		}
		return gitFile(p).Read(ctx, f)
	}
	f, err := prFile(p).Read(ctx, prFileArgs{
		prRevision: prRevision{PullRequestTarget: pageapi.PullRequestTarget{Repo: a.Repo, Number: a.Number}, HeadSHA: a.Side}, Path: a.Path,
	})
	if err != nil {
		return pageapi.GitFileVersion{}, err
	}
	// What GitHub sent of it: a file cut there has no size of its own.
	return pageapi.GitFileVersion{Exists: f.Exists, Etag: a.Side, Size: contentsLen(f.FileContents), Binary: f.Binary,
		Truncated: f.Truncated, FileContents: f.FileContents}, nil
}

// contentsLen is how many bytes c holds.
func contentsLen(c pageapi.FileContents) int {
	if c.Text != nil {
		return len(*c.Text)
	}
	return len(c.Contents)
}

// checkoutTarget is the checkout t names.
func checkoutTarget(t pageapi.DiffTarget) pageapi.CheckoutTarget {
	return pageapi.CheckoutTarget{Project: t.Project, Worktree: t.Worktree}
}

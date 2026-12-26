package pageop

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
}

const (
	comparePageFiles = 2000
	// keepComparison is for how long the further pages of a list come from the same one. A
	// page that is slower gets them from a new one, if that is still the same.
	keepComparison  = 30 * time.Second
	keepComparisons = 4
)

// gitCompare lists what differs between two sides of a checkout.
type gitCompare struct {
	Deps
	running flight[compared]
	same    sameCompares

	mu   sync.Mutex
	kept []comparison
}

// comparison is a whole one. Its readers share it and change nothing.
type comparison struct {
	args  string // what was asked for, without after
	id    string // of args and everything in it
	whole pageapi.Differences
}

func (*gitCompare) Normalize(a *compareArgs) error {
	if err := checkTarget(a.CheckoutTarget); err != nil {
		return err
	}
	if err := checkSides(&a.Base, &a.Head); err != nil {
		return err
	}
	if a.Paths != nil && len(a.Paths) == 0 {
		return errors.New("paths is empty: leave it out to compare every file")
	}
	slices.Sort(a.Paths)
	a.Paths = slices.Compact(a.Paths)
	return checkAfter(a.After)
}

// checkSides checks the two sides, and fills in the ones that were left out.
func checkSides(base, head **pageapi.DiffSource) error {
	if *base == nil {
		*base = &pageapi.DiffSource{Kind: pageapi.DiffMergeBase}
	}
	if *head == nil {
		*head = &pageapi.DiffSource{Kind: pageapi.DiffWorkingTree}
	}
	for _, s := range []*pageapi.DiffSource{*base, *head} {
		if _, err := source(*s); err != nil {
			return err
		}
	}
	return nil
}

// source is a side as the project store takes it.
func source(s pageapi.DiffSource) (project.DiffSource, error) {
	if s.Kind != pageapi.DiffRef && s.Ref != "" {
		return project.DiffSource{}, errors.New(`a side has a ref only with the kind "ref"`)
	}
	switch s.Kind {
	case pageapi.DiffWorkingTree:
		return project.DiffSource{Kind: project.SourceWorkingTree}, nil
	case pageapi.DiffIndex:
		return project.DiffSource{Kind: project.SourceStaged}, nil
	case pageapi.DiffEmpty:
		return project.DiffSource{Kind: project.SourceRef, Ref: project.EmptyTree}, nil
	case pageapi.DiffRef:
		if s.Ref == "" {
			return project.DiffSource{}, errors.New(`a side of the kind "ref" needs a ref`)
		}
		return project.DiffSource{Kind: project.SourceRef, Ref: s.Ref}, nil
	}
	return project.DiffSource{Kind: project.SourceMergeBase}, nil
}

func (p *gitCompare) Read(ctx context.Context, a compareArgs) (pageapi.Differences, error) {
	after := a.After
	a.After = ""
	args, err := compareKey(a)
	if err != nil {
		return pageapi.Differences{}, err
	}
	from, id, _ := cutCursor(after)
	if after != "" {
		if c, ok := p.keptOne(id); ok && c.args == args {
			return p.page(c, from)
		}
	}
	if _, err := p.findCheckout(a.CheckoutTarget); err != nil {
		return pageapi.Differences{}, err
	}
	// Not an empty result: that would say whether the private file it names differs.
	check := p.Files.CheckEach()
	for _, path := range a.Paths {
		if err := check(filepath.Join(a.Worktree, path)); err != nil {
			return pageapi.Differences{}, fileError(err)
		}
	}
	const doing = "comparing this checkout"
	// With the revision, so that who asks after a change does not get a comparison that
	// began before it. A change the store has not heard of yet moves the etag of diff.get later.
	rev, err := p.Git.CheckoutRevision(ctx, a.Project, a.Worktree)
	if err != nil {
		return pageapi.Differences{}, compareError(ctx, err, doing)
	}
	// Only a feed's read takes the last comparison. An event on its way can leave the mark as it
	// was for a moment after an edit, and a feed hears of the edit through the status that the
	// event leads to; who reads once, right after a write, would not.
	var raw compared
	ok := false
	if plugin.Followed(ctx) {
		mark, watched := p.Git.TreeMark(a.Project, a.Worktree)
		raw, ok = p.same.get(args, rev, mark, watched)
	}
	if !ok {
		raw, err = p.running.do(ctx, rev+args, func(ctx context.Context) (compared, error) {
			return p.compare(ctx, a, rev)
		})
		if err != nil {
			return pageapi.Differences{}, compareError(ctx, err, doing)
		}
		p.same.put(args, raw)
	}
	c, err := p.whole(a, args, raw.c)
	if err != nil {
		return pageapi.Differences{}, err
	}
	if after != "" && c.id != id {
		return pageapi.Differences{}, pageapi.Errorf(pageapi.Changed, "the comparison has changed since its first page")
	}
	return p.page(c, from)
}

// compare asks the store, at the checkout's revision rev.
func (p *gitCompare) compare(ctx context.Context, a compareArgs, rev string) (compared, error) {
	base, err := source(*a.Base)
	if err != nil {
		return compared{}, err
	}
	head, err := source(*a.Head)
	if err != nil {
		return compared{}, err
	}
	// Before the files are read: a change while they are, the mark has heard of.
	mark, watched := p.Git.TreeMark(a.Project, a.Worktree)
	c, err := p.Git.Compare(ctx, project.CompareRequest{ProjectID: a.Project, Path: a.Worktree, Base: base, Head: head, Paths: a.Paths})
	if err != nil {
		return compared{}, err
	}
	return compared{rev: rev, mark: mark, watched: watched, c: c}, nil
}

// whole is what a page gets of c, which the reader shares with others: the files that pages
// may read, as the policy is now.
func (p *gitCompare) whole(a compareArgs, args string, c project.WorktreeCompare) (comparison, error) {
	c.Files = slices.Clone(c.Files)
	refused := p.leaveOutRefused(a.Worktree, &c)
	baseRef := c.BaseRef
	if c.MergeBase == "" {
		baseRef = ""
	}
	whole := pageapi.Differences{
		Base: resolved(*a.Base, c.Base, baseRef), Head: resolved(*a.Head, c.Head, baseRef),
		Items:        comparedFiles(c.Files),
		Totals:       pageapi.CompareTotals{Files: c.TotalFiles, Added: c.TotalAdded, Deleted: c.TotalDeleted},
		SkippedNames: c.SkippedNames, RefusedFiles: refused, UnmatchedPaths: c.UnmatchedPaths,
	}
	text, err := json.Marshal(whole)
	if err != nil {
		return comparison{}, err
	}
	return comparison{args: args, id: digest(args, string(text)), whole: whole}, nil
}

func comparedFiles(list []project.CompareChange) []pageapi.ComparedFile {
	out := make([]pageapi.ComparedFile, len(list))
	for i, f := range list {
		out[i] = pageapi.ComparedFile{
			Path: f.Path, OldPath: f.OldPath, Status: fileChange(f.Status), Added: f.Added, Deleted: f.Deleted,
			Binary: f.Binary, Submodule: f.Submodule, BaseMode: f.BaseMode, HeadMode: f.HeadMode, BaseEtag: sideRevision(f.BaseRevision), HeadEtag: sideRevision(f.HeadRevision),
		}
	}
	return out
}

// leaveOutRefused takes the files that pages may not read out of c's list and totals, also
// one that was renamed from or to such a path, and returns how many there were.
func (d Deps) leaveOutRefused(worktree string, c *project.WorktreeCompare) int {
	check := d.Files.CheckEach()
	refused := func(path string) bool { return path != "" && check(filepath.Join(worktree, path)) != nil }
	before := len(c.Files)
	c.Files = slices.DeleteFunc(c.Files, func(f project.CompareChange) bool {
		if !refused(f.Path) && !refused(f.OldPath) {
			return false
		}
		c.TotalFiles--
		c.TotalAdded -= f.Added
		c.TotalDeleted -= f.Deleted
		return true
	})
	return before - len(c.Files)
}

// resolved is a side as a page gets it. baseRef is the branch that a merge base is with.
func resolved(asked pageapi.DiffSource, s project.ResolvedSource, baseRef string) pageapi.ResolvedSource {
	out := pageapi.ResolvedSource{Kind: asked.Kind, Ref: asked.Ref}
	if s.SHA != project.EmptyTree { // also the merge base in a repository without a commit
		out.Commit = s.SHA
	}
	if asked.Kind == pageapi.DiffMergeBase {
		out.Ref = baseRef
	}
	return out
}

func fileChange(status string) pageapi.FileChange {
	switch status {
	case "A":
		return pageapi.FileAdded
	case "D":
		return pageapi.FileDeleted
	case "R":
		return pageapi.FileRenamed
	case "C":
		return pageapi.FileCopied
	case "T":
		return pageapi.FileTypeChanged
	case "U":
		return pageapi.FileConflicted
	case "?":
		return pageapi.FileUntracked
	}
	return pageapi.FileModified
}

// sideRevision is a side's revision as a page gets it. A side without the file has one too,
// so that a page can ask for exactly that and hear when the file is there.
func sideRevision(rev string) string {
	if rev == "" {
		return "none"
	}
	return rev
}

// page is the part of c that begins at from. The rest is kept for who asks next.
func (p *gitCompare) page(c comparison, from int) (pageapi.Differences, error) {
	if from > len(c.whole.Items) {
		return pageapi.Differences{}, errCursor
	}
	out := c.whole
	rest := out.Items[from:]
	n, err := pageSize(rest, comparePageFiles)
	if err != nil {
		return pageapi.Differences{}, err
	}
	out.Items = rest[:n:n]
	if out.More = n < len(rest); out.More {
		out.Next = cursor(from+n, c.id)
		p.keep(c)
	}
	return out, nil
}

func (p *gitCompare) keptOne(id string) (comparison, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	i := slices.IndexFunc(p.kept, func(c comparison) bool { return c.id == id })
	if i < 0 {
		return comparison{}, false
	}
	return p.kept[i], true
}

func (p *gitCompare) keep(c comparison) {
	if _, ok := p.keptOne(c.id); ok {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.kept) == keepComparisons {
		p.kept = slices.Delete(p.kept, 0, 1)
	}
	p.kept = append(p.kept, c)
	time.AfterFunc(keepComparison, func() {
		p.mu.Lock()
		defer p.mu.Unlock()
		p.kept = slices.DeleteFunc(p.kept, func(k comparison) bool { return k.id == c.id })
	})
}

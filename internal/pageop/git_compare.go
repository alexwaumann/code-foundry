package pageop

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.GitCompare, &gitCompare{Deps: d}) })
}

const (
	// A page of files ends at either, well under the 2 MiB a page may be given.
	comparePageFiles = 2000
	comparePageBytes = 1 << 20
	// keepComparison is for how long the further pages of a list come from the same one. A
	// page that is slower gets them from a new one, if that is still the same.
	keepComparison  = 30 * time.Second
	keepComparisons = 4
)

// gitCompare lists what differs between two sides of a checkout.
type gitCompare struct {
	Deps
	running flight[comparison]

	mu   sync.Mutex
	kept []comparison
}

// comparison is a whole one. Its readers share it and change nothing.
type comparison struct {
	args  string // what was asked for, without after
	id    string // of args and everything in it
	whole pageapi.GitComparison
}

func (*gitCompare) Normalize(a *pageapi.GitCompareArgs) error {
	if err := checkTarget(a.CheckoutTarget); err != nil {
		return err
	}
	if a.Base == nil {
		a.Base = &pageapi.DiffSource{Kind: pageapi.DiffMergeBase}
	}
	if a.Head == nil {
		a.Head = &pageapi.DiffSource{Kind: pageapi.DiffWorkingTree}
	}
	for _, s := range []*pageapi.DiffSource{a.Base, a.Head} {
		if _, err := source(*s); err != nil {
			return err
		}
	}
	if a.Paths != nil && len(a.Paths) == 0 {
		return errors.New("paths is empty: leave it out to compare every file")
	}
	slices.Sort(a.Paths)
	a.Paths = slices.Compact(a.Paths)
	if a.After != "" {
		if _, _, ok := cutCursor(a.After); !ok {
			return errors.New("after is not the next of an earlier page")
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

func (p *gitCompare) Read(ctx context.Context, a pageapi.GitCompareArgs) (pageapi.GitComparison, error) {
	after := a.After
	a.After = ""
	args, err := json.Marshal(a)
	if err != nil {
		return pageapi.GitComparison{}, err
	}
	from, id, _ := cutCursor(after)
	if after != "" {
		if c, ok := p.keptOne(id); ok && c.args == string(args) {
			return p.page(c, from)
		}
	}
	if err := p.findCheckout(a.CheckoutTarget); err != nil {
		return pageapi.GitComparison{}, err
	}
	const doing = "comparing this checkout"
	// With the revision, so that who asks after a change does not get a comparison that
	// began before it. A change the store has not heard of yet moves git.changes later.
	rev, err := p.Git.CheckoutRevision(ctx, a.ProjectID, a.Worktree)
	if err != nil {
		return pageapi.GitComparison{}, compareError(ctx, err, doing)
	}
	c, err := p.running.do(ctx, rev+string(args), func(ctx context.Context) (comparison, error) { return p.compare(ctx, a, string(args)) })
	if err != nil {
		return pageapi.GitComparison{}, compareError(ctx, err, doing)
	}
	if after != "" && c.id != id {
		return pageapi.GitComparison{}, pageapi.Errorf(pageapi.Changed, "the comparison has changed since its first page")
	}
	return p.page(c, from)
}

func (p *gitCompare) compare(ctx context.Context, a pageapi.GitCompareArgs, args string) (comparison, error) {
	base, err := source(*a.Base)
	if err != nil {
		return comparison{}, err
	}
	head, err := source(*a.Head)
	if err != nil {
		return comparison{}, err
	}
	c, err := p.Git.Compare(ctx, project.CompareRequest{ProjectID: a.ProjectID, Path: a.Worktree, Base: base, Head: head, Paths: a.Paths})
	if err != nil {
		return comparison{}, err
	}
	whole := pageapi.GitComparison{
		Base: resolved(*a.Base, c.Base, c), Head: resolved(*a.Head, c.Head, c),
		Files:        make([]pageapi.ComparedFile, len(c.Files)),
		Totals:       pageapi.CompareTotals{Files: c.TotalFiles, Added: c.TotalAdded, Deleted: c.TotalDeleted},
		SkippedNames: c.SkippedNames, UnmatchedPaths: c.UnmatchedPaths,
	}
	for i, f := range c.Files {
		whole.Files[i] = pageapi.ComparedFile{
			Path: f.Path, OldPath: f.OldPath, Status: fileChange(f.Status), Added: f.Added, Deleted: f.Deleted,
			Binary: f.Binary, Submodule: f.Submodule, BaseRevision: sideRevision(f.BaseRevision), HeadRevision: sideRevision(f.HeadRevision),
		}
	}
	text, err := json.Marshal(whole)
	if err != nil {
		return comparison{}, err
	}
	sum := sha256.New()
	sum.Write([]byte(args))
	sum.Write(text)
	return comparison{args: args, id: hex.EncodeToString(sum.Sum(nil)[:12]), whole: whole}, nil
}

// resolved is a side of c as a page gets it.
func resolved(asked pageapi.DiffSource, s project.ResolvedSource, c project.WorktreeCompare) pageapi.ResolvedSource {
	out := pageapi.ResolvedSource{Kind: asked.Kind, Ref: asked.Ref}
	if s.SHA != project.EmptyTree { // also the merge base in a repository without a commit
		out.Commit = s.SHA
	}
	if asked.Kind == pageapi.DiffMergeBase && c.MergeBase != "" {
		out.Ref = c.BaseRef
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
func (p *gitCompare) page(c comparison, from int) (pageapi.GitComparison, error) {
	if from > len(c.whole.Files) {
		return pageapi.GitComparison{}, pageapi.Errorf(pageapi.Invalid, "after is not the next of an earlier page")
	}
	out := c.whole
	rest := out.Files[from:]
	size, n := 0, 0
	for n < len(rest) && n < comparePageFiles {
		text, err := json.Marshal(rest[n])
		if err != nil {
			return pageapi.GitComparison{}, err
		}
		if size += len(text) + 1; size > comparePageBytes && n > 0 {
			break
		}
		n++
	}
	out.Files = rest[:n:n]
	if n < len(rest) {
		out.Next = cursor(from+n, c.id)
		p.keep(c)
	}
	return out, nil
}

// A cursor is where a page begins, and in which comparison.
func cursor(from int, id string) string { return strconv.Itoa(from) + "." + id }

func cutCursor(s string) (from int, id string, ok bool) {
	at, id, ok := strings.Cut(s, ".")
	from, err := strconv.Atoi(at)
	return from, id, ok && err == nil && from > 0 && id != ""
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

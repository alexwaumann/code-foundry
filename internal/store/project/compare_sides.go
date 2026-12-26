package project

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"
)

// A comparison for a reader that asks for the list and the files apart, as a page does
// (CheckoutReader): every file of the list has a revision of each side, and reading a side
// gives its revision again, so whoever holds both knows when they are not of one comparison.
// The commands, the checks and the caches are CompareWorktree's.

// CheckoutReader reads what differs in a checkout, for who draws it. Every read is of the
// checkout as it is now and writes nothing.
type CheckoutReader interface {
	GitStatusReader
	// CheckoutRevision is another string whenever a comparison in the checkout at path may
	// have another result: a file on disk, the index, HEAD, a branch or tag, the base branch,
	// or a file of git's own that a comparison follows (gitFiles) changed. It runs no git,
	// except the checkout's first status. CheckoutChanged and GitStatusChanged say when to read
	// again: for a file that the last status found unchanged, after the status that its change
	// leads to (TreeMark).
	CheckoutRevision(ctx context.Context, projectID, path string) (string, error)
	// TreeMark is another number after the file watcher told of a change in the files of the
	// checkout at path, or of one it may have missed, a moment after the change. CheckoutRevision
	// may move only after the status that the change leads to, so who keeps an answer by the
	// revision keeps the mark from before its read too, and uses the answer again only while
	// both are the same. ok is false while no watcher covers the checkout: nothing then says
	// that nothing changed. It runs no git.
	TreeMark(projectID, path string) (mark uint64, ok bool)
	// Uncommitted is the files of the checkout at path that its last status found with
	// changes that are not committed, by path, at most DetailFilesMax: truncated says that
	// there are more. They are those that WorktreeDetail marks, without their line counts. It
	// runs no git. Nothing for a checkout without a status: CheckoutRevision reads the first.
	Uncommitted(projectID, path string) (files []FileChange, truncated bool)
	// Compare is CompareWorktree with every file, however many, and with the revisions of
	// their sides. Conflicts come first, then tracked changes, then untracked files, each
	// by path. A source that names no commit is ErrNotFound, and Error is not set.
	Compare(ctx context.Context, req CompareRequest) (WorktreeCompare, error)
	// ReadSource reads one side of one file, with CompareWorktree's refusals.
	ReadSource(ctx context.Context, req SourceFileRequest) (FileVersion, error)
	// Log is CompareCommits in pages, at most CompareCommitsMax commits each. It fails as
	// Compare does.
	Log(ctx context.Context, req LogRequest) (CommitLog, error)
	// Commit is one commit with its message. A sha that names none is ErrNotFound.
	Commit(ctx context.Context, req CompareCommitRequest) (CommitDetail, error)
	// ListRefs is GitReader's.
	ListRefs(ctx context.Context, projectID string) (Refs, error)
	// RefsRevision is another string whenever a ref of the project's repository moved, came
	// or went. It looks at the refs on disk and runs no git, and looks at most once in
	// refsCacheTTL without a sign of a change. So whoever has a list of refs asks it at
	// CheckoutChanged, which comes with every status too, and lists them again only for
	// another answer. "" for a project without git.
	RefsRevision(projectID string) string
	// FollowCheckout keeps the checkout at path as current as one that the app shows, until
	// release. With a great many it is done less often, down to what every checkout gets.
	FollowCheckout(projectID, path string) (release func())
}

var _ CheckoutReader = (*Git)(nil)

// EmptyTree as the ref of a source is no files at all: what a root commit is compared with.
const EmptyTree = emptyTree

// ErrObjectsMissing: a partial clone lacks what the read needs, and a read does not fetch.
var ErrObjectsMissing = errors.New(objectsMissing)

// SourceFileRequest names one file of one source of a worktree.
type SourceFileRequest struct {
	ProjectID string
	Path      string // the worktree
	Source    DiffSource
	File      string // worktree-relative
	// Check, if set, is asked about the open file on disk before anything of it is read. Its
	// error is the read's, except that the path is opened again after fs.ErrNotExist: a
	// file deleted since most often has another in its place.
	Check func(f *os.File) error
}

// unsettled ends the revision of a file on disk that was written while it was looked at. No
// later revision is equal to it, so its reader finds out and reads again.
const unsettled = "~"

// settleTime is how long before a comparison a file may have been written for the comparison
// to have missed it, by the file system's clock.
const settleTime = 20 * time.Millisecond

// Compare implements CheckoutReader.
func (g *Git) Compare(ctx context.Context, req CompareRequest) (WorktreeCompare, error) {
	ctx = guarded(ctx)
	paths, err := comparePaths(req.Paths)
	if err != nil {
		return WorktreeCompare{}, err
	}
	// The time of the files' system, not the store's clock, which a test may hold.
	start := time.Now().Add(-settleTime)
	c, err := g.openCompare(ctx, req.ProjectID, req.Path, req.Base, req.Head, true)
	if err != nil {
		return WorktreeCompare{}, err
	}
	if c.err != "" {
		return WorktreeCompare{}, fmt.Errorf("%w: %s", ErrNotFound, c.err)
	}
	res := WorktreeCompare{Base: c.base, Head: c.head, BaseRef: c.baseRef, MergeBase: c.mergeBase}
	list, err := c.list()
	if err == nil {
		res.fill(list, paths, math.MaxInt)
		err = c.identify(ctx, res.Files, start)
	}
	if isMissingObject(err) {
		return WorktreeCompare{}, ErrObjectsMissing
	}
	if err != nil {
		return WorktreeCompare{}, err
	}
	// In the order of the app's Diff tab (gui/frontend/src/lib/changes.ts): the
	// conflicts, then the others, each by path as fill has them.
	first, rest := make([]CompareChange, 0, len(res.Files)), []CompareChange(nil)
	for _, f := range res.Files {
		if f.Status == "U" {
			first = append(first, f)
		} else {
			rest = append(rest, f)
		}
	}
	res.Files = append(first, rest...)
	return res, nil
}

// ReadSource implements CheckoutReader.
func (g *Git) ReadSource(ctx context.Context, req SourceFileRequest) (FileVersion, error) {
	ctx = guarded(ctx)
	file, err := comparePath(req.File)
	if err != nil {
		return FileVersion{}, err
	}
	c, err := g.openCompare(ctx, req.ProjectID, req.Path, req.Source, req.Source, false)
	if err != nil {
		return FileVersion{}, err
	}
	if c.err != "" {
		return FileVersion{}, fmt.Errorf("%w: %s", ErrNotFound, c.err)
	}
	c.check = req.Check
	v, err := g.readSide(ctx, c, c.base, file)
	if isMissingObject(err) {
		return FileVersion{}, ErrObjectsMissing
	}
	return v, err
}

// identify sets the revisions of both sides of every file, as readSide has them. A file on
// disk is looked at only now, so one that was written after start, while git compared, gets
// a revision that nothing matches: its counts may be of the version before.
func (c *comparison) identify(ctx context.Context, files []CompareChange, start time.Time) error {
	root, err := os.OpenRoot(c.dir)
	if err != nil {
		return fmt.Errorf("project: read %s: %w", c.dir, err)
	}
	defer func() { _ = root.Close() }()
	for _, side := range []struct {
		source, other ResolvedSource
		path          func(CompareChange) string
		oid           func(CompareChange) string
		revision      func(*CompareChange) *string
	}{
		{c.base, c.head, func(f CompareChange) string { return cmp.Or(f.OldPath, f.Path) },
			func(f CompareChange) string { return f.baseOID }, func(f *CompareChange) *string { return &f.BaseRevision }},
		{c.head, c.base, func(f CompareChange) string { return f.Path },
			func(f CompareChange) string { return f.headOID }, func(f *CompareChange) *string { return &f.HeadRevision }},
	} {
		var ask []int
		for i := range files {
			f := files[i]
			to := side.revision(&files[i])
			switch {
			case side.source.SHA == emptyTree:
			case side.source.Kind == SourceWorkingTree && f.Submodule:
				v, err := c.g.readWorkingSide(ctx, c.dir, strings.TrimSuffix(side.path(f), "/"), nil)
				if err != nil {
					return err
				}
				*to = v.Revision
			case side.source.Kind == SourceWorkingTree:
				*to = statRevision(root, side.path(f), start)
			case f.Status == "U", side.source.Kind == SourceStaged && side.other.Kind == SourceWorkingTree && side.oid(f) == "" && !f.untracked:
				// git prints no object of an unmerged path, nor of one that is only
				// intended to be added.
				ask = append(ask, i)
			default:
				*to = side.oid(f)
			}
		}
		if len(ask) == 0 {
			continue
		}
		paths := make([]string, len(ask))
		for n, i := range ask {
			paths[n] = side.path(files[i])
		}
		oids, err := c.objects(side.source, paths)
		if err != nil {
			return err
		}
		for _, i := range ask {
			*side.revision(&files[i]) = oids[side.path(files[i])]
		}
	}
	return nil
}

// objects are the object names of paths in a commit or the index, as readSide picks them.
func (c *comparison) objects(s ResolvedSource, paths []string) (map[string]string, error) {
	out := map[string]string{}
	for batch := range slices.Chunk(paths, hashBatch) {
		args := []string{"--literal-pathspecs", "ls-files", "--stage", "-z", "--"}
		if s.Kind != SourceStaged {
			args = []string{"--literal-pathspecs", "ls-tree", "-z", "--long", "--full-tree", s.SHA, "--"}
		}
		raw, err := c.run(append(args, batch...)...)
		if err != nil {
			return nil, err
		}
		for _, p := range batch {
			if s.Kind == SourceStaged {
				if e, ok := pickStage(raw, p); ok {
					out[p] = e.oid
				}
			} else if e, ok := parseLsTree(raw, p); ok && e.kind != "tree" {
				out[p] = e.oid
			}
		}
	}
	return out, nil
}

// statRevision is the revision readWorktreeFile would give file, without reading it: "" for
// what it has not Present.
func statRevision(root *os.Root, file string, start time.Time) string {
	real, ok, err := followParents(root, file)
	if err != nil || !ok || insideGit(real) {
		return ""
	}
	fi, err := root.Lstat(filepath.FromSlash(real))
	if err != nil || !fi.Mode().IsRegular() && fi.Mode()&os.ModeSymlink == 0 {
		return ""
	}
	rev := diskRevision(fi)
	// Not when it was modified, which a program may set to any time.
	if st, ok := fi.Sys().(*syscall.Stat_t); ok && time.Unix(st.Ctimespec.Unix()).After(start) {
		rev += unsettled
	}
	return rev
}

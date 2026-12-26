package project

import (
	"cmp"
	"context"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// Worktree detail: the files changed on a worktree against its base, computed by git on
// demand. A worktree someone asked about within DetailWatch is recomputed after
// each of its status refreshes (fs events, the backstop poll, Refresh), so the Changes
// list and the file finder stay live; others cost nothing.

// Detail limits.
const (
	// DetailWatch is how long after a WorktreeDetail call (worktree.detail) status refreshes also
	// recompute the detail.
	DetailWatch = 10 * time.Minute
	// DetailFilesMax caps WorktreeDetail.Files.
	DetailFilesMax = 2000
	// untrackedReadMax bounds how much of an untracked file is read to count lines.
	untrackedReadMax = 8 << 20
	// binarySniff is how many leading bytes are checked for NUL (git uses 8000).
	binarySniff = 8000
	// emptyTree is git's well-known empty tree, the base of an unborn branch.
	emptyTree = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
)

// FileChange is one changed path in a worktree.
type FileChange struct {
	Path    string
	OldPath string // renames and copies
	// Status is one git status letter (A M D R C T U), or "?" for untracked. A path
	// changed both on the branch and in the working tree has the working tree's.
	Status string
	// Added and Deleted count lines from the merge base to the working tree; for an
	// untracked file, its lines. Zero when Binary.
	Added, Deleted int
	Binary         bool
	// Uncommitted is set for working tree and index changes.
	Uncommitted bool
}

// WorktreeDetail is a worktree compared with its base.
type WorktreeDetail struct {
	ProjectID string
	Path      string
	// BaseRef is "origin/<default>" (Status.BaseRef) or, without it, the local default
	// branch when the worktree is on another branch. Empty means no base: Files holds
	// only uncommitted changes.
	BaseRef        string
	MergeBase      string
	Head           string
	Files          []FileChange
	FilesTruncated bool
	ComputedAt     time.Time
	Error          string // last computation error; other fields are from the last success
}

// WorktreeDetailUpdated is published (on the project.Event topic) when a recomputed
// detail differs from the previous one.
type WorktreeDetailUpdated struct {
	ProjectID, Path string
	ComputedAt      time.Time
}

func (WorktreeDetailUpdated) isProjectEvent() {}

type wtKey struct{ projectID, path string }

// detailState is the Git store's detail cache. Zero value is ready to use. Each
// worktree's entries in cache and heads are written only by its jobDetail; lines is
// shared with CompareWorktree's untracked counter (each stored lineMemo map is immutable).
type detailState struct {
	mu        sync.Mutex
	requested map[wtKey]time.Time
	cache     map[wtKey]WorktreeDetail
	heads     map[wtKey]*headPart
	lines     map[wtKey]lineMemo
}

// getLineMemo returns the worktree's last immutable untracked line-count memo, if any.
func (g *Git) getLineMemo(k wtKey) lineMemo {
	ds := &g.details
	ds.mu.Lock()
	defer ds.mu.Unlock()
	return ds.lines[k]
}

// setLineMemo stores an immutable untracked line-count memo for a worktree still in the store.
func (g *Git) setLineMemo(k wtKey, lm lineMemo) {
	if lm == nil || g.slot(k.projectID, k.path) == nil {
		return
	}
	ds := &g.details
	ds.mu.Lock()
	ds.initLocked()
	ds.lines[k] = lm
	ds.mu.Unlock()
}

// lineMemo is a worktree's untracked files' line counts by path, kept only for the
// paths its last dirty detail listed as untracked. Immutable once stored.
type lineMemo map[string]lineCount

// lineCount is countRootLines' result for one file as Lstat saw it.
type lineCount struct {
	size   int64
	mtime  time.Time
	lines  int
	binary bool
}

// headKey is what the HEAD-only part of a detail depends on.
type headKey struct {
	head    string // HEAD sha; empty on an unborn branch
	baseRef string // as shown (WorktreeDetail.BaseRef)
	baseSHA string // baseRef resolved
}

// headPart is the part of a detail that is a pure function of its key: the merge
// base and the committed changes (merge-base, diff --name-status <mb> <head>), plus,
// once a clean recompute needed them, the files of a clean worktree (diff --numstat
// <mb> <head>). Immutable once stored.
type headPart struct {
	key       headKey
	mergeBase string
	committed []nameStatus
	// clean is the file list of a clean worktree at key; nil until first needed.
	clean *cleanFiles
}

type cleanFiles struct {
	files     []FileChange
	truncated bool
}

// WorktreeDetail implements GitReader.
func (g *Git) WorktreeDetail(ctx context.Context, projectID, path string) (WorktreeDetail, error) {
	path = filepath.Clean(path)
	if real, err := filepath.EvalSymlinks(path); err == nil {
		path = real
	}
	if _, ok := g.Snapshot().Worktree(projectID, path); !ok {
		return WorktreeDetail{}, errNoWorktree(path, projectID)
	}
	if st := g.project(projectID); st != nil {
		if err := requireGit(st.meta.Load()); err != nil {
			return WorktreeDetail{}, err
		}
	}
	// Asked for its detail, the worktree is on screen: its status, and so the detail, is
	// refreshed if it is older than LookFresh (look.go).
	g.look(jobKey{kind: jobStatus, projectID: projectID, path: path})
	k := wtKey{projectID, path}
	now := g.now()
	ds := &g.details
	ds.mu.Lock()
	ds.initLocked()
	last, watched := ds.requested[k]
	ds.requested[k] = now
	d, cached := ds.cache[k]
	ds.mu.Unlock()
	if cached && watched && now.Sub(last) <= DetailWatch {
		return d, nil // kept fresh by status refreshes
	}
	if !watched || now.Sub(last) > DetailWatch {
		g.nudgeTiers() // the worktree, and so its project, turned live (activity.go)
	}
	if err := g.sched.wait(ctx, jobKey{kind: jobDetail, projectID: projectID, path: path}); err != nil {
		return WorktreeDetail{}, err
	}
	ds.mu.Lock()
	d, cached = ds.cache[k]
	ds.mu.Unlock()
	if !cached {
		return WorktreeDetail{}, errNoWorktree(path, projectID)
	}
	return d, nil
}

// detailWatched reports whether path in projectID has an unexpired WorktreeDetail watch.
func (g *Git) detailWatched(projectID, path string, now time.Time) bool {
	ds := &g.details
	ds.mu.Lock()
	defer ds.mu.Unlock()
	at, ok := ds.requested[wtKey{projectID, path}]
	return ok && now.Sub(at) <= DetailWatch
}

// detailAfterStatus schedules a detail recomputation after a status refresh of a
// worktree someone looked at recently.
func (g *Git) detailAfterStatus(projectID, path string) {
	ds := &g.details
	ds.mu.Lock()
	at, ok := ds.requested[wtKey{projectID, path}]
	if ok && g.now().Sub(at) > DetailWatch {
		delete(ds.requested, wtKey{projectID, path})
		ok = false
	}
	ds.mu.Unlock()
	if ok {
		g.sched.requestHigh(jobKey{kind: jobDetail, projectID: projectID, path: path})
	}
}

// forgetDetails drops what the detail cache holds for worktrees that are gone: paths of
// projectID, or without paths every worktree of projectID (unregistered). It requests
// their detail job, the entries' only writer, which drops them once it finds no slot.
func (g *Git) forgetDetails(projectID string, paths ...string) {
	ds := &g.details
	var keys []jobKey
	ds.mu.Lock()
	held := func(k wtKey) bool {
		_, requested := ds.requested[k]
		_, cached := ds.cache[k]
		return requested || cached
	}
	if len(paths) == 0 {
		for k := range ds.requested {
			if k.projectID == projectID {
				paths = append(paths, k.path)
			}
		}
		for k := range ds.cache {
			if k.projectID == projectID && !slices.Contains(paths, k.path) {
				paths = append(paths, k.path)
			}
		}
	}
	for _, p := range paths {
		if held(wtKey{projectID, p}) {
			keys = append(keys, jobKey{kind: jobDetail, projectID: projectID, path: p})
		}
	}
	ds.mu.Unlock()
	for _, k := range keys {
		g.sched.request(k)
	}
}

// detail is the jobDetail body: the only writer of a worktree's cached detail and
// head part.
func (g *Git) detail(ctx context.Context, projectID, path string) {
	k := wtKey{projectID, path}
	ds := &g.details
	st, slot := g.project(projectID), g.slot(projectID, path)
	if st == nil || slot == nil {
		ds.mu.Lock()
		delete(ds.cache, k)
		delete(ds.heads, k)
		delete(ds.lines, k)
		delete(ds.requested, k)
		ds.mu.Unlock()
		return
	}
	wt := *slot.cur.Load()
	var entries []statusEntry
	if e := slot.entries.Load(); e != nil {
		entries = *e
	}
	d := WorktreeDetail{ProjectID: projectID, Path: path, Head: wt.Head}
	var baseSHA string
	d.BaseRef, baseSHA = g.detailBase(ctx, st, wt)
	// The status job that triggered this ran just before, so a clean status is current.
	clean := !wt.Status.Dirty && wt.Status.Error == "" && !wt.Status.RefreshedAt.IsZero()
	ds.mu.Lock()
	hp, lm := ds.heads[k], ds.lines[k]
	ds.mu.Unlock()
	hp, runs, err := g.fillDetail(ctx, &d, baseSHA, clean, entries, hp)
	if ctx.Err() != nil {
		return
	}
	var reads int
	if err == nil {
		lm, reads = countUntracked(d.Path, d.Files, lm)
	}
	g.log.Debug("worktree detail", "project", projectID, "path", path, "head", shortSHA(d.Head),
		"base", d.BaseRef, "clean", clean, "git_runs", runs, "untracked_reads", reads, "err", err)
	ds.mu.Lock()
	ds.initLocked()
	prev, had := ds.cache[k]
	if err != nil {
		d = prev
		d.ProjectID, d.Path, d.Error = projectID, path, err.Error()
	} else {
		ds.heads[k], ds.lines[k] = hp, lm
	}
	d.ComputedAt = g.now()
	ds.cache[k] = d
	ds.mu.Unlock()
	if had && sameDetail(prev, d) {
		return
	}
	g.commit(func(*Snapshot) []Event {
		return []Event{WorktreeDetailUpdated{ProjectID: projectID, Path: path, ComputedAt: d.ComputedAt}}
	})
}

// initLocked allocates the maps; ds.mu must be held.
func (ds *detailState) initLocked() {
	if ds.cache == nil {
		ds.requested, ds.cache, ds.heads = map[wtKey]time.Time{}, map[wtKey]WorktreeDetail{}, map[wtKey]*headPart{}
		ds.lines = map[wtKey]lineMemo{}
	}
}

// detailBase picks the ref to compare against, and its sha: origin/<default> when the
// project has it (as resolved by jobBase, the same sha status compared with), else the
// local default branch if the worktree is on another branch. An unborn HEAD has no base.
func (g *Git) detailBase(ctx context.Context, st *projectState, wt Worktree) (ref, sha string) {
	if wt.Head == "" {
		return "", ""
	}
	if b := st.base.Load(); b != nil && b.sha != "" {
		return b.ref, b.sha
	}
	def := st.meta.Load().DefaultBranch
	if def == "" || wt.Branch == def {
		return "", ""
	}
	out, err := g.runner.Run(ctx, wt.Path, "rev-parse", "--verify", "--quiet", "refs/heads/"+def+"^{commit}")
	if err != nil {
		return "", ""
	}
	return def, string(trimNL(out))
}

// gitDiff builds `git diff` arguments that stay machine-readable regardless of user
// config (external diff drivers, color).
func gitDiff(extra ...string) []string {
	args := []string{"diff", "--no-ext-diff", "--no-color", "-M", "-z"}
	return append(args, extra...)
}

// fillDetail fills d's merge base and files, and returns the head part it used
// (hp when its key still matches, else a fresh one) and how many git commands ran.
// d.BaseRef and d.Head are set; baseSHA is d.BaseRef resolved.
//
// Every command names commits by sha, never HEAD or the base ref, so the head part is
// exactly a function of its key even if a ref moves while this runs (the status job
// that sees the move schedules another detail).
//
// entries is the worktree's changed paths as its last status saw them
// (wtSlot.entries). A dirty worktree's uncommitted letters and untracked files come
// from them (uncommittedFiles), so the only working-tree command is the numstat from
// the merge base, for the counts. Untracked files' counts are filled in afterwards
// (countUntracked).
//
// A clean worktree (per status) skips even that: counts come from a tree-to-tree diff,
// which is itself cached in the head part. A clean worktree whose key did not change
// therefore runs no git at all.
func (g *Git) fillDetail(ctx context.Context, d *WorktreeDetail, baseSHA string, clean bool, entries []statusEntry, hp *headPart) (*headPart, int, error) {
	dir := d.Path
	runs := 0
	run := func(args ...string) ([]byte, error) {
		runs++
		return g.runner.Run(ctx, dir, args...)
	}
	if d.Head == "" {
		d.BaseRef, baseSHA = "", ""
	}
	key := headKey{head: d.Head, baseRef: d.BaseRef, baseSHA: baseSHA}
	if hp == nil || hp.key != key {
		var err error
		if hp, err = computeHeadPart(key, run); err != nil {
			return nil, runs, err
		}
	}
	d.MergeBase = hp.mergeBase

	if clean && d.Head != "" {
		if hp.clean == nil {
			c := &cleanFiles{}
			if hp.mergeBase != "" { // without a base there is nothing to compare
				out, err := run(gitDiff("--numstat", hp.mergeBase, d.Head)...)
				if err != nil {
					return nil, runs, err
				}
				c.files, c.truncated = mergeFiles(hp.committed, nil, parseNumstatZ(out), nil)
			}
			next := *hp
			next.clean = c
			hp = &next
		}
		d.Files, d.FilesTruncated = hp.clean.files, hp.clean.truncated
		return hp, runs, nil
	}

	from := cmp.Or(hp.mergeBase, d.Head, emptyTree)
	out, err := run(gitDiff("--numstat", from)...) // merge base to working tree
	if err != nil {
		return nil, runs, err
	}
	uncommitted, untracked := uncommittedFiles(entries)
	d.Files, d.FilesTruncated = mergeFiles(hp.committed, uncommitted, parseNumstatZ(out), untracked)
	return hp, runs, nil
}

// uncommittedFiles derives from status entries what `git diff --name-status -M HEAD`
// and `git ls-files --others --exclude-standard` used to report: one letter per path
// comparing HEAD with the working tree (headToWorktree), U for a conflicted path, and
// the untracked paths.
func uncommittedFiles(entries []statusEntry) (changes []nameStatus, untracked []string) {
	for _, e := range entries {
		switch {
		case e.Untracked:
			untracked = append(untracked, e.Path)
		case e.Unmerged:
			changes = append(changes, nameStatus{status: "U", path: e.Path})
		default:
			if ns, ok := headToWorktree(e); ok {
				changes = append(changes, ns)
			}
		}
	}
	return changes, untracked
}

// headToWorktree maps a tracked entry's XY (HEAD → index, index → working tree) to
// one letter for HEAD → working tree, in this order:
//
//   - AD, CD: added (or copied) in the index, then deleted from the working tree. The
//     path is in neither HEAD nor the working tree, so nothing changed (the diff
//     against HEAD does not list it either).
//   - RD: renamed in the index, then the new path deleted. The old path is gone: D at
//     the old path.
//   - A on either side: A (Y is A for an intent-to-add path, `git add -N`).
//   - D on either side: D.
//   - R or C in the index: that letter, with the source path (RM, CM, RT included).
//   - T on either side: T.
//   - anything else (M., .M, MM): M.
func headToWorktree(e statusEntry) (nameStatus, bool) {
	x, y := e.X, e.Y
	switch {
	case y == 'D' && (x == 'A' || x == 'C'):
		return nameStatus{}, false
	case y == 'D' && x == 'R':
		return nameStatus{status: "D", path: e.OrigPath}, true
	case x == 'A' || y == 'A':
		return nameStatus{status: "A", path: e.Path}, true
	case x == 'D' || y == 'D':
		return nameStatus{status: "D", path: e.Path}, true
	case x == 'R' || x == 'C':
		return nameStatus{status: string(x), path: e.Path, oldPath: e.OrigPath}, true
	case x == 'T' || y == 'T':
		return nameStatus{status: "T", path: e.Path}, true
	default:
		return nameStatus{status: "M", path: e.Path}, true
	}
}

// countUntracked fills in the line counts of d's untracked files (status "?"), reusing
// prev's count for a file whose size and modification time have not changed. It
// returns the memo for the next run, holding only the files listed now, and how many
// files it read. It writes only "?" rows, so a clean worktree's cached (shared) file
// list, which has none, is never touched. It reads nothing outside dir and never through
// a link (countRootLines), as CompareWorktree counts.
func countUntracked(dir string, files []FileChange, prev lineMemo) (lineMemo, int) {
	var next lineMemo
	reads := 0
	var root *os.Root
	defer func() {
		if root != nil {
			_ = root.Close()
		}
	}()
	for i := range files {
		f := &files[i]
		if f.Status != "?" {
			continue
		}
		if root == nil {
			var err error
			if root, err = os.OpenRoot(dir); err != nil {
				return nil, reads
			}
		}
		fi, err := root.Lstat(f.Path)
		if err != nil {
			continue // gone since status ran: no count, nothing to remember
		}
		c, ok := prev[f.Path]
		if !ok || c.size != fi.Size() || !c.mtime.Equal(fi.ModTime()) {
			c = lineCount{size: fi.Size(), mtime: fi.ModTime()}
			c.lines, c.binary, _ = countRootLines(root, f.Path, untrackedReadMax)
			reads++
		}
		f.Added, f.Binary = c.lines, c.binary
		if next == nil {
			next = lineMemo{}
		}
		next[f.Path] = c
	}
	return next, reads
}

// computeHeadPart runs the HEAD-only commands for key: merge-base and the committed
// name-status. No base (or no merge base) leaves them empty.
func computeHeadPart(key headKey, run func(...string) ([]byte, error)) (*headPart, error) {
	hp := &headPart{key: key}
	if key.baseSHA == "" {
		return hp, nil
	}
	var err error
	if hp.mergeBase, err = runMergeBase(key, run); err != nil {
		return nil, err
	}
	if hp.mergeBase == "" {
		// No merge base: compare only uncommitted changes, like having no base. It is
		// git's answer (exit 1), so it is cached; any other failure is an error and is
		// not.
		return hp, nil
	}
	out, err := run(gitDiff("--name-status", hp.mergeBase, key.head)...)
	if err != nil {
		return nil, err
	}
	hp.committed = parseNameStatusZ(out)
	return hp, nil
}

// mergeFiles combines branch and working tree changes into one sorted, capped list.
// A path in both keeps the working tree's letter. An untracked path that is also a
// change (`git rm --cached` leaves D in the index and the file on disk) keeps the
// change. A name that is not UTF-8 is left out, as CompareWorktree's fill does: one would
// fail the whole response.
func mergeFiles(committed, uncommitted []nameStatus, counts map[string]numstat, untracked []string) ([]FileChange, bool) {
	byPath := map[string]*FileChange{}
	put := func(ns nameStatus, unc bool) {
		f := byPath[ns.path]
		if f == nil {
			f = &FileChange{Path: ns.path}
			byPath[ns.path] = f
		}
		f.Status, f.Uncommitted = ns.status, unc
		if ns.oldPath != "" || !unc {
			f.OldPath = ns.oldPath
		}
	}
	for _, ns := range committed {
		put(ns, false)
	}
	for _, ns := range uncommitted {
		put(ns, true)
	}
	for _, ns := range uncommitted {
		foldRename(byPath, ns)
	}
	for _, p := range untracked {
		if _, ok := byPath[p]; !ok {
			byPath[p] = &FileChange{Path: p, Status: "?", Uncommitted: true}
		}
	}
	out := make([]FileChange, 0, len(byPath))
	for _, f := range byPath {
		if !utf8.ValidString(f.Path) || !utf8.ValidString(f.OldPath) {
			continue
		}
		if c, ok := counts[f.Path]; ok {
			f.Added, f.Deleted, f.Binary = c.added, c.deleted, c.binary
		}
		out = append(out, *f)
	}
	slices.SortFunc(out, func(a, b FileChange) int { return cmp.Compare(a.Path, b.Path) })
	if len(out) > DetailFilesMax {
		return out[:DetailFilesMax], true
	}
	return out, false
}

// foldRename merges an uncommitted rename (ns) with the branch's committed entry for
// its old path, so a file the branch changed and the working tree then renamed is one
// entry, not two. The committed entry is dropped only when nothing uncommitted is at
// the old path (a file re-created there keeps its own entry), and the new path takes
// over what the branch did to it: added on the branch stays A under the new name;
// renamed on the branch keeps the branch's source, or is M when the working tree
// renamed it back. A copy (C) keeps its source, so it is left alone.
func foldRename(byPath map[string]*FileChange, ns nameStatus) {
	if ns.status != "R" || ns.oldPath == "" {
		return
	}
	prev, f := byPath[ns.oldPath], byPath[ns.path]
	if prev == nil || prev.Uncommitted || f == nil {
		return
	}
	delete(byPath, ns.oldPath)
	switch {
	case prev.Status == "A":
		f.Status, f.OldPath = "A", ""
	case prev.OldPath == ns.path:
		f.Status, f.OldPath = "M", ""
	case prev.OldPath != "":
		f.OldPath = prev.OldPath
	}
}

func sameDetail(a, b WorktreeDetail) bool {
	return a.BaseRef == b.BaseRef && a.MergeBase == b.MergeBase && a.Head == b.Head && a.Error == b.Error &&
		a.FilesTruncated == b.FilesTruncated && slices.Equal(a.Files, b.Files)
}

// ---- parsers ---------------------------------------------------------------------

type nameStatus struct {
	status, path, oldPath string
}

// splitZ splits NUL-terminated output, dropping the empty tail.
func splitZ(out []byte) []string {
	parts := strings.Split(string(out), "\x00")
	if n := len(parts); n > 0 && parts[n-1] == "" {
		parts = parts[:n-1]
	}
	return parts
}

// parseNameStatusZ parses `git diff --name-status -z`: "<status>\0<path>\0", with
// renames and copies as "R<score>\0<old>\0<new>\0".
func parseNameStatusZ(out []byte) []nameStatus {
	toks := splitZ(out)
	var res []nameStatus
	for i := 0; i < len(toks); i++ {
		st := toks[i]
		if st == "" {
			continue
		}
		letter := st[:1]
		if (letter == "R" || letter == "C") && i+2 < len(toks) {
			res = append(res, nameStatus{status: letter, oldPath: toks[i+1], path: toks[i+2]})
			i += 2
			continue
		}
		if i+1 < len(toks) {
			res = append(res, nameStatus{status: letter, path: toks[i+1]})
			i++
		}
	}
	return res
}

type numstat struct {
	added, deleted int
	binary         bool
}

// parseNumstatZ parses `git diff --numstat -z`: "<added>\t<deleted>\t<path>\0", with
// renames as "<added>\t<deleted>\t\0<old>\0<new>\0" and binary files as "-\t-\t".
// Keys are the new paths.
func parseNumstatZ(out []byte) map[string]numstat {
	toks := splitZ(out)
	res := map[string]numstat{}
	for i := 0; i < len(toks); i++ {
		fields := strings.SplitN(toks[i], "\t", 3)
		if len(fields) != 3 {
			continue
		}
		var n numstat
		if fields[0] == "-" && fields[1] == "-" {
			n.binary = true
		} else {
			n.added, _ = strconv.Atoi(fields[0])
			n.deleted, _ = strconv.Atoi(fields[1])
		}
		path := fields[2]
		if path == "" && i+2 < len(toks) { // rename: old, new follow
			path = toks[i+2]
			i += 2
		}
		res[path] = n
	}
	return res
}

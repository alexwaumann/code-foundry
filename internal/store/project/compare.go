package project

import (
	"bytes"
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"unicode"
	"unicode/utf8"
)

// Comparing any two sources of a checkout (docs/notes/diff-viewer-1.md):
// CompareWorktree lists what differs and counts it, CompareFile reads one file's two
// sides when someone looks at it, so a large comparison never reads every file.
//
// Refs and paths come from callers, the model among them, so this is a boundary. A ref
// is checked (checkRef) and resolved to a sha behind --end-of-options, and only the sha
// reaches any later command. Paths never reach `git diff`: the whole diff is listed and
// matched here (which also keeps a rename whole when one of its paths is asked for).
// A read names its path behind `--literal-pathspecs … --`, or opens it under an os.Root,
// and .git is refused both as a caller writes it and where its links lead.
//
// Every command runs under guarded: what a checkout's config can still start is in
// docs/notes/diff-viewer-1.md.

const (
	// CompareFilesMax caps WorktreeCompare.Files; the totals still count every file.
	CompareFilesMax = 10_000
	// comparePathsMax caps CompareRequest.Paths.
	comparePathsMax = 1000
	// comparePathMax is the longest path taken, in bytes (macOS's PATH_MAX).
	comparePathMax = 1024
	// refMax is the longest ref taken, in bytes.
	refMax = 256
	// untrackedCountMax bounds what one comparison reads to count untracked files' lines.
	// Files past it are listed with no counts.
	untrackedCountMax = 64 << 20
	// hashBatch is how many paths one `git hash-object` names: 256 of comparePathMax stays
	// well under a command line's limit.
	hashBatch = 256
	// submoduleMode is a gitlink's mode, in `git diff --raw` and `git ls-files -s`.
	submoduleMode = "160000"
	// noMode is the mode `git diff --raw` prints for a side without the file.
	noMode = "000000"
	// objectsMissing is the answer for a partial clone without an object it needs: guarded
	// fetches nothing.
	objectsMissing = "this comparison needs objects that are not on this machine: this is a partial clone, and a comparison does not fetch"
)

// DiffSourceKind is what a comparison's side is.
type DiffSourceKind int

const (
	// SourceMergeBase is the merge base GetWorktreeDetail uses: HEAD without a base or
	// without one in common, the empty tree on an unborn branch.
	SourceMergeBase DiffSourceKind = iota
	// SourceWorkingTree is the files on disk, untracked ones included.
	SourceWorkingTree
	// SourceStaged is the index.
	SourceStaged
	// SourceRef is the commit DiffSource.Ref names.
	SourceRef
)

// DiffSource is one side of a comparison.
type DiffSource struct {
	Kind DiffSourceKind
	// Ref is set with SourceRef, and only then (checkRef).
	Ref string
}

// ResolvedSource is a DiffSource as a comparison resolved it.
type ResolvedSource struct {
	Kind DiffSourceKind
	// Label is what to call it: the base ref, "HEAD", the ref as given, "Working tree",
	// "Staged".
	Label string
	// SHA is the commit or tree; empty for SourceWorkingTree and SourceStaged.
	SHA string
}

// CompareRequest names two sources of a worktree.
type CompareRequest struct {
	ProjectID string
	Path      string // the worktree
	Base      DiffSource
	Head      DiffSource
	// Paths limits the list to these worktree-relative files and directories.
	Paths []string
}

// CompareFileRequest names one file of a comparison.
type CompareFileRequest struct {
	ProjectID string
	Path      string // the worktree
	Base      DiffSource
	Head      DiffSource
	// File is the worktree-relative path on the head side; OldPath, on the base side (a
	// rename's source), defaults to File.
	File, OldPath string
}

// CompareChange is one file of a comparison, base to head.
type CompareChange struct {
	// Path is as git names it: an embedded repository (Submodule, not yet added) ends in /.
	Path    string
	OldPath string // renames and copies
	// Status is a git letter (A M D R C T), U for an unmerged path, ? for an untracked
	// file (D with the working tree as base).
	Status         string
	Added, Deleted int
	Binary         bool
	Submodule      bool
	// BaseMode and HeadMode are git's modes of a file whose mode differs ("100644" and
	// "100755", a file that became executable), "" for one that has the same on both sides or
	// is on one alone.
	BaseMode, HeadMode string
	// BaseRevision and HeadRevision are the sides' FileVersion.Revision, "" for a side
	// without the file. Only CheckoutReader.Compare sets them.
	BaseRevision, HeadRevision string
	// unread is the stored oid of a row git listed without reading the file: only its
	// stat changed, perhaps nothing else. dropUnchanged settles it.
	unread string
	// untracked: from ls-files --others, whatever its Status says (D with the working tree
	// as base). It is the first to go past the cap.
	untracked bool
	// baseOID and headOID are the sides' object names as git printed them, "" for a side
	// that has none: the file is not there, or it is the one on disk.
	baseOID, headOID string
}

// WorktreeCompare is what differs between two sources.
type WorktreeCompare struct {
	Files     []CompareChange // sorted by path, at most CompareFilesMax
	Truncated bool
	// TotalFiles, TotalAdded and TotalDeleted count every file, listed or not.
	TotalFiles, TotalAdded, TotalDeleted int
	// SkippedNames counts the files left out of all of the above: a name that is not UTF-8,
	// possible in a tree, cannot travel in a response.
	SkippedNames int
	// UnmatchedPaths are the CompareRequest.Paths nothing in the comparison matches. Files
	// cannot say: it is cut at CompareFilesMax, and leaves out what SkippedNames counts.
	UnmatchedPaths []string
	Base, Head     ResolvedSource
	// BaseRef and MergeBase are as in WorktreeDetail.
	BaseRef, MergeBase string
	// Error says why a source could not be resolved; the list is then empty.
	Error string
}

// CompareSides is both sides of one file of a comparison.
type CompareSides struct {
	Old, New FileVersion
	Status   string // see diffStatus
	Error    string // as WorktreeCompare.Error
}

// checkRef refuses what cannot be a single revision: an option, a range, a path in a
// tree (HEAD:file, :/text), or anything no ref may hold. What is left goes to rev-parse
// and is only ever a question about this repository.
func checkRef(ref string) error {
	refuse := func(why string) error {
		return fmt.Errorf("%w: ref %q %s", ErrInvalidArgument, ref, why)
	}
	switch {
	case ref == "":
		return fmt.Errorf("%w: a ref source needs a ref", ErrInvalidArgument)
	case len(ref) > refMax:
		return fmt.Errorf("%w: ref is %d bytes, at most %d", ErrInvalidArgument, len(ref), refMax)
	case strings.HasPrefix(ref, "-"):
		return refuse("cannot start with -")
	case strings.HasPrefix(ref, "^"): // an exclusion: rev-parse echoes it, ^ and all
		return refuse("cannot start with ^")
	case strings.Contains(ref, ".."):
		return refuse("cannot be a range")
	case strings.ContainsAny(ref, ":?*[\\"):
		return refuse(`cannot hold any of : ? * [ \`)
	case strings.IndexFunc(ref, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) >= 0:
		return refuse("cannot hold whitespace or control characters")
	}
	return nil
}

// Check is nil for a side that CompareWorktree may take. Whether its ref names anything only
// git can tell.
func (s DiffSource) Check() error { return checkSource(s) }

func checkSource(s DiffSource) error {
	if s.Kind == SourceRef {
		return checkRef(s.Ref)
	}
	if s.Ref != "" {
		return fmt.Errorf("%w: ref %q given for a source that is not a ref", ErrInvalidArgument, s.Ref)
	}
	return nil
}

// insideGit reports whether a slash-separated path is .git or below one, in any case as
// APFS has it.
func insideGit(p string) bool {
	for part := range strings.SplitSeq(p, "/") {
		if strings.EqualFold(part, ".git") {
			return true
		}
	}
	return false
}

// comparePath validates a worktree-relative path as worktreeRelative does and refuses
// .git: the repository's own files are never a side. That is the path as written;
// readWorktreeFile refuses one that gets there through a link.
func comparePath(p string) (string, error) {
	if len(p) > comparePathMax {
		return "", fmt.Errorf("%w: path is %d bytes, at most %d", ErrInvalidArgument, len(p), comparePathMax)
	}
	if strings.IndexByte(p, 0) >= 0 {
		return "", fmt.Errorf("%w: file %q holds a NUL", ErrInvalidArgument, p)
	}
	c, err := worktreeRelative(p)
	if err != nil {
		return "", err
	}
	if insideGit(c) {
		return "", fmt.Errorf("%w: file %q is inside .git", ErrInvalidArgument, p)
	}
	return c, nil
}

// ComparedPath is a file of a comparison as CompareWorktree lists it, from what a caller names:
// cleaned, and refused where a read of the file would be. A repository inside the checkout that is
// not added ends in / in the list.
func ComparedPath(p string) (string, error) {
	c, err := comparePath(p)
	if err == nil && strings.HasSuffix(p, "/") {
		c += "/"
	}
	return c, err
}

// comparison is two sources resolved in one worktree.
type comparison struct {
	g          *Git
	projectID  string
	repoDir    string
	commonDir  string
	gitDir     string
	slot       *wtSlot
	dir        string
	run        func(args ...string) ([]byte, error)
	base, head ResolvedSource
	baseRef    string
	mergeBase  string
	headSHA    string               // HEAD now; empty on an unborn branch
	err        string               // a source that names nothing; see WorktreeCompare.Error
	check      func(*os.File) error // SourceFileRequest.Check
}

func refUsesHead(s DiffSource) bool {
	if s.Kind != SourceRef {
		return false
	}
	r := s.Ref
	if idx := strings.IndexAny(r, "~^@{"); idx >= 0 {
		r = r[:idx]
	}
	return r == "HEAD" || r == "@"
}

// openCompare checks both sources and resolves them in the worktree. When needBase is
// false, currentBase (HEAD + merge-base) is skipped because neither side uses it.
func (g *Git) openCompare(ctx context.Context, projectID, path string, base, head DiffSource, needBase bool) (*comparison, error) {
	if err := checkSource(base); err != nil {
		return nil, err
	}
	if err := checkSource(head); err != nil {
		return nil, err
	}
	st, slot, dir, err := g.gitWorktree(projectID, path)
	if err != nil {
		return nil, err
	}
	m := st.meta.Load()
	repoDir, commonDir := m.Path, m.commonDir()
	g.mu.RLock()
	gitDir := slot.gitDir
	g.mu.RUnlock()
	run := func(args ...string) ([]byte, error) { return g.runner.Run(ctx, dir, args...) }

	dependsOnBase := needBase || base.Kind == SourceMergeBase || head.Kind == SourceMergeBase
	dependsOnHead := dependsOnBase || refUsesHead(base) || refUsesHead(head)
	var (
		wtHead    string
		hasWTHead bool
		projBase  projectBase
	)
	if dependsOnHead {
		wtHead, hasWTHead = readHeadFast(gitDir, commonDir)
	}
	if dependsOnBase {
		if pb := st.base.Load(); pb != nil {
			projBase = *pb
		}
	}

	openKey := openCompareKey{projectID: projectID, dir: dir, base: base, head: head, needBase: needBase}
	if g.compareCache != nil {
		if e, ok := g.compareCache.open.get(openKey); ok {
			valid := g.now().Sub(e.cachedAt) <= openCompareTTL &&
				(!dependsOnBase || e.projBase == projBase) &&
				(!dependsOnHead || (e.hasWTHead && hasWTHead && e.wtHead == wtHead)) &&
				stampsMatch(e.stamps)
			if valid {
				return &comparison{
					g: g, projectID: projectID, repoDir: repoDir, commonDir: commonDir,
					gitDir: gitDir, slot: slot, dir: dir, run: run,
					base: e.base, head: e.head, baseRef: e.baseRef,
					mergeBase: e.mergeBase, headSHA: e.headSHA,
				}, nil
			}
		}
	}

	var b currentBase
	if dependsOnBase {
		if b, err = g.currentBase(ctx, st, slot, projectID, dir, gitDir, commonDir, run); err != nil {
			return nil, err
		}
	}
	c := &comparison{
		g: g, projectID: projectID, repoDir: repoDir, commonDir: commonDir,
		gitDir: gitDir, slot: slot, dir: dir, run: run,
		baseRef: b.baseRef, mergeBase: b.mergeBase, headSHA: b.head,
	}
	// Both, even when the first names nothing: a caller shows each side's label either way.
	var headWhy string
	if c.base, c.err, err = c.resolve(base, b); err != nil {
		return nil, err
	}
	if c.head, headWhy, err = c.resolve(head, b); err != nil {
		return nil, err
	}
	c.err = cmp.Or(c.err, headWhy)

	if c.err == "" && g.compareCache != nil && (!dependsOnHead || hasWTHead) {
		baseStamps, okB := refStampsFor(base, gitDir, commonDir)
		headStamps, okH := refStampsFor(head, gitDir, commonDir)
		okLocalBase := true
		var localBaseStamps []pathStamp
		if dependsOnBase && projBase.sha == "" && c.baseRef != "" {
			localBaseStamps, okLocalBase = refStampsFor(DiffSource{Kind: SourceRef, Ref: c.baseRef}, gitDir, commonDir)
		}
		if okB && okH && okLocalBase {
			stamps := append(baseStamps, headStamps...)
			stamps = append(stamps, localBaseStamps...)
			g.compareCache.open.put(openKey, openCompareEntry{
				base: c.base, head: c.head, baseRef: c.baseRef,
				mergeBase: c.mergeBase, headSHA: c.headSHA,
				wtHead: wtHead, hasWTHead: hasWTHead, projBase: projBase,
				stamps: stamps, cachedAt: g.now(),
			}, 0)
		}
	}
	return c, nil
}

// resolve turns a source into a sha. A ref that names no commit is not an error: it was
// fine when the tab opened, and has since been deleted; why says so.
func (c *comparison) resolve(s DiffSource, b currentBase) (_ ResolvedSource, why string, _ error) {
	r := ResolvedSource{Kind: s.Kind}
	switch s.Kind {
	case SourceWorkingTree:
		r.Label = "Working tree"
	case SourceStaged:
		r.Label = "Staged"
	case SourceRef:
		r.Label = s.Ref
		if s.Ref == emptyTree { // what a root commit is compared against, and no commit
			r.SHA, r.Label = emptyTree, "Empty tree"
			return r, "", nil
		}
		if isSHA(s.Ref) && c.g != nil && c.g.compareCache != nil {
			if _, ok := c.g.compareCache.verified.get(commitBodyKey{projectID: c.projectID, sha: s.Ref}); ok {
				r.SHA = s.Ref
				return r, "", nil
			}
		}
		// The sha, not the ref, is what every later command gets.
		out, err := c.run("rev-parse", "--verify", "--quiet", "--end-of-options", s.Ref+"^{commit}")
		switch {
		case noSuchCommit(err):
			return r, fmt.Sprintf("%s does not name a commit in this checkout", s.Ref), nil
		case err != nil:
			return r, "", err
		}
		// A bare sha or nothing: what comes back goes on every later command line.
		if r.SHA = string(trimNL(out)); !isSHA(r.SHA) {
			r.SHA = ""
			return r, fmt.Sprintf("%s does not name a commit in this checkout", s.Ref), nil
		}
		if c.g != nil && c.g.compareCache != nil {
			c.g.compareCache.verified.put(commitBodyKey{projectID: c.projectID, sha: r.SHA}, struct{}{}, 0)
		}
	default:
		r.Label = "HEAD"
		if b.mergeBase != "" {
			r.Label = b.baseRef
		}
		r.SHA = cmp.Or(b.mergeBase, b.head, emptyTree)
	}
	return r, "", nil
}

// isSHA reports whether s is a full object name, SHA-1 or SHA-256.
func isSHA(s string) bool {
	if len(s) != 40 && len(s) != 64 {
		return false
	}
	return strings.IndexFunc(s, func(r rune) bool { return !('0' <= r && r <= '9' || 'a' <= r && r <= 'f') }) < 0
}

// noSuchCommit reports `rev-parse --verify --quiet` answering that nothing is there: exit
// 1, or 128 and silence for a reflog entry past the end (HEAD@{99}). A repository that
// cannot be read is 128 too, and says why.
func noSuchCommit(err error) bool {
	var ge *GitError
	return errors.As(err, &ge) && (ge.ExitCode == 1 || ge.ExitCode == 128 && strings.TrimSpace(ge.Stderr) == "")
}

// isMissingObject reports git stopping at an object a partial clone does not have.
// `ls-tree --long` does not stop; parseLsTree has that case.
func isMissingObject(err error) bool {
	var ge *GitError
	if !errors.As(err, &ge) {
		return false
	}
	msg := strings.TrimSpace(ge.Stderr)
	return strings.HasSuffix(msg, ": bad file") || slices.ContainsFunc(missingObjectMessages, func(m string) bool {
		return strings.Contains(msg, m)
	})
}

// missingObjectMessages are what git says at a blob ("from promisor remote", "could not
// get object info") or a tree a partial clone lacks: --filter=tree:0 fails `git diff` with
// the middle two and ls-tree with "not a tree object", --filter=tree:1 fails ls-tree with
// the last.
var missingObjectMessages = []string{
	"from promisor remote", "could not get object info",
	"bad tree object", "unable to read tree", "not a tree object", "error: Could not read ",
}

// compareArgs is the `git diff` between two sources, whichever way round. Git has no
// form with the working tree or index as the old side, so those are reversed (-R).
func compareArgs(base, head ResolvedSource) []string {
	args := []string{"--raw", "--numstat", "--no-abbrev", "--no-textconv", "--ignore-submodules=none", "--submodule=short"}
	switch {
	case base.SHA != "" && head.SHA != "":
		args = append(args, base.SHA, head.SHA)
	case base.SHA != "" && head.Kind == SourceWorkingTree:
		args = append(args, base.SHA)
	case base.SHA != "":
		args = append(args, "--cached", base.SHA)
	case head.SHA != "" && base.Kind == SourceWorkingTree:
		args = append(args, "-R", head.SHA)
	case head.SHA != "":
		args = append(args, "-R", "--cached", head.SHA)
	case base.Kind == SourceWorkingTree: // to the index
		args = append(args, "-R")
	}
	return gitDiff(append(args, "--")...)
}

// sameSource: the two sides are one thing, so nothing differs.
func sameSource(a, b ResolvedSource) bool { return a.Kind == b.Kind && a.SHA == b.SHA }

// parseCompareZ parses `git diff --raw --numstat -z`: raw records
// (":<mode> <mode> <oid> <oid> <status>\0<path>\0", renames and copies with "<old>\0<new>\0"),
// then numstat records (parseNumstatZ's). During a merge the index-side diffs list an
// unmerged path twice: U, then M. It stays U, with the counts that are not zero.
//
// Guarded, a file whose stat changed is listed though its bytes did not (statOnlyOID). Text
// like that has no counts, and is left out here. Binary reads "-" either way, so it stays,
// with unread set, for dropUnchanged.
func parseCompareZ(out []byte) []CompareChange {
	toks := splitZ(out)
	byPath := map[string]*CompareChange{}
	var order []*CompareChange
	for i := 0; i < len(toks); {
		t := toks[i]
		if strings.HasPrefix(t, ":") {
			f := strings.Fields(t)
			if len(f) != 5 || f[4] == "" || i+1 >= len(toks) {
				i++
				continue
			}
			c := CompareChange{Status: f[4][:1], Path: toks[i+1], Submodule: f[0] == ":"+submoduleMode || f[1] == submoduleMode, unread: statOnlyOID(f), baseOID: rawOID(f[2]), headOID: rawOID(f[3])}
			if from, to := strings.TrimPrefix(f[0], ":"), f[1]; from != to && from != noMode && to != noMode {
				c.BaseMode, c.HeadMode = from, to
			}
			i += 2
			if (c.Status == "R" || c.Status == "C") && i < len(toks) {
				c.OldPath, c.Path = c.Path, toks[i]
				i++
			}
			if prev := byPath[c.Path]; prev != nil {
				prev.Submodule = prev.Submodule || c.Submodule
				continue
			}
			byPath[c.Path] = &c
			order = append(order, &c)
			continue
		}
		i++
		fields := strings.SplitN(t, "\t", 3)
		if len(fields) != 3 {
			continue
		}
		path := fields[2]
		if path == "" { // rename: old, new follow
			if i+1 >= len(toks) {
				break
			}
			path = toks[i+1]
			i += 2
		}
		c := byPath[path]
		if c == nil {
			continue
		}
		if fields[0] == "-" && fields[1] == "-" {
			c.Binary = true
			continue
		}
		added, _ := strconv.Atoi(fields[0])
		deleted, _ := strconv.Atoi(fields[1])
		c.Added, c.Deleted = max(c.Added, added), max(c.Deleted, deleted)
	}
	res := make([]CompareChange, 0, len(order))
	for _, c := range order {
		if c.unread == "" || c.Binary || c.Added > 0 || c.Deleted > 0 {
			if !c.Binary {
				c.unread = ""
			}
			res = append(res, *c)
		}
	}
	return res
}

// statOnlyOID is the stored oid of a raw record's fields when git did not read the file:
// M, the same mode on both sides, and zeros for the side on disk. That is every edited file
// too; only the file's bytes tell them apart. Anything else is "".
func statOnlyOID(raw []string) string {
	mode, a, b := raw[1], raw[2], raw[3]
	if raw[4] != "M" || raw[0] != ":"+mode || mode == submoduleMode {
		return ""
	}
	switch {
	case strings.Trim(a, "0") == "":
		return b
	case strings.Trim(b, "0") == "":
		return a
	}
	return ""
}

// rawOID is an object name of a raw record, "" for the zeros of a side without one.
func rawOID(oid string) string {
	if strings.Trim(oid, "0") == "" {
		return ""
	}
	return oid
}

// parseUnmergedZ parses `git ls-files --unmerged -z` ("<mode> <oid> <stage>\t<path>\0",
// up to three per path) into its paths.
func parseUnmergedZ(out []byte) []string {
	var paths []string
	for _, rec := range splitZ(out) {
		// A path's stages are adjacent: the index is sorted by path, then stage.
		if _, p, ok := strings.Cut(rec, "\t"); ok && (len(paths) == 0 || paths[len(paths)-1] != p) {
			paths = append(paths, p)
		}
	}
	return paths
}

// statusCurrentForIndex reports whether the worktree's last `git status` is fresh enough
// to trust its Conflicted count: RefreshedAt set, no error, HEAD matches, and .git/index
// has not changed since right before that status ran.
func (c *comparison) statusCurrentForIndex() (Worktree, *statusDiskStamp, bool) {
	if c.slot == nil || c.gitDir == "" {
		return Worktree{}, nil, false
	}
	wt := *c.slot.cur.Load()
	stamp := c.slot.statusStamp.Load()
	if wt.Status.RefreshedAt.IsZero() || wt.Status.Error != "" || stamp == nil || wt.Head != c.headSHA {
		return Worktree{}, nil, false
	}
	if !stamp.index.exists || statStamp(filepath.Join(c.gitDir, "index")) != stamp.index {
		return Worktree{}, nil, false
	}
	return wt, stamp, true
}

func (c *comparison) canSkipUnmerged() bool {
	wt, _, ok := c.statusCurrentForIndex()
	return ok && wt.Status.Conflicted == 0
}

// changes lists what differs between the two sources, unsorted and unfiltered.
func (c *comparison) changes() ([]CompareChange, error) {
	if sameSource(c.base, c.head) {
		return nil, nil
	}
	out, err := c.run(compareArgs(c.base, c.head)...)
	if err != nil {
		return nil, err
	}
	list := c.dropUnchanged(parseCompareZ(out))
	touchesIndex := c.base.SHA == "" || c.head.SHA == "" // the working tree reads through it too
	if touchesIndex && !c.canSkipUnmerged() {
		if out, err = c.run("ls-files", "--unmerged", "-z"); err != nil {
			return nil, err
		}
		list = markUnmerged(list, parseUnmergedZ(out))
	}
	if c.base.Kind != SourceWorkingTree && c.head.Kind != SourceWorkingTree {
		return list, nil
	}
	if out, err = c.run("ls-files", "--others", "--exclude-standard", "-z"); err != nil {
		return nil, err
	}
	var prevMemo lineMemo
	if c.g != nil && c.projectID != "" {
		prevMemo = c.g.getLineMemo(wtKey{c.projectID, c.dir})
	}
	list, nextMemo := addUntracked(c.dir, list, splitZ(out), c.base.Kind == SourceWorkingTree, prevMemo)
	if nextMemo != nil && c.g != nil && c.projectID != "" {
		c.g.setLineMemo(wtKey{c.projectID, c.dir}, nextMemo)
	}
	return list, nil
}

// dropUnchanged leaves out the binary rows whose file hashes to what is stored. `git diff`
// drops these itself only with diff.autoRefreshIndex on, and then writes the index (see
// guarded). Nothing is hashed unless such a row is there, and a row hashing fails on stays:
// it is a file that moved in the meantime, and the next read settles it.
func (c *comparison) dropUnchanged(list []CompareChange) []CompareChange {
	var paths, oids []string
	for _, f := range list {
		if f.unread != "" {
			paths, oids = append(paths, f.Path), append(oids, f.unread)
		}
	}
	same := map[string]bool{}
	for start := 0; start < len(paths); start += hashBatch {
		end := min(start+hashBatch, len(paths))
		out, err := c.run(append([]string{"hash-object", "--"}, paths[start:end]...)...)
		if err != nil {
			continue
		}
		for i, oid := range strings.Fields(string(out)) {
			if start+i < end && oid == oids[start+i] {
				same[paths[start+i]] = true
			}
		}
	}
	return slices.DeleteFunc(list, func(f CompareChange) bool { return same[f.Path] })
}

// markUnmerged makes each path U, adding one the diff left out: `git diff <commit>` lists
// an unmerged path as M, or not at all when the working tree matches the commit.
func markUnmerged(list []CompareChange, unmerged []string) []CompareChange {
	for _, p := range unmerged {
		if i := slices.IndexFunc(list, func(c CompareChange) bool { return c.Path == p }); i >= 0 {
			list[i].Status = "U"
			continue
		}
		list = append(list, CompareChange{Path: p, Status: "U"})
	}
	return list
}

// addUntracked adds the untracked files, counting their lines up to untrackedCountMax in
// all: added on the head side, deleted with the working tree as base (reversed). One the
// diff already lists (`git rm --cached` leaves D and the file on disk) is on both sides.
// An embedded repository comes as "dir/" and stays so, as the detail lists it: a row with
// nothing to count. Reuses prev's lineMemo for unchanged regular files and returns a
// fresh immutable lineMemo for the untracked files counted.
func addUntracked(dir string, list []CompareChange, untracked []string, reversed bool, prev lineMemo) ([]CompareChange, lineMemo) {
	if len(untracked) == 0 {
		return list, nil
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return list, nil
	}
	defer func() { _ = root.Close() }()
	listed := make(map[string]int, len(list))
	for i, c := range list {
		listed[c.Path] = i
	}
	var next lineMemo
	budget := int64(untrackedCountMax)
	for _, p := range untracked {
		if i, ok := listed[strings.TrimSuffix(p, "/")]; ok {
			list[i].Status, list[i].Added, list[i].Deleted = "M", 0, 0
			continue
		}
		c := CompareChange{Path: p, Status: "?", Submodule: strings.HasSuffix(p, "/"), untracked: true}
		if !c.Submodule && budget > 0 {
			if fi, lerr := root.Lstat(p); lerr == nil {
				if fi.Mode()&fs.ModeSymlink != 0 {
					c.Added = 1
				} else if lc, ok := prev[p]; ok && lc.size == fi.Size() && lc.mtime.Equal(fi.ModTime()) {
					c.Added, c.Binary = lc.lines, lc.binary
					if next == nil {
						next = lineMemo{}
					}
					next[p] = lc
				} else {
					lines, binary, read := countRootLines(root, p, budget)
					budget -= read
					c.Added, c.Binary = lines, binary
					// Only memoize counts that were not truncated by the aggregate budget.
					if budget > 0 || read < untrackedReadMax {
						if next == nil {
							next = lineMemo{}
						}
						next[p] = lineCount{size: fi.Size(), mtime: fi.ModTime(), lines: lines, binary: binary}
					}
				}
			}
		}
		if reversed {
			c.Status, c.Added, c.Deleted = "D", 0, c.Added
		}
		list = append(list, c)
	}
	return list, next
}

// countRootLines counts an untracked file's lines (countReader), reading at most limit
// bytes and never through a link: a symlink is the one line git would store.
func countRootLines(root *os.Root, file string, limit int64) (lines int, binary bool, read int64) {
	if limit <= 0 {
		return 0, false, 0
	}
	fi, err := root.Lstat(file)
	if err != nil {
		return 0, false, 0
	}
	if fi.Mode()&fs.ModeSymlink != 0 {
		return 1, false, 0
	}
	f, err := openRegular(root, file)
	if err != nil || f == nil {
		return 0, false, 0
	}
	defer func() { _ = f.Close() }()
	lines, binary, read = countReader(f, min(limit, untrackedReadMax))
	return lines, binary, read
}

// openRegular opens a regular file under root. Nothing else opens: not a link swapped in
// since the caller looked, not a FIFO, which would otherwise block for good. Nil and no
// error when something else is there.
func openRegular(root *os.Root, file string) (*os.File, error) {
	f, err := root.OpenFile(file, os.O_RDONLY|syscall.O_NONBLOCK|syscall.O_NOFOLLOW, 0)
	if err != nil {
		if errors.Is(err, fs.ErrPermission) {
			return nil, err
		}
		return nil, nil
	}
	fi, err := f.Stat()
	if err != nil || !fi.Mode().IsRegular() {
		_ = f.Close()
		return nil, err
	}
	return f, nil
}

// matchesPath reports whether file is path, or below it.
func matchesPath(file, path string) bool {
	return path == "." || file == path || strings.HasPrefix(file, path+"/")
}

// CompareWorktree implements GitReader.
func (g *Git) CompareWorktree(ctx context.Context, req CompareRequest) (WorktreeCompare, error) {
	ctx = guarded(ctx)
	paths, err := comparePaths(req.Paths)
	if err != nil {
		return WorktreeCompare{}, err
	}
	c, err := g.openCompare(ctx, req.ProjectID, req.Path, req.Base, req.Head, true)
	if err != nil {
		return WorktreeCompare{}, err
	}
	res := WorktreeCompare{Base: c.base, Head: c.head, BaseRef: c.baseRef, MergeBase: c.mergeBase, Error: c.err}
	if c.err != "" {
		return res, nil
	}
	list, err := c.list()
	if isMissingObject(err) {
		res.Error = objectsMissing
		return res, nil
	}
	if err != nil {
		return WorktreeCompare{}, err
	}
	res.fill(list, paths, CompareFilesMax)
	return res, nil
}

// list is changes, from the cache when both sides are commits: nothing between two of those
// ever differs again. The caller may change what it gets.
func (c *comparison) list() ([]CompareChange, error) {
	if c.base.SHA == "" || c.head.SHA == "" || c.g.compareCache == nil {
		return c.changes()
	}
	key := compareWorktreeKey{projectID: c.projectID, baseSHA: c.base.SHA, headSHA: c.head.SHA}
	if cached, ok := c.g.compareCache.worktree.get(key); ok {
		return slices.Clone(cached), nil
	}
	list, err := c.changes()
	if err != nil {
		return nil, err
	}
	stored := slices.Clone(list)
	c.g.compareCache.worktree.put(key, stored, compareChangesWeight(stored))
	return list, nil
}

// comparePaths are the paths a comparison is limited to, checked and cleaned.
func comparePaths(list []string) ([]string, error) {
	if len(list) > comparePathsMax {
		return nil, fmt.Errorf("%w: %d paths, at most %d", ErrInvalidArgument, len(list), comparePathsMax)
	}
	paths := make([]string, len(list))
	for i, p := range list {
		c, err := comparePath(p)
		if err != nil {
			return nil, err
		}
		paths[i] = c
	}
	return paths, nil
}

// fill keeps what paths ask for (all of it without any), sorted, totals every file and
// lists at most limit, cutting untracked files first (capRank). A rename stays when either of its paths is asked for, and a path that
// matches nothing is noted first, while the whole list is here. A name that is not UTF-8 is
// counted apart (SkippedNames): one would fail the whole response.
func (w *WorktreeCompare) fill(list []CompareChange, paths []string, limit int) {
	if len(paths) > 0 {
		matched := make(map[string]bool, len(paths))
		list = slices.DeleteFunc(list, func(f CompareChange) bool {
			keep := false
			for _, p := range paths {
				if matchesPath(f.Path, p) || (f.OldPath != "" && matchesPath(f.OldPath, p)) {
					matched[p], keep = true, true
				}
			}
			return !keep
		})
		for _, p := range paths {
			if !matched[p] {
				w.UnmatchedPaths = append(w.UnmatchedPaths, p)
			}
		}
	}
	list = slices.DeleteFunc(list, func(f CompareChange) bool {
		skip := !utf8.ValidString(f.Path) || !utf8.ValidString(f.OldPath)
		if skip {
			w.SkippedNames++
		}
		return skip
	})
	w.TotalFiles = len(list)
	for _, f := range list {
		w.TotalAdded += f.Added
		w.TotalDeleted += f.Deleted
	}
	if len(list) > limit {
		// What goes past the cap is what matters least: untracked bulk (a node_modules not yet
		// ignored) before a tracked change, and a conflict never before either.
		slices.SortFunc(list, func(a, b CompareChange) int {
			return cmp.Or(cmp.Compare(capRank(a), capRank(b)), cmp.Compare(a.Path, b.Path))
		})
		list, w.Truncated = list[:limit], true
	}
	slices.SortFunc(list, func(a, b CompareChange) int { return cmp.Compare(a.Path, b.Path) })
	w.Files = list
}

// capRank orders a list for the cap: conflicts, then tracked changes, then untracked files.
func capRank(f CompareChange) int {
	switch {
	case f.Status == "U":
		return 0
	case f.untracked:
		return 2
	}
	return 1
}

// CompareFile implements GitReader.
func (g *Git) CompareFile(ctx context.Context, req CompareFileRequest) (CompareSides, error) {
	ctx = guarded(ctx)
	file, err := comparePath(req.File)
	if err != nil {
		return CompareSides{}, err
	}
	oldPath := file
	if req.OldPath != "" {
		if oldPath, err = comparePath(req.OldPath); err != nil {
			return CompareSides{}, err
		}
	}
	// Fast path: two full commit/tree SHAs already in the immutable CompareFile LRU cache.
	if g.compareCache != nil && req.Base.Kind == SourceRef && req.Head.Kind == SourceRef &&
		(isSHA(req.Base.Ref) || req.Base.Ref == emptyTree) && (isSHA(req.Head.Ref) || req.Head.Ref == emptyTree) {
		if err := checkSource(req.Base); err != nil {
			return CompareSides{}, err
		}
		if err := checkSource(req.Head); err != nil {
			return CompareSides{}, err
		}
		if _, _, _, err := g.gitWorktree(req.ProjectID, req.Path); err != nil {
			return CompareSides{}, err
		}
		key := compareFileKey{projectID: req.ProjectID, baseSHA: req.Base.Ref, headSHA: req.Head.Ref, oldPath: oldPath, file: file}
		if cached, ok := g.compareCache.files.get(key); ok {
			return cloneCompareSides(cached), nil
		}
	}
	needBase := req.Base.Kind == SourceMergeBase || req.Head.Kind == SourceMergeBase
	c, err := g.openCompare(ctx, req.ProjectID, req.Path, req.Base, req.Head, needBase)
	if err != nil {
		return CompareSides{}, err
	}
	if c.err != "" {
		return CompareSides{Error: c.err}, nil
	}
	immutable := c.base.SHA != "" && c.head.SHA != ""
	var cacheKey compareFileKey
	if immutable && g.compareCache != nil {
		cacheKey = compareFileKey{projectID: req.ProjectID, baseSHA: c.base.SHA, headSHA: c.head.SHA, oldPath: oldPath, file: file}
		if cached, ok := g.compareCache.files.get(cacheKey); ok {
			return cloneCompareSides(cached), nil
		}
	}
	var res CompareSides
	if sameSource(c.base, c.head) && oldPath == file {
		res.Old, err = g.readSide(ctx, c, c.base, oldPath)
		if err == nil {
			res.New = res.Old
			res.New.Contents = bytes.Clone(res.Old.Contents)
		}
	} else {
		var (
			oldSide, newSide FileVersion
			oldErr, newErr   error
			wg               sync.WaitGroup
		)
		wg.Add(1)
		go func() {
			defer wg.Done()
			oldSide, oldErr = g.readSide(ctx, c, c.base, oldPath)
		}()
		newSide, newErr = g.readSide(ctx, c, c.head, file)
		wg.Wait()
		res.Old, res.New = oldSide, newSide
		err = cmp.Or(oldErr, newErr)
	}
	if isMissingObject(err) {
		return CompareSides{Error: objectsMissing}, nil
	}
	if err != nil {
		return CompareSides{}, err
	}
	res.Status = diffStatus(res.Old, res.New, oldPath != file)
	// Skip caching when a non-emptyTree commit side came back absent: in a partial clone
	// with promisor config inherited from an included/global file, cat-file reports a missing
	// object identically to an absent path, so we never pin a missing side in the LRU.
	bothPresent := (res.Old.Present || c.base.SHA == emptyTree) && (res.New.Present || c.head.SHA == emptyTree)
	if immutable && bothPresent && g.compareCache != nil {
		stored := cloneCompareSides(res)
		g.compareCache.files.put(cacheKey, stored, compareSidesWeight(stored))
	}
	return res, nil
}

func (g *Git) readSide(ctx context.Context, c *comparison, s ResolvedSource, file string) (FileVersion, error) {
	switch s.Kind {
	case SourceWorkingTree:
		return g.readWorkingSide(ctx, c.dir, file, c.check)
	case SourceStaged:
		e, ok, err := g.indexEntry(ctx, c.dir, file)
		if err != nil || !ok {
			return FileVersion{}, err
		}
		if e.mode == submoduleMode {
			return submoduleVersion(e.oid), nil
		}
		if g.catFiles != nil {
			repoDir := cmp.Or(c.repoDir, c.dir)
			v, fallback, err := g.catFiles.readBlobByOID(ctx, repoDir, c.commonDir, e.oid)
			if err != nil {
				return FileVersion{}, err
			}
			if !fallback {
				return v, nil
			}
		}
		out, err := g.runner.Run(ctx, c.dir, "cat-file", "-s", e.oid)
		if err != nil {
			return FileVersion{}, err
		}
		size, err := strconv.ParseInt(string(trimNL(out)), 10, 64)
		if err != nil {
			return FileVersion{}, fmt.Errorf("project: size of %s: %w", e.oid, err)
		}
		return g.readObject(ctx, c.dir, e.oid, size)
	}
	return g.readRevSideIn(ctx, cmp.Or(c.repoDir, c.dir), c.commonDir, c.dir, s.SHA, file)
}

// readRevSideIn reads file at rev: via the pooled `git cat-file --batch-command` workers
// when using ExecRunner, falling back to `ls-tree` + `cat-file blob` for custom test
// runners or partial clones with missing promisor objects.
func (g *Git) readRevSideIn(ctx context.Context, repoDir, commonDir, dir, rev, file string) (FileVersion, error) {
	if rev == emptyTree || file == "." {
		return FileVersion{}, nil
	}
	if g.catFiles != nil {
		v, fallback, err := g.catFiles.readRevSide(ctx, repoDir, commonDir, rev, file)
		if err != nil {
			return FileVersion{}, err
		}
		if !fallback {
			return v, nil
		}
	}
	out, err := g.runner.Run(ctx, dir, "--literal-pathspecs", "ls-tree", "-z", "--long", "--full-tree", rev, "--", file)
	if err != nil {
		return FileVersion{}, err
	}
	if e, ok := parseLsTree(out, file); ok {
		switch e.kind {
		case "blob":
			return g.readObject(ctx, dir, e.oid, e.size)
		case "commit":
			return submoduleVersion(e.oid), nil
		}
	}
	return FileVersion{}, nil
}

// readWorkingSide is readWorktreeFile, with a directory that is a repository, a submodule
// in the index or one embedded and not yet added, as the commit it has checked out: with
// git's "-dirty" for a submodule with changes of its own, the only difference a dirty
// submodule may have.
func (g *Git) readWorkingSide(ctx context.Context, dir, file string, check func(*os.File) error) (FileVersion, error) {
	v, err := readWorktreeFile(dir, file, check)
	for try := 1; check != nil && try < 5 && errors.Is(err, fs.ErrNotExist); try++ {
		v, err = readWorktreeFile(dir, file, check)
	}
	if err != nil || v.Present {
		return v, err
	}
	e, tracked, err := g.indexEntry(ctx, dir, file)
	if err != nil || tracked && e.mode != submoduleMode {
		return FileVersion{}, err
	}
	if !hasGitDir(dir, file) {
		if tracked { // not initialized: git counts it as unchanged
			return submoduleVersion(e.oid), nil
		}
		return FileVersion{}, nil
	}
	head := cmp.Or(e.oid, "(no commits)")
	if out, err := g.runner.Run(ctx, dir+"/"+file, "rev-parse", "--verify", "--quiet", "HEAD^{commit}"); err == nil {
		head = string(trimNL(out))
	}
	if !tracked {
		return submoduleVersion(head), nil
	}
	out, err := g.runner.Run(ctx, dir, "--literal-pathspecs", "diff", "--no-ext-diff", "--no-color", "--no-textconv", "--ignore-submodules=none", "--submodule=short", "--", file)
	if err != nil {
		return FileVersion{}, err
	}
	if bytes.Contains(out, []byte("-dirty\n")) {
		head += "-dirty"
	}
	return submoduleVersion(head), nil
}

// hasGitDir reports whether file under dir is a real directory holding .git. Without one
// git would walk up and answer for the worktree around it.
func hasGitDir(dir, file string) bool {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return false
	}
	defer func() { _ = root.Close() }()
	fi, err := root.Lstat(file)
	if err != nil || !fi.IsDir() {
		return false
	}
	_, err = root.Lstat(file + "/.git")
	return err == nil
}

// submoduleVersion is a submodule as `git diff` shows one.
func submoduleVersion(oid string) FileVersion {
	text := "Subproject commit " + oid + "\n"
	return FileVersion{Present: true, Submodule: true, Contents: []byte(text), Size: int64(len(text)), Revision: oid}
}

type indexRecord struct{ mode, oid string }

// indexEntry finds file in the index. An unmerged path has up to three stages: ours (2)
// is what the checkout had, then theirs (3), then the ancestor (1).
func (g *Git) indexEntry(ctx context.Context, dir, file string) (indexRecord, bool, error) {
	out, err := g.runner.Run(ctx, dir, "--literal-pathspecs", "ls-files", "--stage", "-z", "--", file)
	if err != nil {
		return indexRecord{}, false, err
	}
	e, ok := pickStage(out, file)
	return e, ok, nil
}

// pickStage finds file's entry in `git ls-files --stage -z`, by indexEntry's order.
func pickStage(out []byte, file string) (indexRecord, bool) {
	stages := map[string]indexRecord{}
	for _, rec := range splitZ(out) {
		meta, path, ok := strings.Cut(rec, "\t")
		f := strings.Fields(meta)
		if ok && path == file && len(f) == 3 {
			stages[f[2]] = indexRecord{mode: f[0], oid: f[1]}
		}
	}
	for _, stage := range []string{"0", "2", "3", "1"} {
		if e, ok := stages[stage]; ok {
			return e, true
		}
	}
	return indexRecord{}, false
}

// countReader counts r's newlines (plus a final unterminated line), reading at most limit
// bytes. A NUL in the first binarySniff bytes means binary.
func countReader(r io.Reader, limit int64) (lines int, binary bool, read int64) {
	buf := make([]byte, 64<<10)
	last := byte('\n')
	for read < limit {
		n, err := r.Read(buf[:min(int64(len(buf)), limit-read)])
		if n > 0 {
			chunk := buf[:n]
			if read < binarySniff && bytes.IndexByte(chunk[:min(int64(n), binarySniff-read)], 0) >= 0 {
				return 0, true, read + int64(n)
			}
			lines += bytes.Count(chunk, []byte{'\n'})
			last = chunk[n-1]
			read += int64(n)
		}
		if err != nil {
			break
		}
	}
	if read > 0 && last != '\n' {
		lines++
	}
	return lines, false, read
}

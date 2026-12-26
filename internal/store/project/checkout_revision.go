package project

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"hash"
	"io/fs"
	"iter"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// When a comparison in a checkout may have another result, for a reader that draws one
// (CheckoutReader). The counts of GitStatus cannot say: a second hunk staged in a file that
// has staged changes, or another edit of a modified one, leaves them all as they were.
//
// It costs no git process. What differs in a checkout is in the output of its last `git
// status`, which the store runs anyway and which has the object names of HEAD and the index;
// the edits on disk are in the stat of the files it names. The rest are the refs.

// CheckoutChanged is published on its own bus topic when CheckoutRevision may have another
// answer for a checkout, or with no Path for all of the project's: after each read of the
// checkout's status, and when a ref or the base branch moved. Most often the answer is the
// same. It carries no state. GitStatusChanged tells of a checkout that came or went.
type CheckoutChanged struct{ ProjectID, Path string }

// statusSeen is one output of `git status`.
type statusSeen struct {
	sum     [sha256.Size]byte
	entries []statusEntry
}

// diskRevision is a string that is another one after every change of the file fi is about:
// its size, when it was modified to the nanosecond, and its inode, as an editor may save by
// renaming a new file over the old one.
func diskRevision(fi fs.FileInfo) string {
	var inode uint64
	if st, ok := fi.Sys().(*syscall.Stat_t); ok {
		inode = st.Ino
	}
	return strconv.FormatInt(fi.Size(), 36) + "." + strconv.FormatInt(fi.ModTime().UnixNano(), 36) + "." + strconv.FormatUint(inode, 36)
}

// CheckoutRevision implements CheckoutReader.
func (g *Git) CheckoutRevision(ctx context.Context, projectID, path string) (string, error) {
	st, slot, dir, err := g.gitWorktree(projectID, path)
	if err != nil {
		return "", err
	}
	seen := slot.seen.Load()
	if seen == nil { // not read since the start
		if err := g.sched.wait(ctx, jobKey{kind: jobStatus, projectID: projectID, path: dir}); err != nil {
			return "", err
		}
		if seen = slot.seen.Load(); seen == nil {
			return "", fmt.Errorf("%w: cannot read the checkout's status", ErrStatusUnread)
		}
	}
	m := st.meta.Load()
	h := sha256.New()
	h.Write(seen.sum[:])
	// Not here, and rare: a file that git's configuration includes or names elsewhere
	// (gitFiles), and a commit inside a submodule that the status found unchanged. Either shows
	// at the checkout's next change.
	for _, e := range seen.entries {
		stampEntry(h, filepath.Join(dir, filepath.FromSlash(e.Path)))
	}
	g.mu.RLock()
	gitDir := slot.gitDir
	g.mu.RUnlock()
	for _, p := range g.gitFiles(m.commonDir(), gitDir) {
		fmt.Fprintf(h, "%v\x00", statStamp(p))
	}
	h.Write(g.refsSum(projectID, m.commonDir()))
	var base projectBase
	if b := st.base.Load(); b != nil {
		base = *b
	}
	fmt.Fprintf(h, "\x00%s\x00%s\x00%s", base.ref, base.sha, m.DefaultBranch)
	return hex.EncodeToString(h.Sum(nil)[:16]), nil
}

// gitFiles are the files besides the checkout's own whose lines a comparison follows, where git
// looks for them unless its configuration names others: the configuration (renames, the
// attributes file, the ignored files), the patterns of the files it ignores, and the
// attributes (binary files, line endings). Of the repository at commonDir, the checkout's
// gitDir ("" for the main one), and the user's. A file that one of them includes, or names
// instead of these, is not among them, nor is the configuration that git was built with
// somewhere else than /etc.
func (g *Git) gitFiles(commonDir, gitDir string) []string {
	files := []string{
		filepath.Join(commonDir, "config"), filepath.Join(commonDir, "config.worktree"),
		filepath.Join(commonDir, "info", "exclude"), filepath.Join(commonDir, "info", "attributes"),
	}
	if gitDir != "" && gitDir != commonDir {
		files = append(files, filepath.Join(gitDir, "config.worktree"))
	}
	g.userFilesOnce.Do(func() { g.userFiles = userGitFiles(g.directMeta.lookupEnv) })
	return append(files, g.userFiles...)
}

// userGitFiles are the user's and the system's files of gitFiles, as the environment that git
// runs in places them.
func userGitFiles(env func(string) (string, bool)) []string {
	var files []string
	home, _ := env("HOME")
	xdg, _ := env("XDG_CONFIG_HOME")
	if xdg == "" && home != "" {
		xdg = filepath.Join(home, ".config")
	}
	if global, set := env("GIT_CONFIG_GLOBAL"); set {
		files = append(files, global)
	} else {
		if xdg != "" {
			files = append(files, filepath.Join(xdg, "git", "config"))
		}
		if home != "" {
			files = append(files, filepath.Join(home, ".gitconfig"))
		}
	}
	if xdg != "" {
		files = append(files, filepath.Join(xdg, "git", "ignore"), filepath.Join(xdg, "git", "attributes"))
	}
	if no, _ := env("GIT_CONFIG_NOSYSTEM"); !isGitTruthy(no) {
		if system, set := env("GIT_CONFIG_SYSTEM"); set {
			files = append(files, system)
		} else {
			files = append(files, "/etc/gitconfig", "/etc/gitattributes")
		}
	}
	return slices.DeleteFunc(files, func(p string) bool { return p == "" })
}

// ErrStatusUnread: a checkout whose status could not be read yet.
var ErrStatusUnread = errors.New("no status")

// stampEntry adds what is on disk at a path git status named. A directory is a submodule or
// a repository that is not added, whose commit is what a comparison shows of it.
func stampEntry(h hash.Hash, path string) {
	fi, err := os.Lstat(path)
	switch {
	case err != nil:
		_, _ = h.Write([]byte("-\x00"))
	case fi.IsDir():
		stampHead(h, embeddedGitDir(path))
	default:
		_, _ = h.Write([]byte(diskRevision(fi) + "\x00"))
	}
}

// embeddedGitDir is the git directory of the repository at dir, "" when there is none.
func embeddedGitDir(dir string) string {
	dot := filepath.Join(dir, ".git")
	fi, err := os.Lstat(dot)
	if err != nil {
		return ""
	}
	if fi.IsDir() {
		return dot
	}
	if !fi.Mode().IsRegular() {
		return ""
	}
	b, err := os.ReadFile(dot)
	target, ok := strings.CutPrefix(strings.TrimSpace(string(b)), "gitdir: ")
	if err != nil || !ok {
		return ""
	}
	if !filepath.IsAbs(target) {
		target = filepath.Join(dir, target)
	}
	return target
}

// stampHead adds a repository's HEAD: the commit, or the branch with where its refs are kept.
func stampHead(h hash.Hash, gitDir string) {
	if gitDir == "" {
		return
	}
	if sha, ok := readHeadFast(gitDir, gitDir); ok {
		_, _ = h.Write([]byte(sha + "\x00"))
		return
	}
	head, _ := os.ReadFile(filepath.Join(gitDir, "HEAD"))
	if branch, ok := strings.CutPrefix(strings.TrimSpace(string(head)), "ref: "); ok {
		for ref, sha := range packedRefs(gitDir) {
			if ref == branch {
				_, _ = h.Write([]byte(sha + "\x00"))
				return
			}
		}
	}
	fmt.Fprintf(h, "%s\x00%v\x00", head, statStamp(filepath.Join(gitDir, "packed-refs")))
}

// Uncommitted implements CheckoutReader.
func (g *Git) Uncommitted(projectID, path string) ([]FileChange, bool) {
	slot := g.slot(projectID, path)
	if slot == nil {
		return nil, false
	}
	entries := slot.entries.Load()
	if entries == nil {
		return nil, false
	}
	changes, untracked := uncommittedFiles(*entries)
	return mergeFiles(nil, changes, nil, untracked)
}

// RefsRevision implements CheckoutReader.
func (g *Git) RefsRevision(projectID string) string {
	st := g.project(projectID)
	if st == nil || !st.meta.Load().Git {
		return ""
	}
	return hex.EncodeToString(g.refsSum(projectID, st.meta.Load().commonDir())[:16])
}

// refSums memoizes each project's refsSum until something invalidates its refsCache.
type refSums struct {
	mu   sync.Mutex
	byID map[string]refSum
}

type refSum struct {
	gen uint64
	at  time.Time
	sum []byte
}

func (r *refSums) forget(projectID string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.byID, projectID)
}

// refsSum is another value whenever a ref of the repository at commonDir moved. The events
// that invalidate the ref list are many and most change none (a fetch that brought nothing,
// or git packing the refs, which it does by itself after a fetch or a commit since 2.54), so
// the refs themselves are looked at, from disk.
func (g *Git) refsSum(projectID, commonDir string) []byte {
	_, gen, _ := g.refsCache.get(projectID, g.now())
	now := g.now()
	g.refSums.mu.Lock()
	defer g.refSums.mu.Unlock()
	prev, ok := g.refSums.byID[projectID]
	if ok && prev.gen == gen && now.Sub(prev.at) <= refsCacheTTL {
		return prev.sum
	}
	// The sum of the refs' own sums, so that where a ref is kept does not show in it.
	var sum [sha256.Size]byte
	add := func(ref, value string) {
		one := sha256.Sum256([]byte(ref + "\x00" + value))
		subtle.XORBytes(sum[:], sum[:], one[:])
	}
	// As git reads them: a ref's own file wins over its line in packed-refs, and the files
	// come first, since packing writes that line before it removes the file.
	loose := map[string]bool{}
	for _, dir := range []string{"refs", "reftable"} {
		_ = filepath.WalkDir(filepath.Join(commonDir, dir), func(p string, d fs.DirEntry, err error) error {
			if err != nil || !d.Type().IsRegular() || strings.HasSuffix(p, ".lock") {
				return nil
			}
			if b, err := os.ReadFile(p); err == nil {
				ref, _ := filepath.Rel(commonDir, p)
				loose[ref] = true
				add(ref, string(bytes.TrimSpace(b)))
			}
			return nil
		})
	}
	for ref, sha := range packedRefs(commonDir) {
		if !loose[ref] {
			add(ref, sha)
		}
	}
	if g.refSums.byID == nil {
		g.refSums.byID = map[string]refSum{}
	}
	if ok && prev.gen == gen && !bytes.Equal(prev.sum, sum[:]) {
		// No event told of it, so the list of refs may still be the one before. The next look
		// is at the new generation, and finds this sum again.
		g.refsCache.invalidate(projectID)
	}
	g.refSums.byID[projectID] = refSum{gen: gen, at: now, sum: sum[:]}
	return sum[:]
}

// packedRefs are the refs in commonDir's packed-refs, each with the object it names. A ref
// that has a file of its own may have an old line there.
func packedRefs(commonDir string) iter.Seq2[string, string] {
	return func(yield func(ref, sha string) bool) {
		b, err := os.ReadFile(filepath.Join(commonDir, "packed-refs"))
		if err != nil {
			return
		}
		for line := range strings.Lines(string(b)) {
			// "# pack-refs with: ..." is the header, "^<sha>" what the tag above it peels to.
			sha, ref, ok := strings.Cut(strings.TrimSpace(line), " ")
			if ok && isSHA(sha) && !yield(ref, sha) {
				return
			}
		}
	}
}

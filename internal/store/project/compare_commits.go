package project

import (
	"bytes"
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// The commits of a comparison (docs/notes/diff-commits.md): the Diff tab's Commits section.
// WorktreeDetail's log is HEAD against the checkout's base, with no parents or messages, and
// the section follows the two sides instead.

const (
	// CompareCommitsMax caps the list: a branch that long is read by ranges, not row by row.
	CompareCommitsMax = 500
	// commitSubjectMax caps a subject, and commitBodyMax the message under one. No message is
	// held whole: the list carries no bodies and every field is cut as git writes it
	// (runFields), since a commit's message can be any size and the list is read again on
	// every live update.
	commitSubjectMax = 1 << 10
	commitBodyMax    = 8 << 10
	// commitFieldMax is what the list keeps of each field as it arrives: enough for the parents
	// of any real merge, 99 of them.
	commitFieldMax = 4 << 10
	// commitFormat is sha, short sha, parents, author time, subject, author, the author's email
	// and commit time, which `-z` ends with a NUL too: no message can hold one.
	commitFormat = "%H%x00%h%x00%P%x00%at%x00%s%x00%an%x00%ae%x00%ct"
	// commitFields is how many NUL-separated fields one commit has.
	commitFields = 8
	// commitGone is the answer for a sha that names no commit here.
	commitGone = "this commit is not in this checkout"
)

// commitLogArgs start every read of a message. A checkout's config is not to be trusted: a fifo
// in mailmap.file would hang the read and i18n.logOutputEncoding would change the bytes.
var commitLogArgs = []string{"log", "-z", "--no-color", "--no-show-signature", "--no-mailmap", "--encoding=UTF-8"}

// CompareCommit is one commit of a comparison.
type CompareCommit struct {
	SHA, ShortSHA string
	// Parents has none for a root commit and several for a merge.
	Parents         []string
	Subject, Author string
	AuthorEmail     string
	// AuthoredAt and CommittedAt are zero when the commit's date cannot be read.
	AuthoredAt, CommittedAt time.Time
	// Shallow is a commit without Parents only because the clone stops there.
	Shallow bool
}

// Parent is the first parent, which a merge compares against; "" for a root commit.
func (c CompareCommit) Parent() string {
	if len(c.Parents) == 0 {
		return ""
	}
	return c.Parents[0]
}

// CompareLog is the commits between two sources.
type CompareLog struct {
	// Commits is newest first, at most CompareCommitsMax; Total counts them all.
	Commits []CompareCommit
	Total   int
	// Error says why a source could not be resolved; the list is then empty.
	Error string
}

// CompareCommitsRequest names the two sides of a comparison.
type CompareCommitsRequest struct {
	ProjectID, Path string
	Base, Head      DiffSource
}

// CompareCommitRequest names one commit of a checkout, by its full sha.
type CompareCommitRequest struct {
	ProjectID, Path, SHA string
}

// CompareCommitMessage is what the list leaves out of one commit.
type CompareCommitMessage struct {
	// Body is the message under the subject, at most commitBodyMax.
	Body string
	// Error says why the commit could not be read.
	Error string
}

// commitOf is the commit a side stands on, "" for the empty tree or an unborn branch: the
// working tree and the index are HEAD's.
func (c *comparison) commitOf(r ResolvedSource) string {
	return strings.TrimPrefix(cmp.Or(r.SHA, c.headSHA), emptyTree)
}

// commitText is a message's text as a response can carry it: valid UTF-8, within limit bytes
// and marked when cut.
func commitText(s string, limit int) string {
	s = strings.TrimSpace(strings.ToValidUTF8(s, "\uFFFD"))
	if len(s) <= limit {
		return s
	}
	return strings.ToValidUTF8(s[:limit-len("…")], "") + "…"
}

// parseCompareCommits reads `git log -z --format=commitFormat`. What does not start with a sha
// is not a row: nothing else is to be trusted about it. A date that is no number stays zero.
func parseCompareCommits(out []byte) []CompareCommit {
	f := strings.Split(string(out), "\x00")
	var res []CompareCommit
	for ; len(f) >= commitFields; f = f[commitFields:] {
		if c, ok := parseCommit(f); ok {
			res = append(res, c)
		}
	}
	return res
}

// parseCommit reads the fields of commitFormat.
func parseCommit(f []string) (CompareCommit, bool) {
	if len(f) < commitFields || !isSHA(f[0]) {
		return CompareCommit{}, false
	}
	c := CompareCommit{SHA: f[0], ShortSHA: f[1], Subject: commitText(f[4], commitSubjectMax), Author: commitText(f[5], commitSubjectMax), AuthorEmail: commitText(f[6], commitSubjectMax),
		AuthoredAt: commitTime(f[3]), CommittedAt: commitTime(f[7])}
	for parent := range strings.FieldsSeq(f[2]) {
		if isSHA(parent) { // not the last one of a cut field
			c.Parents = append(c.Parents, parent)
		}
	}
	return c, true
}

// commitTime reads a time as git writes it, zero for what is no time.
func commitTime(s string) time.Time {
	sec, err := strconv.ParseInt(s, 10, 64)
	if err != nil {
		return time.Time{}
	}
	return time.Unix(sec, 0)
}

// markShallow marks the parentless commits of a shallow clone: git shows the boundary as a root,
// and only says which kind of repository this is. One question, asked only with such a commit.
func markShallow(run func(args ...string) ([]byte, error), commits []CompareCommit) error {
	if !slices.ContainsFunc(commits, func(x CompareCommit) bool { return len(x.Parents) == 0 }) {
		return nil
	}
	out, err := run("rev-parse", "--is-shallow-repository")
	if err != nil {
		return err
	}
	for i := range commits {
		commits[i].Shallow = len(commits[i].Parents) == 0 && string(trimNL(out)) == "true"
	}
	return nil
}

// CompareCommits implements GitReader.
func (g *Git) CompareCommits(ctx context.Context, req CompareCommitsRequest) (CompareLog, error) {
	ctx = guarded(ctx)
	c, err := g.openLog(ctx, req)
	if err != nil {
		return CompareLog{}, err
	}
	if c.err != "" {
		return CompareLog{Error: c.err}, nil
	}
	res, err := c.log(ctx, c.commitOf(c.base), c.commitOf(c.head), 0)
	if isMissingObject(err) {
		return CompareLog{Error: objectsMissing}, nil
	}
	return res, err
}

func (g *Git) openLog(ctx context.Context, req CompareCommitsRequest) (*comparison, error) {
	needBase := req.Base.Kind != SourceRef || req.Head.Kind != SourceRef
	return g.openCompare(ctx, req.ProjectID, req.Path, req.Base, req.Head, needBase)
}

// log is the commits that to has and from does not, at most CompareCommitsMax after the newest
// skip ones, with the Total of all. No to has none, and no from is to's whole history.
func (c *comparison) log(ctx context.Context, from, to string, skip int) (CompareLog, error) {
	if to == "" {
		return CompareLog{}, nil
	}
	cache := c.g.compareCache
	cacheKey := compareCommitsKey{projectID: c.projectID, fromSHA: from, toSHA: to}
	total := -1 // not known yet
	if cache != nil {
		if cached, ok := cache.commits.get(cacheKey); ok {
			if skip == 0 {
				cached.Commits = slices.Clone(cached.Commits)
				return cached, nil
			}
			total = cached.Total
		}
	}
	rng := to
	if from != "" {
		rng = from + ".." + to
	}
	// More than a subject may have, so that commitText sees that a field was cut.
	args := append(slices.Clone(commitLogArgs), "-n", strconv.Itoa(CompareCommitsMax), "--skip="+strconv.Itoa(skip), "--format="+commitFormat, rng, "--")
	out, err := runFields(ctx, c.g.runner, c.dir, commitFieldMax, args...)
	if err != nil {
		return CompareLog{}, err
	}
	res := CompareLog{Commits: parseCompareCommits(out), Total: total}
	if err := markShallow(c.run, res.Commits); err != nil {
		return CompareLog{}, err
	}
	if skip == 0 && len(res.Commits) < CompareCommitsMax {
		res.Total = len(res.Commits)
	}
	if res.Total < 0 {
		count, err := c.run("rev-list", "--count", rng, "--")
		if err != nil {
			return CompareLog{}, err
		}
		res.Total, _ = strconv.Atoi(string(trimNL(count)))
	}
	if skip == 0 && cache != nil && !slices.ContainsFunc(res.Commits, func(x CompareCommit) bool { return x.Shallow }) {
		stored := CompareLog{Commits: slices.Clone(res.Commits), Total: res.Total}
		// Its strings are parts of all that git wrote.
		cache.commits.put(cacheKey, stored, max(compareLogWeight(stored), int64(len(out))))
	}
	return res, nil
}

// errCommitGone is readCommit's answer for a sha that names no commit.
var errCommitGone = fmt.Errorf("%w: %s", ErrNotFound, commitGone)

// readCommit is `git log --format=format` of one commit, each field cut at limit bytes.
func (g *Git) readCommit(ctx context.Context, dir, sha, format string, limit int) ([]byte, error) {
	// Only a commit: anything else this sha names has no message to show.
	if _, err := g.runner.Run(ctx, dir, "rev-parse", "--verify", "--quiet", "--end-of-options", sha+"^{commit}"); err != nil {
		if noSuchCommit(err) {
			return nil, errCommitGone
		}
		return nil, err
	}
	args := append(slices.Clone(commitLogArgs), "-n", "1", "--format="+format, sha, "--")
	return runFields(ctx, g.runner, dir, limit, args...)
}

// CompareCommitBody implements GitReader.
func (g *Git) CompareCommitBody(ctx context.Context, req CompareCommitRequest) (CompareCommitMessage, error) {
	ctx = guarded(ctx)
	dir, err := g.commitDir(req)
	if err != nil {
		return CompareCommitMessage{}, err
	}
	cacheKey := commitBodyKey{projectID: req.ProjectID, sha: req.SHA}
	if g.compareCache != nil {
		if cached, ok := g.compareCache.bodies.get(cacheKey); ok {
			return cached, nil
		}
	}
	out, err := g.readCommit(ctx, dir, req.SHA, "%b", commitBodyMax+utf8.UTFMax)
	switch {
	case errors.Is(err, errCommitGone):
		return CompareCommitMessage{Error: commitGone}, nil
	case isMissingObject(err):
		return CompareCommitMessage{Error: objectsMissing}, nil
	case err != nil:
		return CompareCommitMessage{}, err
	}
	msg := CompareCommitMessage{Body: commitText(string(bytes.TrimRight(out, "\x00")), commitBodyMax)}
	if g.compareCache != nil {
		g.compareCache.bodies.put(cacheKey, msg, int64(len(msg.Body))+128)
	}
	return msg, nil
}

// commitDir is the checkout that req names a commit of.
func (g *Git) commitDir(req CompareCommitRequest) (string, error) {
	if !isSHA(req.SHA) {
		return "", fmt.Errorf("%w: %q is not a full sha", ErrInvalidArgument, req.SHA)
	}
	_, _, dir, err := g.gitWorktree(req.ProjectID, req.Path)
	return dir, err
}

package project

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"
)

// The commits of a checkout for a CheckoutReader, whose caller pages through a list of any
// length and reads a commit whole. The commands are CompareCommits'.

// commitMessageMax caps the body of a CommitDetail.
const commitMessageMax = 64 << 10

// LogRequest is the page of a comparison's commits after the newest Skip ones.
type LogRequest struct {
	CompareCommitsRequest
	Skip int
}

// CommitLog is one page of the commits that Head has and Base does not.
type CommitLog struct {
	// Base and Head have the commit each stands on as their SHA: the working tree and the
	// index are HEAD's. It is "" on a branch without a commit, and EmptyTree as asked for.
	// With Skip they say whether two pages are of one list.
	Base, Head ResolvedSource
	// BaseRef is the branch that a merge base is with, "" when none is known.
	BaseRef string
	// Commits is newest first, and Total counts all pages.
	Commits []CompareCommit
	Total   int
}

// CommitDetail is one commit.
type CommitDetail struct {
	CompareCommit
	AuthorEmail string
	// Body is the message under the subject, at most commitMessageMax.
	Body string
}

// Log implements CheckoutReader.
func (g *Git) Log(ctx context.Context, req LogRequest) (CommitLog, error) {
	if req.Skip < 0 {
		return CommitLog{}, fmt.Errorf("%w: cannot skip %d commits", ErrInvalidArgument, req.Skip)
	}
	ctx = guarded(ctx)
	c, err := g.openLog(ctx, req.CompareCommitsRequest)
	if err != nil {
		return CommitLog{}, err
	}
	if c.err != "" {
		return CommitLog{}, fmt.Errorf("%w: %s", ErrNotFound, c.err)
	}
	from, to := c.commitOf(c.base), c.commitOf(c.head)
	l, err := c.log(ctx, from, to, req.Skip)
	if isMissingObject(err) {
		return CommitLog{}, ErrObjectsMissing
	}
	if err != nil {
		return CommitLog{}, err
	}
	res := CommitLog{Base: c.base, Head: c.head, Commits: l.Commits, Total: l.Total}
	if res.Base.SHA == "" {
		res.Base.SHA = from
	}
	if res.Head.SHA == "" {
		res.Head.SHA = to
	}
	if c.mergeBase != "" {
		res.BaseRef = c.baseRef
	}
	return res, nil
}

// Commit implements CheckoutReader.
func (g *Git) Commit(ctx context.Context, req CompareCommitRequest) (CommitDetail, error) {
	ctx = guarded(ctx)
	dir, err := g.commitDir(req)
	if err != nil {
		return CommitDetail{}, err
	}
	out, err := g.readCommit(ctx, dir, req.SHA, commitFormat+"%x00%ae%x00%b", commitMessageMax+utf8.UTFMax)
	if isMissingObject(err) {
		return CommitDetail{}, ErrObjectsMissing
	}
	if err != nil {
		return CommitDetail{}, err
	}
	f := strings.Split(string(out), "\x00")
	c, ok := parseCommit(f)
	if !ok || len(f) < commitFields+2 {
		return CommitDetail{}, errors.New("project: git log gave no commit")
	}
	one := []CompareCommit{c}
	if err := markShallow(func(args ...string) ([]byte, error) { return g.runner.Run(ctx, dir, args...) }, one); err != nil {
		return CommitDetail{}, err
	}
	return CommitDetail{CompareCommit: one[0], AuthorEmail: commitText(f[commitFields], commitSubjectMax), Body: commitText(f[commitFields+1], commitMessageMax)}, nil
}

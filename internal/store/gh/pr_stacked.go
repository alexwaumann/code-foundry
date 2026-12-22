package gh

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
)

// Deleting a branch closes every open pull request that is based on it, and GitHub does not let
// anybody reopen those while the branch is gone. So a merge that deletes its branch first gives
// them the base it merged into, as GitHub's own button does, and deleting a merged branch gives
// them the branch it was merged into (docs/notes/pr-safety.md).

// Stacked is what a deletion of a branch on GitHub does to the open pull requests based on
// it. *Store implements it; ghtest.Store fakes it.
type Stacked interface {
	// MoveStackedPullRequests gives the open pull requests based on branch in slug the base
	// to. With an error the branch must stay: left are those still based on it, nil when
	// that could not be told. Both are in ascending order.
	MoveStackedPullRequests(ctx context.Context, slug, branch, to string) (moved, left []int, err error)
	// StackedPullRequests are the numbers of the open pull requests based on branch in slug,
	// asked of GitHub now, in ascending order.
	StackedPullRequests(ctx context.Context, slug, branch string) ([]int, error)
}

var _ Stacked = (*Store)(nil)

// MoveStackedPullRequests implements Stacked.
func (s *Store) MoveStackedPullRequests(ctx context.Context, slug, branch, to string) (moved, left []int, err error) {
	slug, err = NormalizeSlug(slug)
	if err != nil {
		return nil, nil, err
	}
	type result struct {
		moved, left []int
		err         error
	}
	res, err := submitFunc(ctx, s, "move stacked|"+slug+"|"+branch+"|"+to, func(ctx context.Context) (result, error) {
		ctx, cancel := context.WithTimeout(ctx, branchDeleteTimeout)
		defer cancel()
		var r result
		r.moved, r.left, r.err = s.moveStacked(ctx, slug, branch, to)
		return r, nil // with an error too: some may have moved
	})
	if err != nil {
		return nil, nil, err
	}
	return res.moved, res.left, res.err
}

// StackedPullRequests implements Stacked.
func (s *Store) StackedPullRequests(ctx context.Context, slug, branch string) ([]int, error) {
	slug, err := NormalizeSlug(slug)
	if err != nil {
		return nil, err
	}
	return submitRead(ctx, s, "stacked|"+slug+"|"+branch, func(ctx context.Context) ([]int, error) {
		stacked, _, err := s.stacked(ctx, slug, branch)
		return numbersOf(stacked), err
	})
}

// Query names of the documents (queries/).
const (
	queryStackedPullRequests   = "stacked_pull_requests"
	queryChangePullRequestBase = "change_pull_request_base"
	queryPullRequestBranches   = "pull_request_branches"
)

// stackedPR is an open pull request based on some branch.
type stackedPR struct {
	ID     string // node id
	Number int
}

func numbersOf(prs []stackedPR) []int {
	out := make([]int, len(prs))
	for i, p := range prs {
		out[i] = p.Number
	}
	return out
}

// stacked asks GitHub, on the worker, for the open pull requests based on branch in slug: the
// first 100, by number, and how many there are.
func (s *Store) stacked(ctx context.Context, slug, branch string) (prs []stackedPR, total int, err error) {
	owner, name := splitSlug(slug)
	data, err := s.call(ctx, queryStackedPullRequests, map[string]any{"owner": owner, "name": name, "base": branch})
	if err != nil {
		return nil, 0, fmt.Errorf("cannot tell which open pull requests are based on it: %w", err)
	}
	var d struct {
		Repository *struct {
			PullRequests *struct {
				TotalCount int
				Nodes      []stackedPR
			}
		}
	}
	if err := json.Unmarshal(data, &d); err != nil || d.Repository == nil || d.Repository.PullRequests == nil {
		return nil, 0, errors.New("cannot tell which open pull requests are based on it: GitHub's answer could not be read")
	}
	prs = d.Repository.PullRequests.Nodes
	slices.SortFunc(prs, func(a, b stackedPR) int { return a.Number - b.Number })
	return prs, d.Repository.PullRequests.TotalCount, nil
}

// moveStacked gives the open pull requests based on branch in slug the base to, on the worker,
// and returns the numbers of those it moved. With an error branch must stay: left are those
// still based on it, nil when that could not be told.
func (s *Store) moveStacked(ctx context.Context, slug, branch, to string) (moved, left []int, err error) {
	prs, total, err := s.stacked(ctx, slug, branch)
	if err != nil {
		return nil, nil, err
	}
	if total > len(prs) {
		return nil, nil, fmt.Errorf("%d open pull requests are based on it, too many to move", total)
	}
	for i, p := range prs {
		if err := s.changeBase(ctx, fullKey{slug, p.Number}, p.ID, to); err != nil {
			return numbersOf(prs[:i]), numbersOf(prs[i:]), fmt.Errorf("#%d is based on it and could not be moved to %s: %w", p.Number, to, err)
		}
	}
	return numbersOf(prs), nil, nil
}

// changeBase gives the pull request k, whose node id is id, the base branch to.
func (s *Store) changeBase(ctx context.Context, k fullKey, id, to string) error {
	data, err := s.call(ctx, queryChangePullRequestBase, map[string]any{"id": id, "base": to})
	var pe *PartialError
	if errors.As(err, &pe) {
		return writeRefused(pe)
	}
	if err != nil {
		if outcomeUnknown(err) {
			s.unsure(ctx, k)
		}
		return err
	}
	var d struct {
		UpdatePullRequest *struct {
			PullRequest *struct {
				BaseRefName, BaseRefOid string
				UpdatedAt               time.Time
			}
		}
	}
	if err := json.Unmarshal(data, &d); err != nil || d.UpdatePullRequest == nil || d.UpdatePullRequest.PullRequest == nil {
		s.unsure(ctx, k)
		return errors.New("GitHub's answer could not be read")
	}
	p := d.UpdatePullRequest.PullRequest
	if p.BaseRefName != to {
		s.unsure(ctx, k)
		return fmt.Errorf("GitHub reports its base as %s", p.BaseRefName)
	}
	if _, known := s.records.get(k); !known {
		s.unsure(ctx, k)
		return nil
	}
	s.confirm(ctx, k, confirmed{own: ownWrite{updatedAt: p.UpdatedAt, rest: []func(*PullRequest){func(pr *PullRequest) {
		pr.BaseRef, pr.BaseSHA = p.BaseRefName, p.BaseRefOid
	}}}})
	return nil
}

// Numbers is "#2, #5".
func Numbers(ns []int) string {
	out := make([]string, len(ns))
	for i, n := range ns {
		out[i] = fmt.Sprintf("#%d", n)
	}
	return strings.Join(out, ", ")
}

// missingBranch says which branch that GitHub needs to reopen k is gone, or "" when none is, or
// when GitHub does not tell.
func (s *Store) missingBranch(ctx context.Context, k fullKey) string {
	data, err := submitFunc(ctx, s, queryPullRequestBranches+"|"+k.String(), func(ctx context.Context) (json.RawMessage, error) {
		owner, name := splitSlug(k.slug)
		return s.call(ctx, queryPullRequestBranches, map[string]any{"owner": owner, "name": name, "number": k.number})
	})
	type ref struct{ Name string }
	var d struct {
		Repository *struct {
			PullRequest *struct {
				BaseRefName, HeadRefName string
				BaseRef, HeadRef         *ref
			}
		}
	}
	if err != nil || json.Unmarshal(data, &d) != nil || d.Repository == nil || d.Repository.PullRequest == nil {
		return ""
	}
	switch p := d.Repository.PullRequest; {
	case p.BaseRef == nil && p.HeadRef == nil:
		return fmt.Sprintf("its base branch %s and its own branch %s were deleted on GitHub; restore both first", p.BaseRefName, p.HeadRefName)
	case p.BaseRef == nil:
		return fmt.Sprintf("its base branch %s was deleted on GitHub; restore that branch first", p.BaseRefName)
	case p.HeadRef == nil:
		return fmt.Sprintf("its branch %s was deleted on GitHub; restore that branch first", p.HeadRefName)
	}
	return ""
}

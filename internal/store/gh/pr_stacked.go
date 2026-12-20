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
// them the base it merged into, as GitHub's own button does (docs/notes/pr-safety.md).

// Query names of the documents (queries/).
const (
	queryStackedPullRequests   = "stacked_pull_requests"
	queryChangePullRequestBase = "change_pull_request_base"
	queryPullRequestBranches   = "pull_request_branches"
)

// moveStacked gives the open pull requests based on branch in k's repository the base to, on
// the worker, and returns the numbers of those it moved. With an error some may still be based
// on branch, which must then stay.
func (s *Store) moveStacked(ctx context.Context, k fullKey, branch, to string) (moved []int, err error) {
	owner, name := splitSlug(k.slug)
	data, err := s.call(ctx, queryStackedPullRequests, map[string]any{"owner": owner, "name": name, "base": branch})
	if err != nil {
		return nil, fmt.Errorf("cannot tell which open pull requests are based on it: %w", err)
	}
	var d struct {
		Repository *struct {
			PullRequests *struct {
				TotalCount int
				Nodes      []struct {
					ID     string
					Number int
				}
			}
		}
	}
	if err := json.Unmarshal(data, &d); err != nil || d.Repository == nil || d.Repository.PullRequests == nil {
		return nil, errors.New("cannot tell which open pull requests are based on it: GitHub's answer could not be read")
	}
	stacked := d.Repository.PullRequests
	if stacked.TotalCount > len(stacked.Nodes) {
		return nil, fmt.Errorf("%d open pull requests are based on it, too many to move", stacked.TotalCount)
	}
	for _, p := range stacked.Nodes {
		if err := s.changeBase(ctx, fullKey{k.slug, p.Number}, p.ID, to); err != nil {
			return moved, fmt.Errorf("#%d is based on it and could not be moved to %s: %w", p.Number, to, err)
		}
		moved = append(moved, p.Number)
	}
	slices.Sort(moved)
	return moved, nil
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

// numbers is "#2, #5".
func numbers(ns []int) string {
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

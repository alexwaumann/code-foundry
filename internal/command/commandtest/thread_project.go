package commandtest

import (
	"context"
	"slices"
	"strconv"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// AddThreadProject is a call of Thread.AddProject.
type AddThreadProject struct {
	ID, Project string
}

// AddProject returns Current (default: a CONNECTED thread) with the requested id, the
// project appended to project_ids and workspace_id cleared, as the daemon leaves the
// workspace. No validation.
func (s *Thread) AddProject(_ context.Context, id, project string) (*v1.Thread, error) {
	if err := s.do(AddThreadProject{id, project}); err != nil {
		return nil, err
	}
	cur := s.current(id)
	cur.ProjectIds = append(cur.ProjectIds, project)
	cur.WorkspaceId = ""
	return cur, nil
}

// RemoveThreadProject is a call of Thread.RemoveProject.
type RemoveThreadProject struct {
	ID, Project string
}

// RemoveProject returns Current with the project dropped from project_ids and
// workspace_id cleared. No validation.
func (s *Thread) RemoveProject(_ context.Context, id, project string) (*v1.Thread, error) {
	if err := s.do(RemoveThreadProject{id, project}); err != nil {
		return nil, err
	}
	cur := s.current(id)
	cur.ProjectIds = slices.DeleteFunc(cur.ProjectIds, func(id string) bool { return id == project })
	cur.WorkspaceId = ""
	return cur, nil
}

// LinkPullRequest returns Current with a link to the pull request appended (slug and
// number read from an "owner/name#N" or …/pull/N reference; anything else is
// INVALID_ARGUMENT), or linked false when its URL is already there. With review the link
// (new or existing) is marked a review of review_head_sha (an empty one keeps the
// recorded head). With off it takes the link out, and says whether it was there. LinkErr
// fails it after the call is recorded.
func (s *Thread) LinkPullRequest(_ context.Context, p command.LinkThreadPullRequestParams) (*command.LinkThreadPullRequestResult, error) {
	if err := s.do(p); err != nil {
		return nil, err
	}
	if s.LinkErr != nil {
		return nil, s.LinkErr
	}
	slug, n, err := thread.ParsePullRequestLink(p.PullRequest)
	if err != nil {
		return nil, connect.NewError(connect.CodeInvalidArgument, err)
	}
	cur := s.current(p.ID)
	l := &v1.LinkedPullRequest{Slug: slug, Number: int32(n), Url: "https://github.com/" + slug + "/pull/" + strconv.Itoa(n)}
	if p.Off {
		had := slices.ContainsFunc(cur.GetLinkedPullRequests(), func(x *v1.LinkedPullRequest) bool { return strings.EqualFold(x.GetUrl(), l.GetUrl()) })
		cur.LinkedPullRequests = slices.DeleteFunc(cur.LinkedPullRequests, func(x *v1.LinkedPullRequest) bool { return strings.EqualFold(x.GetUrl(), l.GetUrl()) })
		return &command.LinkThreadPullRequestResult{Thread: cur, Removed: had, Link: l}, nil
	}
	linked := true
	for _, x := range cur.GetLinkedPullRequests() {
		if strings.EqualFold(x.GetUrl(), l.GetUrl()) {
			l, linked = x, false
			break
		}
	}
	if linked {
		cur.LinkedPullRequests = append(cur.LinkedPullRequests, l)
	}
	if p.Review {
		l.Role = v1.LinkedPullRequestRole_LINKED_PULL_REQUEST_ROLE_REVIEW
		if h := p.ReviewHeadSHA; h != "" {
			l.ReviewHeadSha = h
		}
	}
	return &command.LinkThreadPullRequestResult{Thread: cur, Linked: linked, Link: l}, nil
}

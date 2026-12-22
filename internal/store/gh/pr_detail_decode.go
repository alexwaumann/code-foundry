package gh

import (
	"cmp"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"
)

// JSON shapes of pull_request_full.graphql, reviewer_candidates.graphql,
// revert_pull_request.graphql, merge_pull_request.graphql, and the draft and auto-merge
// mutations (pr_draft.go), and their mapping to the domain types.

type actorJSON struct {
	Typename  string `json:"__typename"`
	Login     string `json:"login"`
	AvatarURL string `json:"avatarUrl"`
}

type commentJSON struct {
	ID          string     `json:"id"`
	Author      *actorJSON `json:"author"`
	Body        string     `json:"body"`
	State       string     `json:"state"`
	CreatedAt   time.Time  `json:"createdAt"`
	SubmittedAt time.Time  `json:"submittedAt"`
	URL         string     `json:"url"`
	Path        string     `json:"path"`
	// PullRequestReview is the review an inline comment belongs to (review threads).
	PullRequestReview *struct {
		ID string `json:"id"`
	} `json:"pullRequestReview"`
}

type commentsJSON struct {
	TotalCount int           `json:"totalCount"`
	Nodes      []commentJSON `json:"nodes"`
}

type threadJSON struct {
	ID           string       `json:"id"`
	Path         string       `json:"path"`
	Line         *int         `json:"line"`
	OriginalLine *int         `json:"originalLine"`
	DiffSide     string       `json:"diffSide"`
	IsResolved   bool         `json:"isResolved"`
	IsOutdated   bool         `json:"isOutdated"`
	Comments     commentsJSON `json:"comments"`
}

type oidJSON struct {
	Oid string `json:"oid"`
}

type reviewRequestsJSON struct {
	TotalCount int `json:"totalCount"`
	Nodes      []struct {
		RequestedReviewer *requestedReviewerJSON `json:"requestedReviewer"`
	} `json:"nodes"`
}

// pullRequestFullJSON is pull_request_full.graphql's pullRequest: the PullRequestDetail
// fragment plus the detail panel's fields.
type pullRequestFullJSON struct {
	pullRequestJSON
	Body        string     `json:"body"`
	ClosedAt    time.Time  `json:"closedAt"`
	MergeCommit *oidJSON   `json:"mergeCommit"`
	MergedBy    *loginJSON `json:"mergedBy"`
	// AutoMergeRequest is non-null while auto-merge is enabled.
	AutoMergeRequest *autoMergeRequestJSON `json:"autoMergeRequest"`
	ViewerCanClose   bool                  `json:"viewerCanClose"`
	ViewerCanReopen  bool                  `json:"viewerCanReopen"`
	Labels           *struct {
		TotalCount int     `json:"totalCount"`
		Nodes      []Label `json:"nodes"`
	} `json:"labels"`
	Reviewers *struct {
		TotalCount int `json:"totalCount"`
		Nodes      []struct {
			Author      *actorJSON `json:"author"`
			State       string     `json:"state"`
			SubmittedAt time.Time  `json:"submittedAt"`
			Commit      *oidJSON   `json:"commit"`
		} `json:"nodes"`
	} `json:"reviewers"`
	RequestedReviewers *reviewRequestsJSON `json:"requestedReviewers"`
	Commits            *struct {
		TotalCount int `json:"totalCount"`
		Nodes      []struct {
			Commit struct {
				Oid             string    `json:"oid"`
				MessageHeadline string    `json:"messageHeadline"`
				CommittedDate   time.Time `json:"committedDate"`
				Author          *struct {
					Name string     `json:"name"`
					User *loginJSON `json:"user"`
				} `json:"author"`
			} `json:"commit"`
		} `json:"nodes"`
	} `json:"commits"`
	IssueComments *commentsJSON `json:"issueComments"`
	ReviewList    *commentsJSON `json:"reviewList"`
	ReviewThreads *struct {
		TotalCount int          `json:"totalCount"`
		Nodes      []threadJSON `json:"nodes"`
	} `json:"reviewThreads"`
}

// autoMergeRequestJSON is a pull request's autoMergeRequest, non-null while auto-merge
// is enabled.
type autoMergeRequestJSON struct {
	EnabledAt   time.Time `json:"enabledAt"`
	MergeMethod string    `json:"mergeMethod"`
}

type pullRequestFullData struct {
	Repository *struct {
		ViewerPermission string `json:"viewerPermission"`
		// Pointers: a row decoded from a response without them knows no methods.
		MergeCommitAllowed *bool `json:"mergeCommitAllowed"`
		SquashMergeAllowed *bool `json:"squashMergeAllowed"`
		RebaseMergeAllowed *bool `json:"rebaseMergeAllowed"`
		AutoMergeAllowed   bool  `json:"autoMergeAllowed"`
		DefaultBranchRef   *struct {
			Name string `json:"name"`
		} `json:"defaultBranchRef"`
		PullRequest *pullRequestFullJSON `json:"pullRequest"`
	} `json:"repository"`
}

// decodeFullPullRequest maps a PullRequestFull response: the detail (without FetchedAt)
// and the first page of head commit checks, whose Next says whether more follow.
func decodeFullPullRequest(data []byte) (FullPullRequest, checksPage, error) {
	var d pullRequestFullData
	if err := json.Unmarshal(data, &d); err != nil {
		return FullPullRequest{}, checksPage{}, fmt.Errorf("decode pull request detail: %w", err)
	}
	if d.Repository == nil || d.Repository.PullRequest == nil {
		return FullPullRequest{}, checksPage{}, fmt.Errorf("decode pull request detail: %w", ErrNotFound)
	}
	p := d.Repository.PullRequest
	out := FullPullRequest{
		PullRequest:      mapPullRequest(&p.pullRequestJSON),
		Body:             p.Body,
		ClosedAt:         p.ClosedAt,
		ViewerPermission: d.Repository.ViewerPermission,
		ViewerCanClose:   p.ViewerCanClose,
		ViewerCanReopen:  p.ViewerCanReopen,
		AutoMerge:        p.AutoMergeRequest != nil,
		AutoMergeAllowed: d.Repository.AutoMergeAllowed,
	}
	if a := p.AutoMergeRequest; a != nil {
		out.AutoMergeMethod = MergeMethod(a.MergeMethod)
	}
	if r := d.Repository.DefaultBranchRef; r != nil {
		out.DefaultBranch = r.Name
	}
	for _, m := range []struct {
		allowed *bool
		method  MergeMethod
	}{
		{d.Repository.MergeCommitAllowed, MergeCommit},
		{d.Repository.SquashMergeAllowed, MergeSquash},
		{d.Repository.RebaseMergeAllowed, MergeRebase},
	} {
		if m.allowed != nil && *m.allowed {
			out.MergeMethods = append(out.MergeMethods, m.method)
		}
	}
	if p.MergeCommit != nil {
		out.MergeCommitSHA = p.MergeCommit.Oid
	}
	if p.MergedBy != nil {
		out.MergedBy = p.MergedBy.Login
	}
	if p.Labels != nil {
		out.Labels = p.Labels.Nodes
		out.LabelsTruncated = p.Labels.TotalCount > len(p.Labels.Nodes)
	}
	out.Reviewers = mapReviewers(p)
	if r := p.Reviewers; r != nil && r.TotalCount > len(r.Nodes) {
		out.ReviewersTruncated = true
	}
	if r := p.RequestedReviewers; r != nil && r.TotalCount > len(r.Nodes) {
		out.ReviewersTruncated = true
	}
	if p.Commits != nil {
		out.CommitCount = p.Commits.TotalCount
		for _, n := range p.Commits.Nodes {
			c := Commit{SHA: n.Commit.Oid, Headline: n.Commit.MessageHeadline, CommittedAt: n.Commit.CommittedDate}
			if a := n.Commit.Author; a != nil {
				c.AuthorName = a.Name
				if a.User != nil {
					c.AuthorLogin = a.User.Login
				}
			}
			out.Commits = append(out.Commits, c)
		}
	}
	out.Comments, out.CommentsTruncated = mapConversation(p.IssueComments, p.ReviewList)
	if t := p.ReviewThreads; t != nil {
		out.ThreadsTruncated = t.TotalCount > len(t.Nodes)
		for _, n := range t.Nodes {
			out.Threads = append(out.Threads, mapThread(n))
		}
	}
	page := mapChecksPage(&commitJSON{Oid: p.HeadRefOid, StatusCheckRollup: p.Checks})
	return out, page, nil
}

// mapReviewers merges each reviewer's latest review with the pending review requests.
// Draft (PENDING) reviews are the viewer's own unsubmitted ones and are left out.
func mapReviewers(p *pullRequestFullJSON) []Reviewer {
	var out []Reviewer
	index := map[string]int{}
	if p.Reviewers != nil {
		for _, n := range p.Reviewers.Nodes {
			if n.State == "PENDING" {
				continue
			}
			r := Reviewer{State: n.State, SubmittedAt: n.SubmittedAt}
			if a := n.Author; a != nil {
				r.Login, r.Bot, r.AvatarURL = a.Login, a.Typename == "Bot", a.AvatarURL
			}
			if r.Login == "" {
				continue // deleted account
			}
			// Stale: reviewed on another commit than the head, or on none GitHub still has (a
			// force-push dropped it), as the Pull Requests page's needs-review rule.
			r.Stale = p.HeadRefOid != "" && (n.Commit == nil || n.Commit.Oid != p.HeadRefOid)
			index[strings.ToLower(r.Login)] = len(out)
			out = append(out, r)
		}
	}
	if p.RequestedReviewers != nil {
		for _, n := range p.RequestedReviewers.Nodes {
			rr := n.RequestedReviewer
			login := reviewerName(rr)
			if login == "" {
				continue // a team the token cannot read
			}
			if i, ok := index[strings.ToLower(login)]; ok {
				out[i].Requested = true
				continue
			}
			index[strings.ToLower(login)] = len(out)
			out = append(out, Reviewer{Login: login, Team: rr.Typename == "Team", Bot: rr.Typename == "Bot",
				AvatarURL: rr.AvatarURL, Requested: true})
		}
	}
	sortReviewers(out)
	return out
}

func sortReviewers(out []Reviewer) {
	slices.SortStableFunc(out, func(a, b Reviewer) int {
		if a.Requested != b.Requested {
			if a.Requested {
				return -1
			}
			return 1
		}
		if c := b.SubmittedAt.Compare(a.SubmittedAt); c != 0 {
			return c
		}
		return strings.Compare(strings.ToLower(a.Login), strings.ToLower(b.Login))
	})
}

func mapComment(n commentJSON, kind CommentKind) Comment {
	c := Comment{ID: n.ID, Kind: kind, Body: n.Body, CreatedAt: n.CreatedAt, URL: n.URL, Path: n.Path}
	if a := n.Author; a != nil {
		c.Author, c.AuthorBot, c.AuthorAvatar = a.Login, a.Typename == "Bot", a.AvatarURL
	}
	switch kind {
	case CommentReview:
		c.ReviewState = n.State
		if !n.SubmittedAt.IsZero() {
			c.CreatedAt = n.SubmittedAt
		}
	case CommentReviewComment:
		if n.PullRequestReview != nil {
			c.ReviewID = n.PullRequestReview.ID
		}
	}
	return c
}

// mapConversation merges issue comments and submitted reviews, oldest first. Drafts
// (PENDING) are left out, and so are COMMENTED reviews without a body: GitHub records
// every inline comment and thread reply as one, and their text is in the threads.
// truncated covers both streams.
func mapConversation(issue, reviews *commentsJSON) ([]Comment, bool) {
	var out []Comment
	truncated := false
	if issue != nil {
		truncated = issue.TotalCount > len(issue.Nodes)
		for _, n := range issue.Nodes {
			out = append(out, mapComment(n, CommentIssue))
		}
	}
	if reviews != nil {
		truncated = truncated || reviews.TotalCount > len(reviews.Nodes)
		for _, n := range reviews.Nodes {
			if n.State == "PENDING" || n.State == "COMMENTED" && strings.TrimSpace(n.Body) == "" {
				continue
			}
			out = append(out, mapComment(n, CommentReview))
		}
	}
	slices.SortStableFunc(out, func(a, b Comment) int { return a.CreatedAt.Compare(b.CreatedAt) })
	return out, truncated
}

func mapThread(n threadJSON) ReviewThread {
	t := ReviewThread{ID: n.ID, Path: n.Path, Side: n.DiffSide, Resolved: n.IsResolved, Outdated: n.IsOutdated,
		CommentsTruncated: n.Comments.TotalCount > len(n.Comments.Nodes), Comments: []Comment{}}
	if l := cmp.Or(n.Line, n.OriginalLine); l != nil {
		t.Line = *l
	}
	for _, c := range n.Comments.Nodes {
		rc := mapComment(c, CommentReviewComment)
		rc.Path = cmp.Or(rc.Path, n.Path)
		t.Comments = append(t.Comments, rc)
	}
	return t
}

type candidateUserJSON struct {
	ID        string `json:"id"`
	Login     string `json:"login"`
	Name      string `json:"name"`
	AvatarURL string `json:"avatarUrl"`
}

type candidateUsersJSON struct {
	PageInfo struct {
		HasNextPage bool `json:"hasNextPage"`
	} `json:"pageInfo"`
	Nodes []candidateUserJSON `json:"nodes"`
}

type reviewerCandidatesData struct {
	Repository *struct {
		// AllAssignable is present when the full repository list was requested (@include(if: $all)).
		AllAssignable *candidateUsersJSON `json:"allAssignable"`
		// Absent when the search was skipped (@include(if: $search)); T0..T3 search each
		// word of a query of several (@include(if: $sN)).
		AssignableUsers *candidateUsersJSON `json:"assignableUsers"`
		T0              *candidateUsersJSON `json:"t0"`
		T1              *candidateUsersJSON `json:"t1"`
		T2              *candidateUsersJSON `json:"t2"`
		T3              *candidateUsersJSON `json:"t3"`
		PullRequest     *struct {
			Author         *loginJSON          `json:"author"`
			ReviewRequests *reviewRequestsJSON `json:"reviewRequests"`
		} `json:"pullRequest"`
	} `json:"repository"`
}

type decodedReviewerCandidates struct {
	result       ReviewerCandidates
	author       string
	requested    []ReviewerCandidate
	hasAll       bool
	allUsers     []ReviewerCandidate
	allTruncated bool
}

// decodeReviewerCandidates maps a ReviewerCandidates response for a search split into
// tokens (reviewerSearchTokens): the requested users and teams first, by login, then
// the search results; the author is left out and a requested user the search also
// returned appears once. With one token the results are GitHub's, by login; with
// several, the lists (the whole query's and each word's) are merged by login and only
// the users matching every token are kept, best matches first (filterReviewerSearch).
func decodeReviewerCandidates(data []byte, tokens []string) (ReviewerCandidates, error) {
	dec, err := decodeReviewerCandidatesFull(data, tokens)
	if err != nil {
		return ReviewerCandidates{}, err
	}
	return dec.result, nil
}

func decodeReviewerCandidatesFull(data []byte, tokens []string) (decodedReviewerCandidates, error) {
	var d reviewerCandidatesData
	if err := json.Unmarshal(data, &d); err != nil {
		return decodedReviewerCandidates{}, fmt.Errorf("decode reviewer candidates: %w", err)
	}
	if d.Repository == nil || d.Repository.PullRequest == nil {
		return decodedReviewerCandidates{}, fmt.Errorf("decode reviewer candidates: %w", ErrNotFound)
	}
	pr := d.Repository.PullRequest
	author := ""
	if pr.Author != nil {
		author = strings.ToLower(pr.Author.Login)
	}
	seen := map[string]bool{}
	var requested, others []ReviewerCandidate
	if pr.ReviewRequests != nil {
		for _, n := range pr.ReviewRequests.Nodes {
			rr := n.RequestedReviewer
			login := reviewerName(rr)
			if login == "" || strings.ToLower(login) == author {
				continue
			}
			kind := ReviewerUser
			if rr.Typename == "Team" {
				kind = ReviewerTeam
			}
			seen[strings.ToLower(login)] = true
			requested = append(requested, ReviewerCandidate{ID: rr.ID, Kind: kind, Login: login, Name: rr.Name,
				AvatarURL: rr.AvatarURL, Requested: true})
		}
	}
	var words []bool // whether the list of each word is cut
	// Whoever matches every word is in the list of each, so one word's whole list has them all.
	whole := d.Repository.AssignableUsers
	users, more := []candidateUserJSON(nil), whole != nil && whole.PageInfo.HasNextPage
	if whole != nil {
		users = whole.Nodes
	}
	for _, l := range []*candidateUsersJSON{d.Repository.T0, d.Repository.T1, d.Repository.T2, d.Repository.T3} {
		if l != nil {
			users = append(users, l.Nodes...)
			words = append(words, l.PageInfo.HasNextPage)
		}
	}
	if len(words) > 0 {
		more = !slices.Contains(words, false)
	}
	for _, u := range users {
		key := strings.ToLower(u.Login)
		if u.Login == "" || key == author || seen[key] {
			continue
		}
		seen[key] = true
		others = append(others, ReviewerCandidate{ID: u.ID, Kind: ReviewerUser, Login: u.Login, Name: u.Name, AvatarURL: u.AvatarURL})
	}
	byLogin := func(a, b ReviewerCandidate) int {
		return strings.Compare(strings.ToLower(a.Login), strings.ToLower(b.Login))
	}
	slices.SortStableFunc(requested, byLogin)
	if len(tokens) > 1 {
		others = filterReviewerSearch(others, tokens)
	} else {
		slices.SortStableFunc(others, byLogin)
	}
	out := decodedReviewerCandidates{
		result:    ReviewerCandidates{Candidates: append(slices.Clone(requested), others...), More: more},
		author:    author,
		requested: requested,
	}
	if all := d.Repository.AllAssignable; all != nil {
		out.hasAll = true
		out.allTruncated = all.PageInfo.HasNextPage
		if !out.allTruncated {
			out.allUsers = make([]ReviewerCandidate, 0, len(all.Nodes))
			for _, u := range all.Nodes {
				if u.Login == "" {
					continue
				}
				out.allUsers = append(out.allUsers, ReviewerCandidate{ID: u.ID, Kind: ReviewerUser, Login: u.Login, Name: u.Name, AvatarURL: u.AvatarURL})
			}
		}
	}
	return out, nil
}

// decodeRevert maps a RevertPullRequest mutation response. opened is the new pull request as a
// read of it would give it, zero when the answer does not have all that takes.
func decodeRevert(data []byte) (r RevertResult, opened PullRequest, err error) {
	var d struct {
		RevertPullRequest *struct {
			RevertPullRequest *pullRequestJSON `json:"revertPullRequest"`
		} `json:"revertPullRequest"`
	}
	if err := json.Unmarshal(data, &d); err != nil {
		return RevertResult{}, PullRequest{}, fmt.Errorf("decode revert: %w", err)
	}
	if d.RevertPullRequest == nil || d.RevertPullRequest.RevertPullRequest == nil || d.RevertPullRequest.RevertPullRequest.Number == 0 {
		return RevertResult{}, PullRequest{}, fmt.Errorf("decode revert: no pull request in the response")
	}
	p := mapPullRequest(d.RevertPullRequest.RevertPullRequest)
	r = RevertResult{Number: p.Number, URL: p.URL}
	if p.ID == "" || p.State == "" || p.Repo == "" || p.Author == "" || p.HeadRef == "" || p.HeadSHA == "" || p.CreatedAt.IsZero() || p.UpdatedAt.IsZero() {
		return r, PullRequest{}, nil
	}
	return r, p, nil
}

// revertOpened reports whether a revert that came back with errors was made: GitHub refuses
// the mutation as a whole, with nothing in its place. An error further down is of a field of
// the new pull request, also when nothing is left of that.
func revertOpened(data []byte, pe *PartialError) bool {
	var d struct {
		RevertPullRequest *struct {
			RevertPullRequest *struct{} `json:"revertPullRequest"`
		} `json:"revertPullRequest"`
	}
	if json.Unmarshal(data, &d) == nil && d.RevertPullRequest != nil && d.RevertPullRequest.RevertPullRequest != nil {
		return true
	}
	return slices.ContainsFunc(pe.Errors, func(e graphQLError) bool { return len(e.Path) > 1 })
}

// mergeOutcome is a MergePullRequest mutation's pull request afterwards.
type mergeOutcome struct {
	Merged    bool
	State     PullRequestState
	SHA       string
	MergedAt  time.Time
	MergedBy  string
	UpdatedAt time.Time
}

// decodeMerge maps a MergePullRequest mutation response.
func decodeMerge(data []byte) (mergeOutcome, error) {
	var d struct {
		MergePullRequest *struct {
			PullRequest *struct {
				Merged      bool             `json:"merged"`
				State       PullRequestState `json:"state"`
				MergedAt    time.Time        `json:"mergedAt"`
				MergedBy    *loginJSON       `json:"mergedBy"`
				MergeCommit *oidJSON         `json:"mergeCommit"`
				UpdatedAt   time.Time        `json:"updatedAt"`
			} `json:"pullRequest"`
		} `json:"mergePullRequest"`
	}
	if err := json.Unmarshal(data, &d); err != nil {
		return mergeOutcome{}, fmt.Errorf("decode merge: %w", err)
	}
	if d.MergePullRequest == nil || d.MergePullRequest.PullRequest == nil {
		return mergeOutcome{}, fmt.Errorf("decode merge: no pull request in the response")
	}
	p := d.MergePullRequest.PullRequest
	out := mergeOutcome{Merged: p.Merged, State: p.State, MergedAt: p.MergedAt, UpdatedAt: p.UpdatedAt}
	if p.MergeCommit != nil {
		out.SHA = p.MergeCommit.Oid
	}
	if p.MergedBy != nil {
		out.MergedBy = p.MergedBy.Login
	}
	return out, nil
}

// requestedReviewersOutcome is the pending review requests decoded from a REST
// requested_reviewers response, with optional reviewer metadata for in-place detail patching.
type requestedReviewersOutcome struct {
	Pending   []string
	Reviewers []Reviewer
	UpdatedAt time.Time
}

// decodeRequestedReviewers maps the REST pull request a requested_reviewers POST or
// DELETE returns to the pending requests: user logins and "org/team" (org is the base
// repository's owner, or owner; REST teams carry no organization).
func decodeRequestedReviewers(body []byte, owner string) ([]string, error) {
	out, err := decodeRequestedReviewersDetail(body, owner)
	if err != nil {
		return nil, err
	}
	return out.Pending, nil
}

func decodeRequestedReviewersDetail(body []byte, owner string) (requestedReviewersOutcome, error) {
	var d struct {
		UpdatedAt          time.Time `json:"updated_at"`
		RequestedReviewers []struct {
			Login     string `json:"login"`
			AvatarURL string `json:"avatar_url"`
			Type      string `json:"type"`
		} `json:"requested_reviewers"`
		RequestedTeams []struct {
			Slug string `json:"slug"`
		} `json:"requested_teams"`
		Base struct {
			Repo struct {
				Owner loginJSON `json:"owner"`
			} `json:"repo"`
		} `json:"base"`
	}
	if err := json.Unmarshal(body, &d); err != nil {
		return requestedReviewersOutcome{}, fmt.Errorf("decode requested reviewers: %w", err)
	}
	owner = cmp.Or(d.Base.Repo.Owner.Login, owner)
	out := requestedReviewersOutcome{
		Pending:   []string{},
		UpdatedAt: d.UpdatedAt,
	}
	for _, u := range d.RequestedReviewers {
		out.Pending = append(out.Pending, u.Login)
		out.Reviewers = append(out.Reviewers, Reviewer{
			Login:     u.Login,
			Bot:       strings.EqualFold(u.Type, "Bot"),
			AvatarURL: u.AvatarURL,
			Requested: true,
		})
	}
	for _, t := range d.RequestedTeams {
		login := owner + "/" + t.Slug
		out.Pending = append(out.Pending, login)
		out.Reviewers = append(out.Reviewers, Reviewer{
			Login:     login,
			Team:      true,
			Requested: true,
		})
	}
	return out, nil
}

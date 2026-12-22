package pageop

import (
	"reflect"
	"slices"
	"strings"
	"time"

	"google.golang.org/protobuf/reflect/protoreflect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/publicvalue"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The GitHub store's messages as the pull request reads give them. The messages keep the
// shape that the app's own views and the cache have; a page gets the contract's records, which
// group what belongs together and name it as the rest of the contract does.

// wordOf is v in the contract's word, "" for none and for one that T does not have: GitHub's
// sets grow, and the rest of what it says is still right.
func wordOf[T ~string](v protoreflect.Enum) T {
	w := publicvalue.Of(v)
	if !slices.Contains(pageapi.Values(reflect.TypeFor[T]()), w) {
		return ""
	}
	return T(w)
}

func account(v *v1.GhViewer) *pageapi.Account {
	if v.GetLogin() == "" {
		return nil
	}
	return &pageapi.Account{Login: v.GetLogin(), Name: v.GetName(), AvatarURL: v.GetAvatarUrl(), URL: v.GetUrl()}
}

// someone is a login as a person, nil for a deleted account, which has none.
func someone(login string) *pageapi.Person {
	if login == "" {
		return nil
	}
	return &pageapi.Person{Login: login}
}

func rollupOf(c *v1.CheckRollup) pageapi.CheckRollup {
	return pageapi.CheckRollup{
		State: wordOf[pageapi.CheckRollupState](c.GetState()), Total: c.GetTotal(), Passed: c.GetPassed(),
		Failed: c.GetFailed(), Pending: c.GetPending(), Skipped: c.GetSkipped(),
	}
}

func checksOf(list []*v1.CheckRun) []pageapi.Check {
	out := make([]pageapi.Check, len(list))
	for i, c := range list {
		out[i] = command.CheckOf(c)
	}
	return out
}

// requestedOf is who a pull request asks for a review: user logins, and teams as org/team.
func requestedOf(logins []string) []pageapi.Reviewer {
	out := make([]pageapi.Reviewer, len(logins))
	for i, login := range logins {
		kind := pageapi.ReviewerKind("user")
		if strings.Contains(login, "/") {
			kind = "team"
		}
		out[i] = pageapi.Reviewer{Kind: kind, Login: login}
	}
	return out
}

func reviewOf(r *v1.PullRequestReview) pageapi.Review {
	return pageapi.Review{
		Author: someone(r.GetAuthor()), State: wordOf[pageapi.ReviewState](r.GetState()),
		SubmittedAt: timeOf(r.GetSubmittedAt()), CommitSHA: r.GetCommitSha(),
	}
}

// pullRequestOf is a pull request as the lists have it.
func pullRequestOf(pr *v1.PullRequest) pageapi.PullRequest {
	out := pageapi.PullRequest{
		Repo: pr.GetRepoSlug(), Number: pr.GetNumber(), ID: pr.GetNodeId(), URL: pr.GetUrl(), Revision: pr.GetRevision(), Partial: pr.GetPartial(),
		Title: pr.GetTitle(), State: wordOf[pageapi.PullRequestState](pr.GetState()), Draft: pr.GetDraft(),
		Author: someone(pr.GetAuthor()), CrossRepository: pr.GetIsCrossRepository(),
		Head: pageapi.PullRequestHead{Repo: pr.GetHeadRepoSlug(), Branch: pr.GetHeadRef(), SHA: pr.GetHeadSha()},
		Base: pageapi.PullRequestBase{Branch: pr.GetBaseRef(), SHA: pr.GetBaseSha()},
		Review: pageapi.PullRequestReviews{
			Decision:  wordOf[pageapi.ReviewDecision](pr.GetReviewDecision()),
			Requested: pageapi.Reviewers{Items: requestedOf(pr.GetReviewRequests())},
			Latest:    pageapi.Reviews{Items: make([]pageapi.Review, len(pr.GetLatestReviews()))},
		},
		Mergeable: wordOf[pageapi.Mergeable](pr.GetMergeable()), MergeStatus: wordOf[pageapi.MergeStatus](pr.GetMergeStateStatus()),
		Additions: pr.GetAdditions(), Deletions: pr.GetDeletions(), ChangedFiles: pr.GetChangedFiles(),
		CommentCount: pr.GetCommentCount(), ReviewCount: pr.GetReviewCount(),
		CreatedAt: timeOf(pr.GetCreatedAt()), UpdatedAt: timeOf(pr.GetUpdatedAt()), MergedAt: timeOf(pr.GetMergedAt()),
	}
	if pr.GetChecks() != nil {
		r := rollupOf(pr.GetChecks())
		out.Checks = &r
	}
	for i, r := range pr.GetLatestReviews() {
		out.Review.Latest.Items[i] = reviewOf(r)
	}
	if pr.LatestReviewsTotal != nil {
		out.Review.Latest.Total = new(max(pr.GetLatestReviewsTotal(), int32(len(out.Review.Latest.Items))))
		out.Review.Latest.More = int(*out.Review.Latest.Total) > len(out.Review.Latest.Items)
	}
	if pr.ReviewRequestsTotal != nil {
		out.Review.Requested.Total = new(max(pr.GetReviewRequestsTotal(), int32(len(out.Review.Requested.Items))))
		out.Review.Requested.More = int(*out.Review.Requested.Total) > len(out.Review.Requested.Items)
	}
	return out
}

func pullRequestsOf(list []*v1.PullRequest) []pageapi.PullRequest {
	out := make([]pageapi.PullRequest, len(list))
	for i, pr := range list {
		out[i] = pullRequestOf(pr)
	}
	return out
}

// cutList is a list of at most a few that GitHub counts all of.
func cutList(list []*v1.PullRequest, total int32) pageapi.PullRequests {
	return pageapi.PullRequests{Items: pullRequestsOf(list), More: int(total) > len(list), Total: max(total, int32(len(list)))}
}

func activityOf(s *v1.ActivityStats) *pageapi.ActivityStats {
	if s == nil {
		return nil
	}
	out := &pageapi.ActivityStats{
		Months:        make([]pageapi.MonthActivity, len(s.GetMonths())),
		CommitsSource: pageapi.CommitsSource(s.GetCommitsSource()),
		FetchedAt:     timeOf(s.GetFetchedAt()), Error: s.GetLastError(),
	}
	if !slices.Contains(out.CommitsSource.Values(), string(out.CommitsSource)) {
		out.CommitsSource = ""
	}
	for i, m := range s.GetMonths() {
		out.Months[i] = pageapi.MonthActivity{Month: m.GetMonth(), Commits: m.GetCommits(), Merged: m.GetMerged()}
	}
	return out
}

func projectListOf(p *v1.ProjectPullRequests) *pageapi.ProjectPullRequests {
	if p == nil {
		return nil
	}
	list := p.GetPullRequests()
	return &pageapi.ProjectPullRequests{
		Items: pullRequestsOf(list), More: int(p.GetTotalCount()) > len(list),
		Total: max(p.GetTotalCount(), int32(len(list))), SearchURL: p.GetSearchUrl(),
	}
}

func dashboardOf(d *v1.GetDashboardResponse) pageapi.Dashboard {
	return pageapi.Dashboard{
		Account: account(d.GetViewer()), Authenticated: d.GetAuthenticated(), Disabled: d.GetDashboardsDisabled(),
		Authored:        cutList(d.GetAuthored(), d.GetAuthoredTotal()),
		ReviewRequested: cutList(d.GetReviewRequested(), d.GetReviewRequestedTotal()),
		Reviewed:        cutList(d.GetReviewed(), d.GetReviewedTotal()),
		RecentlyMerged:  cutList(d.GetRecentlyMerged(), d.GetRecentlyMergedTotal()),
		Stats:           activityOf(d.GetStats()), FetchedAt: timeOf(d.GetFetchedAt()), Error: d.GetLastError(),
		TrackedRepos: append([]string{}, d.GetTrackedSlugs()...),
		ProjectOpen:  projectListOf(d.GetProjectOpen()), ProjectMerged: projectListOf(d.GetProjectMerged()),
		ProjectsFetchedAt: timeOf(d.GetProjectsFetchedAt()), ProjectsError: d.GetProjectsLastError(),
	}
}

func viewerOf(v *v1.GetViewerResponse) pageapi.Viewer {
	return pageapi.Viewer{Account: account(v.GetViewer()), Authenticated: v.GetAuthenticated(), FetchedAt: timeOf(v.GetFetchedAt()), Error: v.GetLastError()}
}

func branchOf(b *v1.GetBranchPullRequestsResponse) pageapi.BranchPullRequests {
	return pageapi.BranchPullRequests{Items: pullRequestsOf(b.GetPullRequests()), FetchedAt: timeOf(b.GetFetchedAt()), Error: b.GetLastError()}
}

func reviewerCandidatesOf(r *v1.ListReviewerCandidatesResponse) pageapi.ReviewerCandidates {
	out := pageapi.ReviewerCandidates{Items: make([]pageapi.ReviewerCandidate, len(r.GetCandidates())), More: r.GetMore()}
	for i, c := range r.GetCandidates() {
		out.Items[i] = pageapi.ReviewerCandidate{
			Reviewer: pageapi.Reviewer{
				Kind: cmpWord(wordOf[pageapi.ReviewerKind](c.GetKind()), "user"), Login: c.GetLogin(), ID: c.GetId(),
				Name: c.GetName(), AvatarURL: c.GetAvatarUrl(),
			},
			Requested: c.GetIsRequested(),
		}
	}
	return out
}

// cmpWord is w, or else the word for the default.
func cmpWord[T ~string](w, otherwise T) T {
	if w == "" {
		return otherwise
	}
	return w
}

func commentOf(c *v1.PullRequestComment) pageapi.PullRequestComment {
	out := pageapi.PullRequestComment{
		ID: c.GetId(), Kind: wordOf[pageapi.PullRequestCommentKind](c.GetKind()), Body: c.GetBody(),
		CreatedAt: timeOf(c.GetCreatedAt()), URL: c.GetUrl(), Path: c.GetPath(),
		ReviewState: wordOf[pageapi.ReviewState](c.GetReviewState()), ReviewID: c.GetReviewId(),
	}
	if c.GetAuthor() != "" {
		out.Author = &pageapi.Person{Login: c.GetAuthor(), AvatarURL: c.GetAuthorAvatarUrl(), Bot: c.GetAuthorIsBot()}
	}
	return out
}

func commentsOf(list []*v1.PullRequestComment, more bool) pageapi.PullRequestComments {
	out := pageapi.PullRequestComments{Items: make([]pageapi.PullRequestComment, len(list)), More: more}
	for i, c := range list {
		out.Items[i] = commentOf(c)
	}
	return out
}

func reviewerOf(r *v1.PullRequestReviewer) pageapi.PullRequestReviewer {
	kind := pageapi.ReviewerKind("user")
	if r.GetIsTeam() {
		kind = "team"
	}
	return pageapi.PullRequestReviewer{
		Reviewer: pageapi.Reviewer{Kind: kind, Login: r.GetLogin(), AvatarURL: r.GetAvatarUrl(), Bot: r.GetIsBot()},
		State:    wordOf[pageapi.ReviewState](r.GetState()), SubmittedAt: timeOf(r.GetSubmittedAt()),
		Requested: r.GetRequested(), Stale: r.GetStale(),
	}
}

func mergeMethodsOf(list []v1.PullRequestMergeMethod) []pageapi.MergeMethod {
	out := []pageapi.MergeMethod{}
	for _, m := range list {
		if w := wordOf[pageapi.MergeMethod](m); w != "" {
			out = append(out, w)
		}
	}
	return out
}

// detailOf is the GitHub store's d as a page gets it. d has the pull request and its checks as
// one thing. After a push all of that is of the commit before, while the rest of the app shows
// the new one: so now, the pull request as everybody else has it, is pullRequest, and of d's
// pull request only what belongs to its commit is taken, under commit.
func detailOf(d *v1.PullRequestDetail, now *v1.PullRequest) pageapi.PullRequestDetail {
	at := d.GetPullRequest()
	out := pageapi.PullRequestDetail{
		PullRequest: pullRequestOf(now),
		Commit: pageapi.PullRequestAtCommit{
			SHA: at.GetHeadSha(), BaseSHA: at.GetBaseSha(), Current: at.GetHeadSha() == now.GetHeadSha(),
			Checks: pageapi.Checks{CheckRollup: rollupOf(at.GetChecks()), Items: checksOf(d.GetChecks()), More: d.GetChecksTruncated()},
			Commits: pageapi.PullRequestCommits{
				Items: make([]pageapi.Commit, len(d.GetCommits())),
				More:  int(d.GetCommitCount()) > len(d.GetCommits()), Total: max(d.GetCommitCount(), int32(len(d.GetCommits()))),
			},
			Additions: at.GetAdditions(), Deletions: at.GetDeletions(), ChangedFiles: at.GetChangedFiles(),
			Mergeable: wordOf[pageapi.Mergeable](at.GetMergeable()), MergeStatus: wordOf[pageapi.MergeStatus](at.GetMergeStateStatus()),
		},
		Body:          d.GetBody(),
		Labels:        pageapi.PullRequestLabels{Items: make([]pageapi.PullRequestLabel, len(d.GetLabels())), More: d.GetLabelsTruncated()},
		Reviewers:     pageapi.PullRequestReviewers{Items: make([]pageapi.PullRequestReviewer, len(d.GetReviewers())), More: d.GetReviewersTruncated()},
		Comments:      commentsOf(d.GetComments(), d.GetCommentsTruncated()),
		ReviewThreads: pageapi.PullRequestReviewThreads{Items: make([]pageapi.PullRequestReviewThread, len(d.GetReviewThreads())), More: d.GetReviewThreadsTruncated()},
		DefaultBranch: d.GetDefaultBranch(),
		Viewer: pageapi.ViewerScope{
			CanUpdate: d.GetViewerCanUpdate(), CanClose: d.GetViewerCanClose(), CanReopen: d.GetViewerCanReopen(),
			Permission: pageapi.RepoPermission(d.GetViewerPermission()),
		},
		Merging: pageapi.Merging{Methods: mergeMethodsOf(d.GetMergeMethodsAllowed()), AutoMerge: pageapi.AutoMerge{
			Allowed: d.GetAutoMergeAllowed(), Enabled: d.GetAutoMergeEnabled(), Method: wordOf[pageapi.MergeMethod](d.GetAutoMergeMethod()),
		}},
		MergedBy: someone(d.GetMergedBy()), MergeCommitSHA: d.GetMergeCommitSha(), ClosedAt: timeOf(d.GetClosedAt()),
		FetchedAt: timeOf(d.GetFetchedAt()), Refreshing: d.GetRefreshing(),
	}
	if !slices.Contains(out.Viewer.Permission.Values(), string(out.Viewer.Permission)) {
		out.Viewer.Permission = ""
	}
	// The store's one error is the fetch's when it served its copy, and else why the checks are
	// cut short: a page of them failed.
	if d.GetFetchFailed() {
		out.Error = d.GetLastError()
	} else {
		out.Commit.Checks.Error = d.GetLastError()
	}
	if out.Commit.Current {
		out.Commit.Checks.MayAppearUntil = command.ChecksMayAppearUntil(out.Commit.Checks, now, time.Now())
	}
	for i, c := range d.GetCommits() {
		out.Commit.Commits.Items[i] = pageapi.Commit{
			SHA: c.GetSha(), Subject: c.GetHeadline(), Author: commitAuthor(pageapi.CommitAuthor{Login: c.GetAuthorLogin(), Name: c.GetAuthorName()}),
			CommittedAt: timeOf(c.GetCommittedAt()),
		}
	}
	for i, l := range d.GetLabels() {
		out.Labels.Items[i] = pageapi.PullRequestLabel{Name: l.GetName(), Color: l.GetColor()}
	}
	for i, r := range d.GetReviewers() {
		out.Reviewers.Items[i] = reviewerOf(r)
	}
	for i, t := range d.GetReviewThreads() {
		out.ReviewThreads.Items[i] = pageapi.PullRequestReviewThread{
			ID: t.GetId(), Path: t.GetPath(), Line: t.GetLine(), Side: wordOf[pageapi.DiffSide](t.GetSide()),
			Resolved: t.GetIsResolved(), Outdated: t.GetIsOutdated(), Comments: commentsOf(t.GetComments(), t.GetCommentsTruncated()),
		}
	}
	return out
}

func repositoryOf(r *v1.GitHubRepository) pageapi.GitHubRepository {
	return pageapi.GitHubRepository{
		Owner: r.GetOwner(), Name: r.GetName(), Description: r.GetDescription(),
		Visibility: wordOf[pageapi.RepoVisibility](r.GetVisibility()), Archived: r.GetIsArchived(), URL: r.GetUrl(), Fork: r.GetIsFork(),
		ClonePath: r.GetClonePath(), ClonePathExists: r.GetClonePathExists(),
	}
}

func repoActivityOf(a *v1.GetRepoActivityResponse) pageapi.RepositoryActivity {
	out := pageapi.RepositoryActivity{
		Repo: a.GetRepoSlug(), Tracked: a.GetTracked(), Stats: activityOf(a.GetStats()),
		RecentlyMerged: pageapi.RecentlyMerged{Items: pullRequestsOf(a.GetRecentlyMerged()), More: a.GetRecentlyMergedTruncated()},
	}
	if b := a.GetDefaultBranch(); b != nil {
		out.DefaultBranch = &pageapi.DefaultBranchStatus{
			Branch: b.GetBranch(), Failing: checksOf(b.GetFailing()), FetchedAt: timeOf(b.GetFetchedAt()), Error: b.GetLastError(),
		}
		if b.GetSha() != "" {
			out.DefaultBranch.Commit = &pageapi.Commit{SHA: b.GetSha(), Subject: b.GetHeadline(), CommittedAt: timeOf(b.GetCommittedAt())}
		}
		if b.GetRollup() != nil {
			r := rollupOf(b.GetRollup())
			out.DefaultBranch.Checks = &r
		}
	}
	return out
}

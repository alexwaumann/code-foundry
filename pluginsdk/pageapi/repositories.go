package pageapi

import "time"

// Repositories of GitHub.
var (
	// RepoActivity is repo.activity.
	RepoActivity = watch[RepoArgs, GetRepoActivityResponse]("repo.activity", AnyPage, "The checks of a repository's default branch, and what the user did in it lately. GitHub is polled for the repositories of the user's projects only: any other has tracked false and only the pull requests merged lately.")
	// RepoGet is repo.get.
	RepoGet = read[RepoArgs, GitHubRepository]("repo.get", AnyPage, "One repository of GitHub, asked for now.")
	// RepoSearch is repo.search.
	RepoSearch = read[RepoSearchArgs, SearchGitHubResponse]("repo.search", AnyPage, "The repositories of GitHub that match best, at most 20. Each call is a search on GitHub.")
)

// RepoArgs name a repository.
type RepoArgs struct {
	Repo string `json:"repo" doc:"owner/name"`
}

// RepoSearchArgs are repo.search's.
type RepoSearchArgs struct {
	Query string `json:"query" doc:"What GitHub's search takes: words, or a qualifier such as org:name."`
}

type GetRepoActivityResponse struct {
	RepoSlug                string               `json:"repoSlug"`
	Tracked                 bool                 `json:"tracked"`
	Stats                   *ActivityStats       `json:"stats,omitempty"`
	DefaultBranch           *DefaultBranchStatus `json:"defaultBranch,omitempty"`
	RecentlyMerged          []PullRequest        `json:"recentlyMerged"`
	RecentlyMergedTruncated bool                 `json:"recentlyMergedTruncated"`
}

// DefaultBranchStatus is the last commit of a default branch and its checks.
type DefaultBranchStatus struct {
	Branch      string       `json:"branch"`
	SHA         string       `json:"sha"`
	Headline    string       `json:"headline"`
	CommittedAt time.Time    `json:"committedAt,omitzero"`
	Rollup      *CheckRollup `json:"rollup,omitempty"`
	Failing     []CheckRun   `json:"failing"`
	FetchedAt   time.Time    `json:"fetchedAt,omitzero"`
	LastError   string       `json:"lastError"`
}

type SearchGitHubResponse struct {
	Repositories []GitHubRepository `json:"repositories"`
}

type GitHubRepository struct {
	Owner       string               `json:"owner"`
	Name        string               `json:"name"`
	Description string               `json:"description"`
	Visibility  RepositoryVisibility `json:"visibility"`
	IsArchived  bool                 `json:"isArchived"`
	URL         string               `json:"url"`
	IsFork      bool                 `json:"isFork"`
	// ClonePath is where the app clones it, and ClonePathExists whether something is there.
	ClonePath       string `json:"clonePath"`
	ClonePathExists bool   `json:"clonePathExists"`
}

type RepositoryVisibility string

func (RepositoryVisibility) Values() []string {
	return prefixed("REPOSITORY_VISIBILITY_", "UNSPECIFIED", "PUBLIC", "PRIVATE", "INTERNAL")
}

package pageapi

import "time"

// Repositories of GitHub.
var (
	// RepoActivity is repo.activity.
	RepoActivity = watch[RepoArgs, RepositoryActivity]("repo.activity", AnyPage, "The checks of a repository's default branch, and what the user did in it lately. GitHub is polled for the repositories of the user's projects only: any other has tracked false and only the pull requests merged lately.")
	// RepoGet is repo.get.
	RepoGet = read[RepoArgs, GitHubRepository]("repo.get", AnyPage, "One repository of GitHub, asked for now.")
	// RepoSearch is repo.search.
	RepoSearch = read[RepoSearchArgs, GitHubRepositories]("repo.search", AnyPage, "The repositories of GitHub that match best, the first 20. Each call is a search on GitHub.")
)

// RepoArgs name a repository.
type RepoArgs struct {
	Repo string `json:"repo" doc:"owner/name"`
}

// RepoSearchArgs are repo.search's.
type RepoSearchArgs struct {
	Query string `json:"query" doc:"What GitHub's search takes: words, or a qualifier such as org:name."`
}

// RepositoryActivity is repo.activity's result.
type RepositoryActivity struct {
	Repo           string               `json:"repo" doc:"owner/name"`
	Tracked        bool                 `json:"tracked" doc:"The repository of one of the user's projects, which GitHub is polled for."`
	Stats          *ActivityStats       `json:"stats,omitempty" doc:"What the user did in it."`
	DefaultBranch  *DefaultBranchStatus `json:"defaultBranch,omitempty" doc:"Left out until a poll has read it."`
	RecentlyMerged RecentlyMerged       `json:"recentlyMerged" doc:"Of the dashboard's pull requests merged lately, those of this repository."`
}

// RecentlyMerged is the pull requests of a repository that were merged lately.
type RecentlyMerged struct {
	Items []PullRequest `json:"items"`
	More  bool          `json:"more" doc:"The dashboard's list, which is of every repository, is cut short, so this one may lack some."`
}

// DefaultBranchStatus is the last commit of a default branch and its checks.
type DefaultBranchStatus struct {
	Branch    string       `json:"branch"`
	Commit    *Commit      `json:"commit,omitempty" doc:"Left out until a poll has read it."`
	Checks    *CheckRollup `json:"checks,omitempty"`
	Failing   []Check      `json:"failing" doc:"The checks that failed."`
	FetchedAt time.Time    `json:"fetchedAt,omitzero"`
	Error     string       `json:"error,omitempty" doc:"Why the last poll of the repository failed: the rest is the last that was known."`
}

// GitHubRepositories is repo.search's result.
type GitHubRepositories struct {
	Items []GitHubRepository `json:"items" doc:"The best matches first, at most 20."`
	More  bool               `json:"more" doc:"More match: search for more words."`
	Total int                `json:"total" doc:"How many match on GitHub."`
}

// GitHubRepository is one repository on GitHub, and where the app has or would have its clone.
type GitHubRepository struct {
	Owner       string         `json:"owner"`
	Name        string         `json:"name"`
	Description string         `json:"description,omitempty"`
	Visibility  RepoVisibility `json:"visibility,omitempty"`
	Archived    bool           `json:"archived"`
	URL         string         `json:"url"`
	Fork        bool           `json:"fork"`
	// ClonePath is where the app clones it, and ClonePathExists whether something is there.
	ClonePath       string `json:"clonePath"`
	ClonePathExists bool   `json:"clonePathExists"`
}

package pageapi

// The results of the switchers thread.goto, file.goto and pr.goto: how many windows showed one, or
// with pick what the user picked there, which opens nothing. A pick names only what the user
// picked, as the daemon has it, and nothing of the list they picked from. Like any result, it
// gives the page no right to name that thing later.

// ThreadGotoResult is thread.goto's result.
type ThreadGotoResult struct {
	Windows int           `json:"windows" doc:"How many of the app's windows showed the switcher. 0: none was open, and nothing was shown; also with pick."`
	Thread  *PickedThread `json:"thread,omitempty" doc:"With pick: the thread that the user picked."`
}

// PickedThread is the thread that the user picked.
type PickedThread struct {
	ID   string `json:"id" doc:"The thread's id."`
	Name string `json:"name" doc:"Its name now."`
}

// PullRequestGotoResult is pr.goto's result.
type PullRequestGotoResult struct {
	Windows     int                `json:"windows" doc:"How many of the app's windows showed the switcher. 0: none was open, and nothing was shown; also with pick."`
	PullRequest *PickedPullRequest `json:"pullRequest,omitempty" doc:"With pick: the pull request that the user picked."`
}

// PickedPullRequest is the pull request that the user picked.
type PickedPullRequest struct {
	Repo   string `json:"repo" doc:"Its repository, owner/name, as GitHub spells it."`
	Number int    `json:"number" doc:"Its number."`
	Title  string `json:"title" doc:"Its title, as the app last read it; empty when the app has not read it yet."`
}

// FileGotoResult is file.goto's result.
type FileGotoResult struct {
	Windows int         `json:"windows" doc:"How many of the app's windows showed the finder. 0: none was open, and nothing was shown; also with pick."`
	File    *PickedFile `json:"file,omitempty" doc:"With pick: the file that the user picked."`
}

// PickedFile is the file that the user picked, in one of the checkouts of the thread of the page
// or the view that asked.
type PickedFile struct {
	Path     string `json:"path" doc:"The file's absolute path."`
	Worktree string `json:"worktree" doc:"The checkout it is in, by its absolute path."`
}

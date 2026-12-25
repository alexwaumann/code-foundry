package pageop

import "github.com/alexwaumann/code-foundry/pluginsdk/pageapi"

// The arguments of the reads and the tabs that diff.get, diff.file and diff.open are made of:
// a checkout's comparison, a side of its file and its Diff tab (git_compare.go, git_file.go,
// diff_show.go), and a pull request's patch, a file at its head and its diff tab (pr_diff.go,
// pr_file.go, pr_navigation.go). diff_get.go and the files beside it hand a call to one of them.

// compareArgs are a checkout's comparison's.
type compareArgs struct {
	pageapi.CheckoutTarget
	Base  *pageapi.DiffSource `json:"base,omitempty"`
	Head  *pageapi.DiffSource `json:"head,omitempty"`
	Paths []string            `json:"paths,omitempty"`
	After string              `json:"after,omitempty"`
}

// gitFileArgs are one side of a checkout's file.
type gitFileArgs struct {
	pageapi.CheckoutTarget
	Source pageapi.DiffSource `json:"source"`
	Path   string             `json:"path"`
	Etag   string             `json:"etag,omitempty"`
}

// diffShowArgs are a checkout's Diff tab's.
type diffShowArgs struct {
	pageapi.CheckoutTarget
	Base   *pageapi.DiffSource `json:"base,omitempty"`
	Head   *pageapi.DiffSource `json:"head,omitempty"`
	Commit string              `json:"commit,omitempty"`
	Path   string              `json:"path,omitempty"`
	lineMark
	Thread pageapi.Thread `json:"thread,omitempty"`
}

// lineMark is the line of its file that a diff tab goes to and marks.
type lineMark struct {
	Line    int              `json:"line,omitempty"`
	EndLine int              `json:"endLine,omitempty"`
	Side    pageapi.DiffSide `json:"side,omitempty"`
}

// prRevision names a pull request at one head commit.
type prRevision struct {
	pageapi.PullRequestTarget
	HeadSHA string `json:"headSha"`
}

// prDiffArgs are a part of a pull request's patch: at head, of exactly those two commits with
// BaseSHA, from Offset of the patch that Etag names.
type prDiffArgs struct {
	prRevision
	BaseSHA string `json:"baseSha,omitempty"`
	Offset  int    `json:"offset,omitempty"`
	Etag    string `json:"etag,omitempty"`
}

// diffPart is a part of a pull request's patch.
type diffPart struct {
	Etag      string
	HeadSHA   string
	BaseSHA   string
	Truncated bool
	Size      int
	Next      int
	// whole is all of the patch, which the files of the pull request's list are read from.
	whole string
	pageapi.FileContents
}

// prFileArgs are a file at a pull request's head.
type prFileArgs struct {
	prRevision
	Path string `json:"path"`
}

// prFileVersion is a file at a pull request's head.
type prFileVersion struct {
	Exists    bool
	Binary    bool
	Truncated bool
	pageapi.FileContents
}

// prDiffShowArgs are a pull request's diff tab's.
type prDiffShowArgs struct {
	pageapi.PullRequestTarget
	Path string `json:"path,omitempty"`
	lineMark
}

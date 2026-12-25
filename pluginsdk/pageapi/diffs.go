package pageapi

// Diffs: what differs between two sides of a checkout, or in a pull request, and one side of one
// file. A page follows diff.get, and asks diff.file for the two sides of the files on screen,
// with the etags from the list. It never shows two versions as one: diff.file answers Changed
// once the side is another one. git.log has the commits between the two sides of a checkout,
// and git.branch.list the names to pick one by.
var (
	// DiffGet is diff.get.
	DiffGet = watch[DiffGetArgs, Differences]("diff.get", AnyPage, "The files that differ between two sides of a checkout or in a pull request, with their counts. Of a pull request also its patch, in parts. Of a checkout, a watch is woken whenever the result could be another one: a file was saved, something was staged, committed or checked out, or a branch, a tag or the base branch moved; while nothing changes it starts no Git command, and one that selects etag alone compares nothing: follow that to read the list again at your own pace. Of a pull request, a watch is woken when its head or its base moves, unless both commits are given, which never change. The contents come from diff.file.")
	// DiffFile is diff.file.
	DiffFile = watch[DiffFileArgs, GitFileVersion]("diff.file", AnyPage, "One side of one file of a checkout, or of a pull request at its head commit: up to 1 MiB of its contents. A side without the file is a result with exists false, not an error. Of a checkout, a watch is woken whenever the side could have changed; give no etag then. A pull request's file is at a commit, which never changes.")
	// DiffOpen is diff.open.
	DiffOpen = navigation[DiffOpenArgs, NavigationResult]("diff.open", AnyPage, changes("layout.get"), "Opens a checkout's diff or a pull request's in a tab of the app, in the viewer that the user has chosen, or shows its tab if it is open. A side or a file you leave out stays as the open tab has it.")
)

// DiffTarget names what differs: a checkout, or a pull request.
type DiffTarget struct {
	Project  string `json:"project,omitempty" doc:"The project's id of the checkout, as project.list gives it."`
	Worktree string `json:"worktree,omitempty" doc:"The checkout's path, as worktree.list gives it, with project. Or a pull request:"`
	Repo     string `json:"repo,omitempty" doc:"owner/name, with number, of a pull request."`
	Number   int32  `json:"number,omitempty" min:"1"`
}

// DiffGetArgs are diff.get's.
type DiffGetArgs struct {
	DiffTarget
	Base  string   `json:"base,omitempty" doc:"The old side: working (the files on disk, with the untracked ones), staged (the index), merge-base (where the checkout's branch left the base branch, worktree.list's status.base; HEAD if no base branch is known), empty (no files at all, for the first commit of a repository), or anything else Git names a commit by: a branch, a tag, a remote's branch such as origin/main, a commit's SHA or HEAD, also followed by ~2 or ^. merge-base if left out. Of a pull request: the full SHA of its base commit, commit.baseSha of pr.get, for the patch of exactly those two commits."`
	Head  string   `json:"head,omitempty" doc:"The new side, as base takes it. working if left out: without both the comparison is everything the branch changed, committed or not. Of a pull request: the full SHA of its head commit. Left out, the head that it has now, and a watch follows it as it moves."`
	Paths []string `json:"paths,omitempty" doc:"Of a checkout: only these files and folders, relative to it. They are names, not patterns. One that file.read refuses is invalid."`
	After string   `json:"after,omitempty" doc:"next of the page before, with the same other arguments. If the result is another one by now, the error is changed: start again without it."`
}

// Differences is diff.get's result: a page of what differs, with what is the same on every page. Of a
// checkout it lists the files, and of a pull request it has a part of the patch.
type Differences struct {
	Base           ResolvedSource `json:"base"`
	Head           ResolvedSource `json:"head"`
	Items          []ComparedFile `json:"items" doc:"The files of a checkout, those with conflicts first, then all the others, each by path, as the app lists them; of a pull request, in the order of its patch. Up to 2000 on a page, and of a pull request fewer when their names are long."`
	More           bool           `json:"more" doc:"More follows on another page."`
	Next           string         `json:"next,omitempty" doc:"Give it to diff.get as after for what follows. Left out on the last page."`
	Totals         CompareTotals  `json:"totals" doc:"Of all pages."`
	SkippedNames   int            `json:"skippedNames" doc:"Files that differ and are in neither items nor totals, since their names are not valid UTF-8."`
	RefusedFiles   int            `json:"refusedFiles" doc:"Files that differ and are in neither items nor totals, since file.read refuses them too: keys, and Code Foundry's own data."`
	UnmatchedPaths []string       `json:"unmatchedPaths" doc:"Those of paths where nothing differs."`
	Etag           string         `json:"etag" doc:"Of a checkout, another one whenever a comparison in it could have another result; of a pull request, the one patch that patch is a part of. Only compare it with an earlier one: what is in it may change. Some changes move it and leave your comparison as it was."`
	Patch          *Patch         `json:"patch,omitempty" doc:"Of a pull request: a part of its patch, as GitHub writes it, from the byte that after names. Once the patch is done and its files are not, the pages after have an empty part. Left out for a checkout."`
}

// Patch is a part of a pull request's patch, up to 1 MiB. The patch is in text, cut between
// characters, so that the parts put together are the patch. A part that is not valid UTF-8, or
// too long as text, has its bytes in contents.
type Patch struct {
	Size      int  `json:"size" doc:"The whole patch's, in bytes."`
	Offset    int  `json:"offset" doc:"The byte that this part begins at."`
	Truncated bool `json:"truncated" doc:"GitHub's patch was too long to be sent whole, so files at its end are missing."`
	FileContents
}

// DiffFileArgs are diff.file's.
type DiffFileArgs struct {
	DiffTarget
	Side string `json:"side" doc:"The side to read, as diff.get takes base and head: for a comparison that is its base or head. To pin a commit, give its SHA. Of a pull request only its head commit, by its full SHA."`
	Path string `json:"path" doc:"Relative to the checkout or the repository. Never inside .git, and a file on disk never outside the checkout, also not through a symlink. What file.read refuses is invalid, on every side."`
	Etag string `json:"etag,omitempty" doc:"Of a checkout: only read the side as it was at this etag, baseEtag or headEtag of diff.get. If the side has another one by now, the error is changed: compare again."`
}

// GitFileVersion is diff.file's result: up to 1 MiB of one side of the file, and nothing of it
// when the side does not have it. Of a symlink the text is its target, and of a repository in
// the checkout the commit that it is at.
type GitFileVersion struct {
	Exists    bool   `json:"exists" doc:"False when the side does not have the file."`
	Etag      string `json:"etag" doc:"Of this side of the file, also when it does not exist. Of a pull request, the head commit."`
	Size      int    `json:"size" doc:"The whole file's, in bytes."`
	Binary    bool   `json:"binary"`
	Submodule bool   `json:"submodule" doc:"The path is a repository inside the checkout, and text says which commit it is at."`
	Truncated bool   `json:"truncated" doc:"Only the beginning of the file is here. Of a file over 32 MiB it can be nothing."`
	FileContents
}

// DiffOpenArgs are diff.open's.
type DiffOpenArgs struct {
	DiffTarget
	Base    string   `json:"base,omitempty" doc:"The old side of a checkout's diff, as diff.get takes it. A tab that opens has merge-base if left out."`
	Head    string   `json:"head,omitempty" doc:"The new side. A tab that opens has working if left out."`
	Path    []string `json:"path,omitempty" doc:"The file to show, relative to the checkout or the repository: one. The whole comparison stays listed, and a file that is not in it is no error."`
	Commit  string   `json:"commit,omitempty" doc:"One commit's changes in a checkout instead of base and head: anything Git names a commit by, compared with its first parent, or with no files for the first commit."`
	Line    int      `json:"line,omitempty" min:"1" doc:"The line of path to go to and mark, counted from 1 in the version that side names. One that the diff does not show, unchanged and folded or outside a pull request's patch, is not marked, and the file opens at its start."`
	EndLine int      `json:"endLine,omitempty" min:"1" doc:"The last line of a range that begins at line."`
	Side    DiffSide `json:"side,omitempty" doc:"The version of the file that line counts in: head, the newer one, if left out."`
	Thread  Thread   `json:"thread,omitempty"`
}

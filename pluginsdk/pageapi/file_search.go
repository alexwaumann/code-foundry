package pageapi

// Finding files in the projects' checkouts: by name, by what is in them and by a path that
// someone wrote. They look where the app's own searches look: at the files Git tracks or would
// track, and the ignored ones that the user includes (the setting files.include_ignored and a
// project's own list), or in a project without Git at all its files. What file.stat refuses is
// not there, and no count and no "more" tells of it.
var (
	// MatchFiles is file.match. Not file.goto, the command Go to File, which lets the user pick.
	MatchFiles = read[FileMatchArgs, FileMatches]("file.match", AnyPage, "The files and folders of some checkouts whose names match a query, best first, as the app's file finder ranks them. Cheap enough to ask at each key press. Without a query it is what is at the top.")
	// MatchText is file.search. Not file.goto --text, the command Search in Files.
	MatchText = read[FileMatchTextArgs, TextMatches]("file.search", AnyPage, "The lines of some checkouts' files that contain a text, file by file. It comes in one answer, after up to 12 seconds in a large checkout: an abort stops the search, so give up on the one before when the user types on.")
	// FileInfer is file.infer.
	FileInfer = read[FileInferArgs, InferredFiles]("file.infer", AnyPage, "The files that a relative path in a text may mean: those whose path is that one or ends in it, and that file.stat calls viewable. Only if the first checkout has none are the others looked in.")
	// FileViewable is file.viewable.
	FileViewable = read[FileViewableArgs, ViewableFiles]("file.viewable", AnyPage, "Whether the app's viewer shows what is at each of some paths, as file.stat's viewable, and whether nothing is there: many at once, for the paths that a text names.")
	// FileDirectories is file.directories.
	FileDirectories = read[DirectoriesArgs, DirectoryMatches]("file.directories", AnyPage, "The folders that complete a path as the user types it, in the home folder only. One that does not exist or cannot be listed has none.")
	// FileIgnored is file.ignored.
	FileIgnored = read[FileIgnoredArgs, IgnoredFiles]("file.ignored", AnyPage, "What Git ignores in a project's main checkout, as the app suggests it for the files that searches include, and what a pattern would include.")
)

// FileMatchArgs are file.match's.
type FileMatchArgs struct {
	Checkouts []string `json:"checkouts" doc:"The paths of the checkouts to look in, as worktree.list gives them, of any projects: 1 to 16. Between equal matches the earlier one is first."`
	Query     string   `json:"query,omitempty" doc:"Up to 8 words, each of which matches letters of the path in their order. With several checkouts the first or the last words may be a project's name."`
	FilesOnly bool     `json:"filesOnly,omitempty" doc:"No folders."`
	Limit     int      `json:"limit,omitempty" min:"1" doc:"At most this many, up to 200. 50 if left out."`
}

// FileMatches is file.match's result.
type FileMatches struct {
	Items          []FileMatch `json:"items"`
	More           bool        `json:"more" doc:"More match than limit."`
	IncludedCapped bool        `json:"includedCapped" doc:"The user includes more than 20000 ignored files, and those past them were not looked at."`
}

// FileMatch is a file or a folder that matches.
type FileMatch struct {
	ProjectID        string `json:"projectId"`
	Checkout         string `json:"checkout" doc:"The checkout's path: the base for path."`
	Path             string `json:"path" doc:"In the checkout."`
	Dir              bool   `json:"dir" doc:"A folder."`
	Ignored          bool   `json:"ignored" doc:"Git ignores it, and the user includes it in searches."`
	PathPositions    []int  `json:"pathPositions" doc:"Which characters of path the query matched, as indices of Array.from(path)."`
	ProjectPositions []int  `json:"projectPositions" doc:"The same for the project's name."`
}

// FileMatchTextArgs are file.search's.
type FileMatchTextArgs struct {
	Checkouts []string `json:"checkouts" doc:"As for file.match. The files of the first one come first."`
	Query     string   `json:"query" doc:"One line of up to 500 characters. Without matchCase an upper-case letter in it makes the case matter."`
	MatchCase bool     `json:"matchCase,omitempty"`
	WholeWord bool     `json:"wholeWord,omitempty"`
	Regex     bool     `json:"regex,omitempty" doc:"query is a regular expression in the syntax of ripgrep, without look-around and back-references."`
	Limit     int      `json:"limit,omitempty" min:"1" doc:"At most this many lines, up to 2000. 500 if left out."`
}

// TextMatches is file.search's result.
type TextMatches struct {
	Items          []TextFileMatch `json:"items" doc:"The files, by checkout, then by path. Binary files are not looked at."`
	More           bool            `json:"more" doc:"The search stopped at the limit, at the size of an answer or at its time, so later files may match too."`
	TimedOut       bool            `json:"timedOut" doc:"It was the time."`
	CaseSensitive  bool            `json:"caseSensitive" doc:"How the query was matched."`
	IncludedCapped bool            `json:"includedCapped" doc:"As for file.match."`
}

// TextFileMatch is a file with matching lines.
type TextFileMatch struct {
	ProjectID string          `json:"projectId"`
	Checkout  string          `json:"checkout"`
	Path      string          `json:"path" doc:"In the checkout."`
	Ignored   bool            `json:"ignored" doc:"As for file.match."`
	Lines     TextLineMatches `json:"lines" doc:"The lines that match."`
}

// TextLineMatches is the first matching lines of a file, up to 50.
type TextLineMatches struct {
	Items []TextLineMatch `json:"items"`
	More  bool            `json:"more" doc:"More lines of the file match."`
	Total *int            `json:"total,omitempty" doc:"How many lines match. Left out when they are more than 999, which are not counted."`
}

// TextLineMatch is a line with a match.
type TextLineMatch struct {
	Line           int         `json:"line" doc:"Counted from 1."`
	Text           string      `json:"text" doc:"Up to 300 characters of the line around its first match."`
	Ranges         []TextRange `json:"ranges"`
	TruncatedStart bool        `json:"truncatedStart" doc:"The line begins before text."`
	TruncatedEnd   bool        `json:"truncatedEnd" doc:"It goes on after it."`
}

// TextRange is a match in a text.
type TextRange struct {
	Start int `json:"start" doc:"An index of Array.from(text), as end."`
	End   int `json:"end" doc:"The first character after it. A regular expression can match nothing at all, and then it is start."`
}

// FileInferArgs are file.infer's.
type FileInferArgs struct {
	Checkouts []string `json:"checkouts" doc:"As for file.match, with the one that the text is about first. If another one is gone, the first is looked in alone, since nobody could tell that a match elsewhere is the only one."`
	Path      string   `json:"path,omitempty" doc:"Relative and plain: main.go or src/main.go, with no ./ and no .. in it."`
	Paths     []string `json:"paths,omitempty" doc:"Up to 64 such paths at once, in place of path and after: a row for each, with no more files than tell one from several."`
	After     string   `json:"after,omitempty" doc:"next of the page before, with the same other arguments. If that page's last file is at another place by now, the error is changed: start again without it."`
}

// InferredFiles is file.infer's result.
type InferredFiles struct {
	Items []InferredFile `json:"items" doc:"Up to 50. Open the only one, and let the user choose between several. Empty with paths."`
	More  bool           `json:"more" doc:"There are more."`
	Next  string         `json:"next,omitempty" doc:"Give it as after for them. Left out on the last page."`
	Rows  []InferredRow  `json:"rows" doc:"With paths: one for each, in their order. Empty without."`
}

// InferredRow is what one of file.infer's paths may mean.
type InferredRow struct {
	Path  string         `json:"path"`
	Items []InferredFile `json:"items" doc:"Up to two: two say that there are several, which path pages through."`
}

// FileViewableArgs are file.viewable's.
type FileViewableArgs struct {
	Paths []string `json:"paths" doc:"1 to 64 paths, absolute or in the home folder with ~."`
}

// ViewableFiles is file.viewable's result.
type ViewableFiles struct {
	Items []ViewableFile `json:"items" doc:"One for each path, in their order."`
}

// ViewableFile is what is at a path, for the app's viewer.
type ViewableFile struct {
	Path     string `json:"path" doc:"As given."`
	Viewable bool   `json:"viewable" doc:"A file that the app's viewer shows, as file.stat's viewable."`
	Missing  bool   `json:"missing" doc:"Nothing is there. False also for a path that cannot be read or that file.stat refuses."`
}

// InferredFile is a file that a path may mean.
type InferredFile struct {
	ProjectID string `json:"projectId"`
	Checkout  string `json:"checkout"`
	Path      string `json:"path" doc:"In the checkout."`
	Ignored   bool   `json:"ignored" doc:"As for file.match."`
}

// DirectoriesArgs are file.directories's.
type DirectoriesArgs struct {
	Prefix string `json:"prefix" doc:"The path as typed, absolute or with ~. After its last slash is the start of a name, in any case. Names that begin with a dot are only there if it does."`
}

// DirectoryMatches is file.directories's result.
type DirectoryMatches struct {
	Items      []DirectoryMatch `json:"items" doc:"By name, up to 200."`
	More       bool             `json:"more" doc:"More folders complete it."`
	Completion string           `json:"completion" doc:"prefix, as far as all of them go on alike."`
}

// DirectoryMatch is a folder that completes a path.
type DirectoryMatch struct {
	Path       string `json:"path" doc:"Absolute."`
	Name       string `json:"name"`
	Git        bool   `json:"git" doc:"A repository or a worktree."`
	Registered bool   `json:"registered" doc:"A checkout of one of the app's projects."`
}

// FileIgnoredArgs are file.ignored's.
type FileIgnoredArgs struct {
	Project string `json:"project" doc:"A Git project's id, as project.list gives it."`
	Text    string `json:"text,omitempty" doc:"What to look for, and the pattern to try."`
	Limit   int    `json:"limit,omitempty" min:"1" doc:"At most this many, up to 100. 20 if left out."`
}

// IgnoredFiles is file.ignored's result.
type IgnoredFiles struct {
	Items           []IgnoredFile `json:"items" doc:"What the pattern includes first, then the best matches."`
	More            bool          `json:"more" doc:"More match than limit."`
	TextFiles       int           `json:"textFiles" doc:"How many files text includes as a pattern."`
	TextFilesCapped bool          `json:"textFilesCapped" doc:"At least that many."`
	TextError       string        `json:"textError,omitempty" doc:"Why text is no valid pattern."`
}

// IgnoredFile is a file that Git ignores, or a folder that it ignores as a whole.
type IgnoredFile struct {
	Path            string `json:"path" doc:"In the main checkout."`
	Dir             bool   `json:"dir" doc:"A folder that Git ignores as a whole."`
	FileCount       int    `json:"fileCount" doc:"How many files the folder has."`
	FileCountCapped bool   `json:"fileCountCapped" doc:"At least that many, or with 0 not counted."`
	Included        bool   `json:"included" doc:"Searches include all of it already."`
	MatchesText     bool   `json:"matchesText" doc:"With text as a pattern they would."`
	PathPositions   []int  `json:"pathPositions" doc:"As for file.match."`
}

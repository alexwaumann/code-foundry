package pageapi

// Finding files in the projects' checkouts: by name, by what is in them and by a path that
// someone wrote. They look where the app's own searches look: at the files Git tracks or would
// track, and the ignored ones that the user includes (the setting files.include_ignored and a
// project's own list), or in a project without Git at all its files. What file.stat refuses is
// not there, and no count and no "more" tells of it.
var (
	// FileSearch is file.search.
	FileSearch = read[FileSearchArgs, FileMatches]("file.search", AnyPage, "The files and folders of some checkouts whose names match a query, best first, as the app's file finder ranks them. Cheap enough to ask at each key press. Without a query it is what is at the top.")
	// FileSearchText is file.search.text.
	FileSearchText = read[TextSearchArgs, TextMatches]("file.search.text", AnyPage, "The lines of some checkouts' files that contain a text, file by file. It comes in one answer, after up to 12 seconds in a large checkout: an abort stops the search, so give up on the one before when the user types on.")
	// FileInfer is file.infer.
	FileInfer = read[FileInferArgs, InferredFiles]("file.infer", AnyPage, "The files that a relative path in a text may mean: those whose path is that one or ends in it, and that file.stat calls viewable. Only if the first checkout has none are the others looked in.")
	// FileDirectories is file.directories.
	FileDirectories = read[DirectoriesArgs, DirectoryMatches]("file.directories", AnyPage, "The folders that complete a path as the user types it, in the home folder only. One that does not exist or cannot be listed has none.")
	// FileIgnored is file.ignored.
	FileIgnored = read[FileIgnoredArgs, IgnoredFiles]("file.ignored", AnyPage, "What Git ignores in a project's main checkout, as the app suggests it for the files that searches include, and what a pattern would include.")
	// CheckoutSkills is checkout.skills.
	CheckoutSkills = read[CheckoutSkillsArgs, CheckoutSkillList]("checkout.skills", AnyPage, "The skills and commands in the .claude folders of some checkouts and of the user: what they offer after a slash beside Claude Code's own and those of plugins.")
)

// FileSearchArgs are file.search's.
type FileSearchArgs struct {
	Checkouts []string `json:"checkouts" doc:"The paths of the checkouts to look in, as git.worktrees gives them, of any projects: 1 to 16. Between equal matches the earlier one is first."`
	Query     string   `json:"query,omitempty" doc:"Up to 8 words, each of which matches letters of the path in their order. With several checkouts the first or the last words may be a project's name."`
	FilesOnly bool     `json:"filesOnly,omitempty" doc:"No folders."`
	Limit     int      `json:"limit,omitempty" min:"1" doc:"At most this many, up to 200. 50 if left out."`
}

// FileMatches is file.search's result.
type FileMatches struct {
	Matches        []FileMatch `json:"matches"`
	Truncated      bool        `json:"truncated" doc:"More match."`
	IncludedCapped bool        `json:"includedCapped" doc:"The user includes more than 20000 ignored files, and those past them were not looked at."`
}

// FileMatch is a file or a folder that matches.
type FileMatch struct {
	ProjectID        string `json:"projectId"`
	Checkout         string `json:"checkout" doc:"The checkout's path: the base for path."`
	Path             string `json:"path" doc:"In the checkout."`
	IsDir            bool   `json:"isDir"`
	Ignored          bool   `json:"ignored" doc:"Git ignores it, and the user includes it in searches."`
	PathPositions    []int  `json:"pathPositions" doc:"Which characters of path the query matched, as indices of Array.from(path)."`
	ProjectPositions []int  `json:"projectPositions" doc:"The same for the project's name."`
}

// TextSearchArgs are file.search.text's.
type TextSearchArgs struct {
	Checkouts []string `json:"checkouts" doc:"As for file.search. The files of the first one come first."`
	Query     string   `json:"query" doc:"One line of up to 500 characters. Without matchCase an upper-case letter in it makes the case matter."`
	MatchCase bool     `json:"matchCase,omitempty"`
	WholeWord bool     `json:"wholeWord,omitempty"`
	Regex     bool     `json:"regex,omitempty" doc:"query is a regular expression in the syntax of ripgrep, without look-around and back-references."`
	Limit     int      `json:"limit,omitempty" min:"1" doc:"At most this many lines, up to 2000. 500 if left out."`
}

// TextMatches is file.search.text's result.
type TextMatches struct {
	Files          []TextFileMatch `json:"files" doc:"By checkout, then by path. Binary files are not looked at."`
	Truncated      bool            `json:"truncated" doc:"The search stopped at the limit, at the size of an answer or at its time, so later files may match too."`
	TimedOut       bool            `json:"timedOut" doc:"It was the time."`
	CaseSensitive  bool            `json:"caseSensitive" doc:"How the query was matched."`
	IncludedCapped bool            `json:"includedCapped" doc:"As for file.search."`
}

// TextFileMatch is a file with matching lines.
type TextFileMatch struct {
	ProjectID       string          `json:"projectId"`
	Checkout        string          `json:"checkout"`
	Path            string          `json:"path" doc:"In the checkout."`
	Ignored         bool            `json:"ignored" doc:"As for file.search."`
	Lines           []TextLineMatch `json:"lines" doc:"The first 50 of them."`
	LineCount       int             `json:"lineCount" doc:"How many lines match, also those that lines leaves out."`
	LineCountCapped bool            `json:"lineCountCapped" doc:"There are more: it counts to 999."`
}

// TextLineMatch is a line with a match.
type TextLineMatch struct {
	Line     int         `json:"line" doc:"Counted from 1."`
	Text     string      `json:"text" doc:"Up to 300 characters of the line around its first match."`
	Ranges   []TextRange `json:"ranges"`
	CutStart bool        `json:"cutStart" doc:"The line begins before text."`
	CutEnd   bool        `json:"cutEnd" doc:"It goes on after it."`
}

// TextRange is a match in a line.
type TextRange struct {
	Start int `json:"start" doc:"An index of Array.from(text), as end."`
	End   int `json:"end" doc:"The first character after it. A regular expression can match nothing at all, and then it is start."`
}

// FileInferArgs are file.infer's.
type FileInferArgs struct {
	Checkouts []string `json:"checkouts" doc:"As for file.search, with the one that the text is about first. If another one is gone, the first is looked in alone, since nobody could tell that a match elsewhere is the only one."`
	Path      string   `json:"path" doc:"Relative and plain: main.go or src/main.go, with no ./ and no .. in it."`
	Offset    int      `json:"offset,omitempty" doc:"How many matches to pass over, to go on after an answer with more."`
}

// InferredFiles is file.infer's result.
type InferredFiles struct {
	Matches []InferredFile `json:"matches" doc:"Up to 50. Open the only one, and let the user choose between several."`
	More    bool           `json:"more"`
}

// InferredFile is a file that a path may mean.
type InferredFile struct {
	ProjectID string `json:"projectId"`
	Checkout  string `json:"checkout"`
	Path      string `json:"path" doc:"In the checkout."`
	Ignored   bool   `json:"ignored" doc:"As for file.search."`
}

// DirectoriesArgs are file.directories's.
type DirectoriesArgs struct {
	Prefix string `json:"prefix" doc:"The path as typed, absolute or with ~. After its last slash is the start of a name, in any case. Names that begin with a dot are only there if it does."`
}

// DirectoryMatches is file.directories's result.
type DirectoryMatches struct {
	Entries    []DirectoryMatch `json:"entries" doc:"By name, up to 200."`
	Completion string           `json:"completion" doc:"prefix, as far as all of them go on alike."`
	Truncated  bool             `json:"truncated"`
}

// DirectoryMatch is a folder that completes a path.
type DirectoryMatch struct {
	Path       string `json:"path" doc:"Absolute."`
	Name       string `json:"name"`
	IsGit      bool   `json:"isGit" doc:"A repository or a worktree."`
	Registered bool   `json:"registered" doc:"A checkout of one of the app's projects."`
}

// FileIgnoredArgs are file.ignored's.
type FileIgnoredArgs struct {
	ProjectID string `json:"projectId" doc:"A Git project's id, as project.list gives it."`
	Text      string `json:"text,omitempty" doc:"What to look for, and the pattern to try."`
	Limit     int    `json:"limit,omitempty" min:"1" doc:"At most this many, up to 100. 20 if left out."`
}

// IgnoredFiles is file.ignored's result.
type IgnoredFiles struct {
	Entries         []IgnoredFile `json:"entries" doc:"What the pattern includes first, then the best matches."`
	Truncated       bool          `json:"truncated"`
	TextFiles       int           `json:"textFiles" doc:"How many files text includes as a pattern."`
	TextFilesCapped bool          `json:"textFilesCapped" doc:"At least that many."`
	TextError       string        `json:"textError,omitempty" doc:"Why text is no valid pattern."`
}

// IgnoredFile is a file that Git ignores, or a folder that it ignores as a whole.
type IgnoredFile struct {
	Path            string `json:"path" doc:"In the main checkout."`
	IsDir           bool   `json:"isDir"`
	FileCount       int    `json:"fileCount" doc:"How many files the folder has."`
	FileCountCapped bool   `json:"fileCountCapped" doc:"At least that many, or with 0 not counted."`
	Included        bool   `json:"included" doc:"Searches include all of it already."`
	MatchesText     bool   `json:"matchesText" doc:"With text as a pattern they would."`
	PathPositions   []int  `json:"pathPositions" doc:"As for file.search."`
}

// CheckoutSkillsArgs are checkout.skills's.
type CheckoutSkillsArgs struct {
	Checkouts []string `json:"checkouts,omitempty" doc:"The paths of checkouts, as git.worktrees gives them, up to 16. One that is gone is passed over."`
	User      bool     `json:"user,omitempty" doc:"Also those in the home folder."`
}

// CheckoutSkillList is checkout.skills's result.
type CheckoutSkillList struct {
	Skills []CheckoutSkill `json:"skills" doc:"By checkout, then the user's, each by name."`
}

// CheckoutSkill is a skill or a command.
type CheckoutSkill struct {
	Name        string `json:"name" doc:"What follows the slash."`
	Description string `json:"description,omitempty"`
	Path        string `json:"path" doc:"Its file, absolute."`
	ProjectID   string `json:"projectId,omitempty" doc:"Left out, as checkout, for the user's own."`
	Checkout    string `json:"checkout,omitempty"`
}

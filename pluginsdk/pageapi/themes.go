package pageapi

// Color themes.
var (
	// ThemeList is theme.list.
	ThemeList = watch[ThemeListArgs, Themes]("theme.list", AnyPage, "The color themes, the app's own and the user's, with their colors, which are in use, and which colors of the user's are hard to read. The app checks one of the user's when its file changes and a window is open; until then its contrast says checked false, and a watch hears when it is checked.")
)

// ThemeListArgs are theme.list's.
type ThemeListArgs struct {
	Theme string `json:"theme,omitempty" doc:"A theme's id, such as github-dark: that one alone. One that does not exist is the error not-found."`
}

// ThemePreference is when the app is dark.
type ThemePreference string

func (ThemePreference) Values() []string { return []string{"system", "dark", "light"} }

// ThemeScheme is what a theme is for.
type ThemeScheme string

func (ThemeScheme) Values() []string { return []string{"dark", "light"} }

// Themes is theme.list's result.
type Themes struct {
	Scheme ThemePreference  `json:"scheme" doc:"What the user chose: system follows the Mac. The scheme on screen is in the page's own theme."`
	Dark   string           `json:"dark" doc:"The id of the theme in use when the app is dark."`
	Light  string           `json:"light"`
	Themes []Theme          `json:"themes" doc:"The user's own first."`
	Dir    string           `json:"dir" doc:"Where the user's themes are."`
	Issues []ThemeFileIssue `json:"issues" doc:"The files there that are no theme, and why."`
}

// ThemeFileIssue is a file that is no theme.
type ThemeFileIssue struct {
	File    string `json:"file"`
	Message string `json:"message"`
}

// Theme is a color theme.
type Theme struct {
	ID        string         `json:"id"`
	Name      string         `json:"name"`
	Scheme    ThemeScheme    `json:"scheme"`
	User      bool           `json:"user,omitempty" doc:"It is one of the user's, not one of the app's."`
	Selected  bool           `json:"selected,omitempty" doc:"The app uses it for its scheme."`
	Pair      string         `json:"pair,omitempty" doc:"The theme that goes with it in the other scheme."`
	From      string         `json:"from,omitempty" doc:"The theme it was copied from."`
	CreatedBy string         `json:"createdByThreadId,omitempty" doc:"The thread that made it."`
	Source    string         `json:"source,omitempty" doc:"Where its colors are from."`
	Base      ThemeBase      `json:"base" doc:"The colors that the rest is made from, as #rrggbb."`
	Overrides []ThemeSlot    `json:"overrides" doc:"The colors that it sets itself, by slot."`
	Path      string         `json:"path,omitempty" doc:"The file of one of the user's."`
	Version   string         `json:"version" doc:"Another one whenever the theme changes."`
	History   []string       `json:"history" doc:"The earlier versions that the app keeps, newest first."`
	Contrast  *ThemeContrast `json:"contrast,omitempty" doc:"Only the user's: which of its colors in this version are hard to read."`
}

// ThemeBase is what a theme has to say.
type ThemeBase struct {
	Canvas    string        `json:"canvas"`
	Surface   string        `json:"surface"`
	Text      string        `json:"text"`
	Accent    string        `json:"accent"`
	Success   string        `json:"success"`
	Warning   string        `json:"warning"`
	Error     string        `json:"error"`
	Info      string        `json:"info"`
	Highlight string        `json:"highlight"`
	Link      string        `json:"link,omitempty"`
	Terminal  ThemeTerminal `json:"terminal"`
}

// ThemeTerminal is the colors of a terminal.
type ThemeTerminal struct {
	Foreground string   `json:"foreground"`
	Cursor     string   `json:"cursor,omitempty"`
	CursorText string   `json:"cursorText,omitempty"`
	Selection  string   `json:"selection,omitempty"`
	Ansi       []string `json:"ansi" doc:"The 16 of them."`
}

// ThemeSlot is a color with its place.
type ThemeSlot struct {
	Slot  string `json:"slot" doc:"The name of the CSS variable, such as --cf-accent."`
	Color string `json:"color" doc:"As #rrggbb or #rrggbbaa."`
}

// ThemeContrast is which colors of one of the user's themes are hard to read.
type ThemeContrast struct {
	Checked bool               `json:"checked" doc:"False until the app has checked this version. issues and stale are then empty and mean nothing."`
	Issues  []ThemeContrastGap `json:"issues" doc:"The pairs of colors that are too close."`
	Stale   []ThemeStaleSlot   `json:"stale" doc:"The overrides whose color would no longer be the one they replaced."`
}

// ThemeContrastGap is two colors that are too close.
type ThemeContrastGap struct {
	Slot     string  `json:"slot"`
	Against  string  `json:"against" doc:"The slot it is drawn on."`
	Label    string  `json:"label" doc:"Both in words."`
	Ratio    float64 `json:"ratio"`
	Required float64 `json:"required" doc:"The least that the ratio should be."`
}

// ThemeStaleSlot is an override that the base has moved away from.
type ThemeStaleSlot struct {
	Slot    string `json:"slot"`
	Pinned  string `json:"pinned" doc:"The color it sets."`
	Basis   string `json:"basis" doc:"What the slot would have been when that was set."`
	Derived string `json:"derived" doc:"What it would be now."`
}

// ThemeSaved is the result of theme.save and theme.restore.
type ThemeSaved struct {
	Theme    Theme `json:"theme" doc:"As theme.list has it now, with the app's check of it."`
	Replaced bool  `json:"replaced" doc:"The id was one of the user's themes already. theme.restore puts back the version it replaced."`
	Applied  bool  `json:"applied,omitempty" doc:"With apply: its scheme uses it now."`
}

// ThemeDeleted is theme.delete's result.
type ThemeDeleted struct {
	ID         string `json:"id,omitempty" doc:"The theme it deleted. Left out with file."`
	File       string `json:"file,omitempty" doc:"With file: the file it deleted, which was no theme."`
	ReplacedBy string `json:"replacedBy,omitempty" doc:"When its scheme used it: the theme that the scheme uses now."`
}

// ThemeOpened is theme.open's result.
type ThemeOpened struct {
	Windows    int    `json:"windows" doc:"The app windows that opened the page. 0: nobody saw anything."`
	Theme      string `json:"theme,omitempty" doc:"The theme the editor opened: one of yours, or the copy of a curated one."`
	CopiedFrom string `json:"copiedFrom,omitempty" doc:"The curated theme it is a copy of, when it was copied now."`
}

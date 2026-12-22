package pageapi

// The user's other apps: their editor, Finder and their browser. Each is the one that the
// app's own buttons and links open, and the page hears that it opened. Only the editor is
// given a file, and nothing runs one.
var (
	// EditorOpen is editor.open.
	EditorOpen = action[EditorOpenArgs, None]("editor.open", AnyPage, changes(), "Opens a file or a folder in the user's editor, or in another that is installed, as the app's own Open in does. Nothing at the path is not-found. What file.stat refuses is invalid, and so is a file in a temp folder.")
	// FileReveal is file.reveal.
	FileReveal = action[FileTarget, None]("file.reveal", AnyPage, changes(), "Shows a file or a folder in Finder, selected in the folder that it is in. Never opens or runs it. Nothing at the path is not-found. What file.stat refuses is invalid, and so is a file in a temp folder.")
	// URLOpen is url.open.
	URLOpen = action[URLOpenArgs, None]("url.open", AnyPage, changes(), "Opens a web address in the user's browser, as a link in a thread does.")
)

// EditorOpenArgs are editor.open's.
type EditorOpenArgs struct {
	FileTarget
	Line int    `json:"line,omitempty" min:"1" doc:"The line to go to, counted from 1, if the editor takes one. Nothing for a folder, and nothing with app."`
	App  string `json:"app,omitempty" doc:"The bundle id of the editor to open it with, as editor.list gives it. No other app is opened. Without one it is the editor that the user has set."`
}

// URLOpenArgs are url.open's.
type URLOpenArgs struct {
	URL string `json:"url" doc:"An absolute http or https address without a user name or a password. Any other is invalid."`
}

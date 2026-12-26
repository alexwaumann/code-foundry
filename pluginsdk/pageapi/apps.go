package pageapi

// The user's other apps: their editor, Finder and their browser. Each is the one that the
// app's own buttons and links open, and the page hears that it opened. Only the editor is
// given a file, and nothing runs one.
var (
	// FileOpenIn is file.open-in.
	FileOpenIn = action[FileOpenInArgs, None]("file.open-in", AnyPage, changes(), "Opens a file or a folder in the user's editor, or in another that is installed, as the app's own Open in does; with app com.apple.finder, shows it in Finder, selected in the folder that it is in, and never opens or runs it. Nothing at the path is not-found. What file.stat refuses is invalid, and so is a file in a temp folder.")
	// URLOpen is url.open.
	URLOpen = action[URLOpenArgs, None]("url.open", AnyPage, changes(), "Opens a web address in the user's browser, as a link in a thread does.")
)

// FileOpenInArgs are file.open-in's.
type FileOpenInArgs struct {
	// Not FileTarget: here the path can be left out, as the command's can, for a checkout's own folder.
	Path string `json:"path,omitempty" doc:"Absolute, or relative to base. A path that is ~ or begins with ~/ is in the home folder. Any other ~ is a plain character. Left out, base itself."`
	Base string `json:"base,omitempty" doc:"The folder a relative path starts from, such as a checkout's, and what opens without a path: absolute, or with ~ as in path. A relative path needs it, since a page has no folder of its own."`
	Line int    `json:"line,omitempty" min:"1" doc:"The line to go to, counted from 1, if the editor takes one. Nothing for a folder, and nothing with app."`
	App  string `json:"app,omitempty" doc:"The bundle id of the editor to open it with, as file.apps gives it, or com.apple.finder to show it in Finder. No other app is opened. Without one it is the editor that the user has set."`
	// A workspace's folder is no checkout, and a page knows the workspace, not where the app keeps it.
	Workspace string `json:"workspace,omitempty" doc:"A workspace's id or name, as workspace.list gives them: its folder, its root or else the one the app keeps for it, is the base, and there is no other. What a path may not name is refused here too. Without a path the folder itself opens, also the one the app keeps, which no page may read: the page names nothing in it."`
}

// Finder is the bundle id of Finder: file.open-in with it shows a file in Finder.
const Finder = "com.apple.finder"

// URLOpenArgs are url.open's.
type URLOpenArgs struct {
	URL string `json:"url" doc:"An absolute http or https address without a user name or a password. Any other is invalid."`
}

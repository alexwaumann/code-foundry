package pageapi

// The editors on this Mac.
var (
	// EditorList is editor.list.
	EditorList = read[EditorListArgs, EditorListResult]("editor.list", AnyPage, "The editors installed on this Mac that the app can open a folder or a file in.")
	// EditorIcon is editor.icon.
	EditorIcon = read[EditorIconArgs, AppIcon]("editor.icon", AnyPage, "The icon of one of them, or of Finder. An editor whose icon cannot be read is not-found.")
)

// EditorListArgs are editor.list's.
type EditorListArgs struct {
	Refresh bool `json:"refresh,omitempty" doc:"Looks again, for one that was installed since the app last looked. Only when the user asks for it."`
}

// EditorListResult is editor.list's result.
type EditorListResult struct {
	Editors []EditorApp `json:"editors"`
}

// EditorApp is an installed editor.
type EditorApp struct {
	Name     string `json:"name" doc:"Such as VS Code."`
	BundleID string `json:"bundleId" doc:"What macOS knows it by, such as com.microsoft.VSCode."`
	Path     string `json:"path" doc:"Where the app is."`
}

// EditorIconArgs are editor.icon's.
type EditorIconArgs struct {
	Bundle string `json:"bundle" doc:"The app's bundle id, as editor.list gives it, or com.apple.finder."`
}

// AppIcon is editor.icon's result.
type AppIcon struct {
	MIME     string `json:"mime" doc:"image/png."`
	Contents []byte `json:"contents" doc:"Base64 bytes, 64 by 64 pixels."`
}

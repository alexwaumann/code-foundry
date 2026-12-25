package pageapi

// The editors on this Mac, and Finder.
var (
	// FileApps is file.apps.
	FileApps = read[FileAppsArgs, FileAppsResult]("file.apps", AnyPage, "The editors installed on this Mac, which file.open-in can open a file or a folder in, and Finder last, with their icons.")
)

// FileAppsArgs are file.apps'.
type FileAppsArgs struct {
	Refresh bool `json:"refresh,omitempty" doc:"Looks again, for one that was installed since the app last looked. Only when the user asks for it."`
}

// FileAppsResult is file.apps' result.
type FileAppsResult struct {
	Items []EditorApp `json:"items"`
}

// EditorApp is an installed editor, or Finder.
type EditorApp struct {
	Name     string   `json:"name" doc:"Such as VS Code."`
	BundleID string   `json:"bundleId" doc:"What macOS knows it by, such as com.microsoft.VSCode, and com.apple.finder for Finder."`
	Path     string   `json:"path" doc:"Where the app is."`
	Icon     *AppIcon `json:"icon,omitempty" doc:"Left out where it cannot be read."`
}

// AppIcon is the icon of an app.
type AppIcon struct {
	MIME     string `json:"mime" doc:"image/png."`
	Contents []byte `json:"contents" doc:"Base64 bytes, 64 by 64 pixels."`
}

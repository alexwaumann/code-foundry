package pageapi

// A plugin's own tabs. Its page's own shells are terminal.new and terminal.list with a key.
var (
	// PluginOpen is plugin.open.
	PluginOpen = navigation[PluginOpenArgs, NavigationResult]("plugin.open", InstalledPlugin, changes("layout.get"), "Opens another view of this plugin, for an item or a pull request if it has that scope.")
)

// PluginOpenArgs are plugin.open's: the view, and an item, or a repository and a number, or
// neither.
type PluginOpenArgs struct {
	View   string `json:"view"`
	Repo   string `json:"repo,omitempty"`
	Number int32  `json:"number,omitempty"`
	Item   string `json:"item,omitempty"`
}

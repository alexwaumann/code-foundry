package pageapi

// A plugin's own tabs. Its page's own shells are terminal.new and terminal.list with a key.
var (
	// PluginOpen is plugin.open.
	PluginOpen = navigation[PluginOpenArgs, NavigationResult]("plugin.open", AnyPage, changes("layout.get"), "Opens a view of a plugin, for an item or a pull request if it has that scope: another of its own from a plugin's page, the one named from an HTML page.")
)

// PluginOpenArgs are plugin.open's: the view, and an item, or a repository and a number, or
// neither.
type PluginOpenArgs struct {
	// Plugin is whose view it is. An HTML page names it; a plugin's page opens only its own, and
	// leaves it out.
	Plugin string `json:"plugin,omitempty"`
	View   string `json:"view"`
	Repo   string `json:"repo,omitempty"`
	Number int32  `json:"number,omitempty"`
	Item   string `json:"item,omitempty"`
}

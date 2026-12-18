package pageapi

// A plugin's own tabs and companion terminals.
var (
	// SurfaceOpen is surface.open.
	SurfaceOpen = navigation[SurfaceOpenArgs, NavigationResult]("surface.open", InstalledPlugin, changes(), "Opens another surface of this plugin, for an item or a pull request if it has that scope.")

	// CompanionStatus is companion.status.
	CompanionStatus = read[CompanionArgs, CompanionState]("companion.status", InstalledPlugin, "Whether the task's companion terminal is open.")

	_ = action[CompanionArgs, None]("companion.open", InstalledPlugin, changes("terminal.get", "terminal.list"), "Opens the task's companion terminal, or focuses it.")
	_ = action[CompanionArgs, None]("companion.focus", InstalledPlugin, changes(), "Focuses the task's companion terminal if it is open.")
	_ = action[CompanionArgs, None]("companion.detach", InstalledPlugin, changes("terminal.get", "terminal.list"), "Lets go of the task's companion terminal and keeps it open.")
)

// SurfaceOpenArgs are surface.open's: an item, or a repository and a number, or neither.
type SurfaceOpenArgs struct {
	Surface string `json:"surface"`
	Repo    string `json:"repo,omitempty"`
	Number  int32  `json:"number,omitempty"`
	Item    string `json:"item,omitempty"`
}

// CompanionArgs name a companion terminal by the plugin's own task key.
type CompanionArgs struct {
	Task string `json:"task"`
}

// CompanionPlace is where a companion terminal is.
type CompanionPlace string

func (CompanionPlace) Values() []string { return []string{"missing", "open", "hidden"} }

// CompanionState is companion.status's result.
type CompanionState struct {
	State    CompanionPlace `json:"state"`
	Retained bool           `json:"retained"`
}

package pageapi

// A plugin's pick, picker.show: the rows it offers in the app's palette, and which one the user
// picked. Like any result, the pick gives the plugin no right to anything: what it does with it
// still asks what it asks.

// PickerItem is one row of a pick, in the order given: the rows of a group stay together, under
// its name, in the order their groups first come.
type PickerItem struct {
	ID       string `json:"id" doc:"What the answer says when the user picks it: 1 to 128 characters, each id once."`
	Name     string `json:"name" doc:"What the row says: one line of at most 120 characters, which the search matches first."`
	Icon     string `json:"icon,omitempty" doc:"A lucide icon by its kebab name, as a command's icon (\"git-branch\"); a name it lacks draws a circle."`
	Detail   string `json:"detail,omitempty" doc:"Muted text at the right of the row: one line of at most 120 characters, which the search matches too."`
	Group    string `json:"group,omitempty" doc:"The heading the row goes under: one line of at most 60 characters. Rows without one come first, with no heading."`
	Disabled string `json:"disabled,omitempty" doc:"Why the row cannot be picked now: one line of at most 80 characters, said at the right of the greyed row."`
}

// PickerShowResult is picker.show's result: the row that the user picked, or that they closed
// the palette.
type PickerShowResult struct {
	Item   string `json:"item,omitempty" doc:"The id of the row that the user picked."`
	Closed bool   `json:"closed,omitempty" doc:"The user closed the palette without picking a row."`
}

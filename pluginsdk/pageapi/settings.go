package pageapi

import (
	"encoding/json"
	"time"
)

// The user's settings.
var (
	// SettingsGet is settings.get.
	SettingsGet = watch[SettingsArgs, SettingValues]("settings.get", AnyPage, "The settings as they apply, defaults included: those named in keys, or all. A watch with keys hears only when one of those changed.")
	// SettingsFile is settings.file.
	SettingsFile = watch[None, SettingsFileState]("settings.file", AnyPage, "The settings file: where it is, what in it could not be used, and which settings wait for a restart. revision moves with every setting, so select the others in a watch that stays open.")
	// SettingsSchema is settings.schema.
	SettingsSchema = watch[SettingsArgs, SettingSchema]("settings.schema", AnyPage, "What each setting is: its title, type, default and allowed values, and where the settings page shows it. It changes when a plugin's commands or the user's themes come or go.")
	// BackdropList is backdrop.list.
	BackdropList = watch[None, Backdrops]("backdrop.list", AnyPage, "The pictures the user added as backdrops. The setting appearance.backdrop_file names the one in use.")
	// BackdropRead is backdrop.read.
	BackdropRead = readFixed[BackdropReadArgs, BackdropPart]("backdrop.read", AnyPage, "One of those pictures, up to 1 MiB at a time.")
)

// SettingsArgs name settings.
type SettingsArgs struct {
	Keys []string `json:"keys,omitempty" doc:"Such as appearance.theme. Every setting if left out. One that does not exist is the error not-found."`
}

// SettingValues is settings.get's result.
type SettingValues struct {
	Items []SettingValue `json:"items" doc:"By key."`
}

// SettingValue is one setting as it applies.
type SettingValue struct {
	Key    string      `json:"key"`
	Value  SettingData `json:"value,omitempty" doc:"As the setting's type says. A text can be \"\". Left out if hidden."`
	Hidden bool        `json:"hidden,omitempty" doc:"It holds a password, a token or a key, which no read gives. set says whether there is one."`
	Set    bool        `json:"set,omitempty" doc:"Only with hidden: it has a value."`
}

// SettingData is a value of a setting, and the setting's type says which: int a number, bool a
// boolean, list a list of strings, and every other type a string.
type SettingData json.RawMessage

// MarshalJSON writes the value as it is.
func (d SettingData) MarshalJSON() ([]byte, error) { return json.RawMessage(d).MarshalJSON() }

// UnmarshalJSON keeps the value as it is, for the type that the caller expects:
// json.Unmarshal(value, &number).
func (d *SettingData) UnmarshalJSON(data []byte) error {
	return (*json.RawMessage)(d).UnmarshalJSON(data)
}

// SettingsFileState is settings.file's result.
type SettingsFileState struct {
	Path           string         `json:"path"`
	Revision       int            `json:"revision" doc:"Grows with every change of a setting while the app runs."`
	LoadError      string         `json:"loadError,omitempty" doc:"Why the file could not be read. The last settings that could be stay in effect."`
	Issues         []SettingIssue `json:"issues" doc:"What in the file is not used: values that are not allowed and keys that nothing knows."`
	RestartPending []string       `json:"restartPending" doc:"The keys of settings that changed and apply only once the app's daemon restarts."`
}

// SettingIssue is why one line of the settings file is not used.
type SettingIssue struct {
	Key     string `json:"key"`
	Message string `json:"message"`
}

// SettingSchema is settings.schema's result.
type SettingSchema struct {
	Groups []SettingGroup `json:"groups" doc:"The tables of the settings file."`
	Fields []SettingField `json:"fields" doc:"The settings, in the order of the settings page."`
	Pages  []SettingPage  `json:"pages" doc:"The settings page's own pages."`
}

// SettingGroup is a table of the settings file.
type SettingGroup struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Description string `json:"description,omitempty"`
}

// SettingPage is one page of the settings page.
type SettingPage struct {
	ID          string           `json:"id"`
	Title       string           `json:"title"`
	Description string           `json:"description,omitempty"`
	Sections    []SettingSection `json:"sections"`
}

// SettingSection is a part of one of those.
type SettingSection struct {
	ID          string `json:"id"`
	Title       string `json:"title,omitempty"`
	Description string `json:"description,omitempty"`
}

// SettingType is what a setting's value is.
type SettingType string

func (SettingType) Values() []string {
	return []string{"string", "int", "bool", "enum", "path", "keybinding", "list"}
}

// SettingField is one setting.
type SettingField struct {
	Key             string          `json:"key"`
	Title           string          `json:"title"`
	Description     string          `json:"description,omitempty"`
	Group           string          `json:"group" doc:"The id of its group."`
	Type            SettingType     `json:"type"`
	DefaultValue    SettingData     `json:"defaultValue" doc:"As value of settings.get. A text can be \"\"."`
	Options         []SettingOption `json:"options" doc:"The values of an enum. The empty one means no preference."`
	Min             *int32          `json:"min,omitempty" doc:"The least a number may be. Left out if there is no such bound."`
	Max             *int32          `json:"max,omitempty" doc:"The most. Left out as min is."`
	Unit            string          `json:"unit,omitempty"`
	Placeholder     string          `json:"placeholder,omitempty"`
	RestartRequired bool            `json:"restartRequired,omitempty" doc:"A change applies once the app's daemon restarts."`
	UserOnly        bool            `json:"userOnly,omitempty" doc:"Only the user changes it, in the settings page."`
	Hidden          bool            `json:"hidden,omitempty" doc:"It holds a password, a token or a key, so settings.get says only whether it is set."`
	Page            string          `json:"page" doc:"The id of the page that shows it."`
	Section         string          `json:"section" doc:"The id of its section there."`
	Row             string          `json:"row,omitempty" doc:"Settings of a section with the same row stand side by side."`
	DependsOn       string          `json:"dependsOn,omitempty" doc:"The key of the setting that turns this one on."`
	DependsOnValue  SettingData     `json:"dependsOnValue,omitempty" doc:"What that one has to be: true for a switch. There whenever dependsOn is."`
	Replaced        []SettingOption `json:"replaced" doc:"Values it no longer takes. replacement is what each reads as now."`
}

// SettingOption is a value that a setting can have, or could.
type SettingOption struct {
	Value       SettingData `json:"value" doc:"Can be \"\"."`
	Label       string      `json:"label,omitempty" doc:"Its name in the app, if that is not the value."`
	Description string      `json:"description,omitempty"`
	Example     string      `json:"example,omitempty"`
	Replacement SettingData `json:"replacement,omitempty"`
}

// Backdrops is backdrop.list's result.
type Backdrops struct {
	Items []Backdrop `json:"items" doc:"Oldest first."`
}

// Backdrop is a picture the user added.
type Backdrop struct {
	Name    string    `json:"name" doc:"Its file's name, made from the contents. backdrop.read takes it."`
	Size    int       `json:"size" doc:"In bytes."`
	Width   int32     `json:"width,omitempty" doc:"In pixels. Left out if the file does not say, and so is height."`
	Height  int32     `json:"height,omitempty"`
	AddedAt time.Time `json:"addedAt,omitzero"`
}

// BackdropReadArgs are backdrop.read's.
type BackdropReadArgs struct {
	Name   string `json:"name"`
	Offset int32  `json:"offset,omitempty" min:"0" doc:"The byte to begin at: the next of the part before."`
}

// BackdropPart is backdrop.read's result: a part of a picture, always in contents. A picture
// never changes, since its name is made from its contents, so it has no etag.
type BackdropPart struct {
	Size int32 `json:"size" doc:"Of the whole picture, in bytes."`
	Next int32 `json:"next,omitempty" doc:"The offset of the next part. Left out in the last one."`
	FileContents
}

package pageapi

import "time"

// pluginCommand is the longest that one run of a plugin's command takes (pluginsdk.CommandSpec's
// TimeoutSeconds, which is at most 600).
const pluginCommand = 10 * time.Minute

// What the app can be asked to do or tell, by name: every action and read, the plugins' among
// them, as the command line, a thread, a page and a plugin call them.
var (
	// CommandList is command.list.
	CommandList = watch[CommandListArgs, Commands]("command.list", AnyPage, "The app's actions and reads, also the plugins', each by name with its title; with command, one of them in full: its arguments, the fields of its result and who may call it. With menu, the plugins' commands that the app's menu of a thread or of a pull request offers for it, as the menu does under Plugins: plugin.menu.run runs one there. A page and a plugin are given only what they may call.")
	// PluginMenuRun is plugin.menu.run.
	PluginMenuRun = action[PluginMenuRunArgs, None]("plugin.menu.run", AnyPage, changes(), "Run one of the commands that command.list with menu offers for a thread or a pull request, as the app's menu does: with that thread or pull request in its argument and as its context. It is refused when the menu does not offer it there now, and asks the user what the command asks. The message is the command's.", takes(pluginCommand+CallTime))
)

// CommandListArgs are command.list's.
type CommandListArgs struct {
	Command string      `json:"command,omitempty" doc:"Only this one, in full. One that there is not, or that the caller may not call, is an error: unavailable, with what to do, for one of a plugin that is installed but does not run."`
	Kind    CommandKind `json:"kind,omitempty" doc:"Only actions, or only reads."`
	Menu    PluginMenu  `json:"menu,omitempty" doc:"Only what this menu offers: the plugins' commands for its thread, or for its pull request."`
	Thread  string      `json:"thread,omitempty" doc:"With menu thread: the thread's id."`
	Repo    string      `json:"repo,omitempty" doc:"With menu pr: owner/name of the pull request, with number."`
	Number  *int32      `json:"number,omitempty" min:"1"`
	All     bool        `json:"all,omitempty" doc:"Also those that only the app's window, the user or Ember may call, each marked by internal. A page and a plugin are not given them."`
}

// PluginMenuRunArgs are plugin.menu.run's: the command, and the thread or the pull request whose
// menu it is.
type PluginMenuRunArgs struct {
	Command string `json:"command" doc:"Its whole name, as command.list gives it: plugin.<plugin>.<command>."`
	Thread  string `json:"thread,omitempty" doc:"The thread's id. Not with repo."`
	Repo    string `json:"repo,omitempty" doc:"owner/name of the pull request, with number."`
	Number  *int32 `json:"number,omitempty" min:"1"`
}

// CommandKind is whether a command changes something.
type CommandKind string

func (CommandKind) Values() []string { return []string{"action", "read"} }

// CommandOwner is who alone may call a command that is the app's own part.
type CommandOwner string

func (CommandOwner) Values() []string { return []string{"window", "user", "ember", "search", "undo"} }

// Commands is command.list's result.
type Commands struct {
	Items []Command `json:"items" doc:"By name; with menu, by plugin as the menu has them."`
}

// Command is an action or a read of the app's.
type Command struct {
	Name     string       `json:"name"`
	Title    string       `json:"title"`
	Kind     CommandKind  `json:"kind"`
	Category string       `json:"category" doc:"Where the palette and help put it: a part of the app, or a plugin's display name."`
	Watch    bool         `json:"watch,omitempty" doc:"A read whose changes can be followed: a page's watch, and --watch on the command line."`
	Confirm  bool         `json:"confirm,omitempty" doc:"It asks whoever runs it before it runs, as before something is deleted."`
	Asks     bool         `json:"asks,omitempty" doc:"It can wait for the user's yes when a thread or a page calls it."`
	Dialog   bool         `json:"dialog,omitempty" doc:"It has a dialog in the app, which a call with ask opens with what the call gives filled in, and whose answer is the call's."`
	Pick     bool         `json:"pick,omitempty" doc:"It has a picker in the app, which a call with pick opens, and whose answer is what the user picked."`
	Internal CommandOwner `json:"internal,omitempty" doc:"Who alone may call it: window, the app's window; user, the user, in the window or a terminal of theirs; ember, Ember and the user; search, an agent search's own run; undo, undo run alone, as the way back of a change. Left out for what everybody may call. Given with all, or with command."`
	// With command.
	Description string            `json:"description,omitempty" doc:"With command."`
	Args        []CommandArgument `json:"args" doc:"With command: what it takes, in the order of the command line. Empty without."`
	Result      []string          `json:"result" doc:"With command: the fields of what it gives, as select names them. Empty without, and for a command that gives nothing."`
	// With menu.
	Plugin      string `json:"plugin,omitempty" doc:"With menu: the plugin whose command it is."`
	Arg         string `json:"arg,omitempty" doc:"With menu: its argument that takes the thread's id or the pull request (owner/name#123)."`
	Unavailable string `json:"unavailable,omitempty" doc:"With menu: why it cannot run yet, while its condition waits on what is not known yet, such as a pull request's checks."`
}

// CommandArgType is what an argument takes.
type CommandArgType string

func (CommandArgType) Values() []string {
	return []string{"string", "path", "int", "bool", "enum", "json"}
}

// CommandArgument is an argument of a command.
type CommandArgument struct {
	Name        string         `json:"name"`
	Type        CommandArgType `json:"type" doc:"path: absolute, or on the command line relative to where it runs. json: a value written as JSON."`
	Description string         `json:"description,omitempty"`
	Required    bool           `json:"required,omitempty"`
	Positional  bool           `json:"positional,omitempty" doc:"On the command line it can be a word without its flag."`
	Repeatable  bool           `json:"repeatable,omitempty" doc:"It can be given more than once."`
	Values      []string       `json:"values" doc:"Of an enum. Empty for the other types."`
	Default     string         `json:"default,omitempty"`
	CommandLine bool           `json:"commandLine,omitempty" doc:"Only on the command line: a page and a plugin do not give it."`
}

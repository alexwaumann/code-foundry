package pageapi

import "time"

// Terminals.
var (
	// TerminalList is terminal.list.
	TerminalList = watch[TerminalListArgs, TerminalListResult]("terminal.list", AnyPage, "The app's terminals, oldest first: shells, actions, plugins' and skills' own, also those that have exited and are still shown. The command that runs in a shell is not among what it tells, since its arguments can hold a secret. With terminal, that one: an unknown one is an error. With key, the shell that the plugin's page opened by it, or none: that is read, not followed.")
	// TerminalText is terminal.text.
	TerminalText = watch[TerminalTextArgs, TerminalRows]("terminal.text", AnyPage, "What a terminal shows, as plain text: its screen, or more rows of what scrolled off it, 4,000 characters at most. A watch has it at most about ten times a second. Reading and watching leave the terminal as it is: neither resizes it, wakes it or keeps it open.")
	// TerminalNew is terminal.new.
	TerminalNew = action[TerminalNewArgs, *Terminal]("terminal.new", AnyPage, changes("layout.get", "terminal.list", "terminal.text", "worktree.list"), "Starts the user's shell in a new terminal and takes them to its tab. It belongs to the thread, or without one to the checkout that cwd is in; with workspace it starts in that workspace's folder; with noThread it belongs to nobody, in the home folder. A plugin's page types nothing into it: a command that the user is to run goes in their composer (composer.stage) or on their clipboard. With key, a plugin's page gets its own shell for that key: the one it opened before, where the user left it, else a new one beside the page.")
	// TerminalOpen is terminal.open.
	TerminalOpen = navigation[TerminalOpenArgs, NavigationResult]("terminal.open", AnyPage, changes("layout.get"), "Opens a terminal's tab, or shows the one it has. A thread's quick terminal opens under its thread.")
)

// TerminalListArgs narrow terminal.list.
type TerminalListArgs struct {
	Terminal string `json:"terminal,omitempty" doc:"Only this terminal, by its id."`
	Key      string `json:"key,omitempty" doc:"A plugin's page: only the shell that it opened with terminal.new by this key, if that is open. Read once, not followed."`
	Thread   string `json:"thread,omitempty" doc:"Only the terminals of this thread."`
	Plugin   string `json:"plugin,omitempty" doc:"Only the terminals that this plugin owns."`
}

// TerminalListResult is terminal.list's result.
type TerminalListResult struct {
	Items []Terminal `json:"items"`
}

// TerminalTarget names one terminal.
type TerminalTarget struct {
	Terminal string `json:"terminal" doc:"The terminal's id, as terminal.list gives it."`
}

// TerminalOpenArgs are terminal.open's.
type TerminalOpenArgs struct {
	Terminal string `json:"terminal" doc:"The terminal's id, as terminal.list gives it."`
	Focus    *bool  `json:"focus,omitempty" doc:"false: open its tab and leave the user where they are. If left out, they are taken there if they clicked."`
}

// TerminalNewArgs are terminal.new's. A page of a thread or of a checkout needs none of them.
type TerminalNewArgs struct {
	Key      string `json:"key,omitempty" doc:"A plugin's page only: its own name for the shell, 1 to 64 letters, digits, dots, underscores or hyphens. The page's thread owns the shell, or nobody on a page of no thread. Nothing else is given with it."`
	Thread   string `json:"thread,omitempty" doc:"The id of the thread that it belongs to. A plugin's page in a thread's tab may leave it out, and it is then the tab's thread. Any other page names one, or a cwd."`
	NoThread bool   `json:"noThread,omitempty" doc:"It belongs to nobody and starts in the home folder."`
	Cwd      string `json:"cwd,omitempty" doc:"The folder it starts in, an absolute path. The thread's checkout if left out. Without a thread it has to be in a checkout of one of the user's projects."`
	// A workspace's folder is in no checkout, so cwd cannot name it without a thread.
	Workspace string `json:"workspace,omitempty" doc:"A workspace's id or name, as workspace.list gives them: it starts in the workspace's folder. Without a thread it belongs to the main checkout of the workspace's first registered project, and goes with that. Not with cwd or noThread."`
	Run       string `json:"run,omitempty" doc:"A command line that is typed into the shell once it has printed its prompt, then Return. The shell stays open after it. Only an HTML page may give it. A plugin runs a command with its own program."`
	Focus     *bool  `json:"focus,omitempty" doc:"false: open its tab and leave the user where they are. If left out, they are taken there if they clicked."`
}

// Terminal is a terminal and what it belongs to.
type Terminal struct {
	ID        string        `json:"id"`
	Title     string        `json:"title,omitempty" doc:"The window title that the program in it set. Some change it many times a second."`
	Name      string        `json:"name,omitempty" doc:"What it was named when it was made: the action's name, the skill's setup or a plugin's title for it. A shell has none."`
	Argv      []string      `json:"argv" doc:"The program it was started with, and its arguments. For a shell this never says what was typed there."`
	Cwd       string        `json:"cwd" doc:"The folder it started in."`
	LiveCwd   string        `json:"liveCwd" doc:"The folder that its program is in now."`
	Cols      int           `json:"cols"`
	Rows      int           `json:"rows"`
	State     TerminalState `json:"state"`
	ExitCode  *int          `json:"exitCode,omitempty" doc:"Once it has exited. 128 and the signal's number for one that a signal ended."`
	StartedAt time.Time     `json:"startedAt,omitzero"`
	EndedAt   time.Time     `json:"endedAt,omitzero" doc:"When its program exited."`
	AltScreen bool          `json:"altScreen" doc:"The program fills the screen, as an editor or a pager does, so nothing scrolls off it."`
	Busy      bool          `json:"busy" doc:"A command runs in its shell. False at the prompt."`

	Kind         TerminalKind    `json:"kind" doc:"What it was made for. setup is a skill's setup script, command one that a thread asked for and the user allowed, and other is anything made without a kind."`
	ThreadID     string          `json:"threadId,omitempty" doc:"The thread it belongs to."`
	ProjectID    string          `json:"projectId,omitempty" doc:"The project whose checkout it belongs to."`
	WorktreePath string          `json:"worktreePath,omitempty" doc:"That checkout, or the folder of a thread without a project."`
	ActionID     string          `json:"actionId,omitempty"`
	ActionRunID  string          `json:"actionRunId,omitempty" doc:"The run that it shows, for action.runs."`
	Plugin       string          `json:"plugin,omitempty" doc:"The name of the plugin that has it."`
	Skill        string          `json:"skill,omitempty"`
	Quick        bool            `json:"quick" doc:"It is the one under its thread's conversation, not a tab."`
	Replaces     string          `json:"replaces,omitempty" doc:"The id of the terminal that it was opened in place of."`
	Labels       []TerminalLabel `json:"labels" doc:"All that it was labelled with when it was made, by name. The fields from kind to replaces are read from here, so use those. One made through the API may have others."`
}

// TerminalLabel is a label of a terminal.
type TerminalLabel struct {
	Name  string `json:"name"`
	Value string `json:"value" doc:"Can be \"\"."`
}

// TerminalState is whether a terminal's program runs.
type TerminalState string

func (TerminalState) Values() []string { return []string{"running", "exited"} }

// TerminalKind is what a terminal was made for.
type TerminalKind string

// TerminalOther is the kind of a terminal that was made without one.
const TerminalOther TerminalKind = "other"

func (TerminalKind) Values() []string {
	return []string{"shell", "action", "setup", "command", "plugin", string(TerminalOther)}
}

// TerminalTextArgs are terminal.text's.
type TerminalTextArgs struct {
	TerminalTarget
	Rows   int  `json:"rows,omitempty" min:"1" doc:"The newest rows, this many. As many as its screen has if left out, and never more than 5000, nor more than 4,000 characters hold: before reads the rows above them."`
	Before int  `json:"before,omitempty" min:"1" doc:"before of a part: the rows before it. Without it you get the newest."`
	Unwrap bool `json:"unwrap,omitempty" doc:"Joins the rows of a line that was too long for the terminal, so that a path or a message is in one piece."`
}

// TerminalRows is terminal.text's result.
type TerminalRows struct {
	Text   string `json:"text" doc:"A line for each row, without colors, the spaces after its end and the empty rows at the bottom. The program can have printed a secret here. It can be \"\". One row longer than 4,000 characters keeps its end, after \"…\"."`
	Start  int    `json:"start" doc:"The first row that text is of, from 0 for the oldest that the terminal keeps."`
	End    int    `json:"end" doc:"The row after the last one."`
	Before int    `json:"before,omitempty" doc:"There are rows above these: give it as before to read them. Left out when there are none."`
	Total  int    `json:"total" doc:"How many rows it keeps, its screen among them. Rows get other numbers when old ones are dropped, the terminal is cleared or it gets another width."`
}

// QuickTerminal is terminal.quick's JSON.
type QuickTerminal struct {
	// Revision is the layout commit's (the window waits for it before it moves the keyboard).
	Revision   int    `json:"revision" doc:"The layout's revision once the change is in it."`
	ThreadID   string `json:"threadId"`
	Open       bool   `json:"open" doc:"Whether the thread's quick terminal is open now."`
	TerminalID string `json:"terminalId,omitempty" doc:"The quick terminal, when it is open."`
}

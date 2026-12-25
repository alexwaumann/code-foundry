// Package termlabel is the label contract on terminals: the names creators put in
// terminal.Spec.Labels (proto Terminal.labels) and what they mean. The terminal store
// itself treats labels as opaque; this package exists so the thread store, the
// terminal.* commands, the action store, the daemon's shell reaper, and the GUI agree on
// one set of names. It has no dependencies (in particular no cgo), so any package may
// import it.
//
// Four kinds of terminal belong to a thread or worktree, shown as its terminal tabs:
//
//   - A shell started by terminal.new has Kind = KindShell, Project and Worktree for the
//     worktree it belongs to, and Thread when it belongs to a thread (Project and
//     Worktree are then the thread's: for a thread without a project, Project is empty
//     and Worktree is its cwd, the home directory).
//   - An action run in a terminal (internal/store/action) has Kind = KindAction, the
//     same owner labels as a shell (Thread, Project, Worktree), plus Action (the action's
//     id), ActionName (its name when it started) and ActionRun (the run's id).
//   - A skill's setup script (skill.setup) has Kind = KindSetup, the same owner labels as
//     a shell, plus Skill (the skill's name) and Title ("Setup <name>", the tab's title).
//     Like an action run it stays when it exits, so the output can be read; the daemon
//     records a setup that exited 0.
//   - A command that a thread asked for and the user allowed (internal/store/request) has
//     Kind = KindCommand, the same owner labels, plus Request (the request's id) and Title
//     (the command line, the tab's title). No shell the user types in is around it, so all of
//     its text is that command's output. The thread that asked for it types into it without
//     asking again, which the card that the user allowed says. It stays when it exits, too.
//
// A free shell (terminal.new --no-thread) has Kind = KindShell and no owner labels at all: no
// Thread, Project or Worktree. It starts in the home directory and belongs to the window's
// tab that shows it, not to a thread or a project: the reaper removes it when it exits, and
// never because a thread, worktree or project went away. IsFree tells it apart; it is an
// explicit case, not a shell whose owner is missing.
//
// A thread's shell may sit in its quick slot (Slot = SlotQuick): the one terminal under the
// thread's conversation. A thread has at most one running quick shell; terminal.new
// --quick returns it when it exists.
//
// terminal.new --replace starts a fresh shell for an old one and labels it Replaces = the old
// id, so whatever showed the old terminal (a tab) can move to the new one before the old
// one is removed.
//
// A plugin's terminal (terminal/create) has Kind = KindPlugin, Plugin = the plugin's name
// and Title = the title it gave. It belongs to the plugin, not to a thread or worktree:
// the plugin's surfaces show it, and the bottom panel shows it only when the user opens
// it there. It is closed when the plugin is disabled or uninstalled; terminal.remove and
// the shell reaper leave it alone.
//
// Claude itself never runs in a terminal. A terminal without labels belongs
// to nothing.
package termlabel

const (
	// Kind says what started the terminal: KindShell, KindAction, KindSetup, KindCommand or
	// KindPlugin.
	Kind = "kind"
	// Thread is the id of the thread the terminal belongs to.
	Thread = "thread"
	// Project is the id of the registered project whose worktree the terminal belongs to.
	Project = "project"
	// Worktree is the path (symlinks resolved, as in the project snapshot) of the worktree
	// the terminal belongs to.
	Worktree = "worktree"
	// Action is the id of the action a KindAction terminal runs.
	Action = "action"
	// ActionName is the name the action had when the terminal started (a tab title).
	ActionName = "action.name"
	// ActionRun is the id of the run (ActionService's ActionRun) a KindAction terminal
	// belongs to.
	ActionRun = "action.run"
	// Plugin is the name of the plugin a KindPlugin terminal belongs to; Title is the
	// title it gave the terminal (a tab title).
	Plugin = "plugin"
	Title  = "title"
	// Skill is the name of the skill a KindSetup terminal runs the setup script of.
	Skill = "skill"
	// Request is the id of the request that a KindCommand terminal carries out.
	Request = "request"
	// Slot is the place a thread's shell has in the window: SlotQuick for its quick
	// terminal. Absent: an ordinary terminal tab.
	Slot = "slot"
	// Replaces is the id of the terminal a shell was started to replace (terminal.new --replace).
	Replaces = "replaces"
)

// SlotQuick is Slot's value on a thread's quick terminal.
const SlotQuick = "quick"

// KindShell is Kind's value on a shell started by terminal.new. The daemon removes such a
// terminal as soon as it exits, and kills and removes it when its thread (Thread) or its
// worktree (Worktree) is removed.
const KindShell = "shell"

// KindAction is Kind's value on an action run in a terminal. Unlike a shell it stays
// when it exits (EXITED, so the user can read the output; the GUI closes it), but it is
// killed and removed with its thread, worktree or project exactly like a shell.
const KindAction = "action"

// KindPlugin is Kind's value on a plugin's terminal.
const KindPlugin = "plugin"

// KindSetup is Kind's value on a skill's setup script in a terminal (skill.setup). Like
// an action run it stays when it exits and goes with its thread, worktree or project.
const KindSetup = "setup"

// KindCommand is Kind's value on a command that the user allowed a thread
// (internal/store/request). Like an action run it stays when it exits and goes with its thread,
// worktree or project.
const KindCommand = "command"

// IsPlugin reports whether labels mark a plugin's terminal.
func IsPlugin(labels map[string]string) bool { return labels[Kind] == KindPlugin }

// PluginTerminal returns the labels of a terminal plugin name owns, titled title.
func PluginTerminal(name, title string) map[string]string {
	return map[string]string{Kind: KindPlugin, Plugin: name, Title: title}
}

// IsShell reports whether labels mark a shell started by terminal.new.
func IsShell(labels map[string]string) bool { return labels[Kind] == KindShell }

// IsAction reports whether labels mark an action run in a terminal.
func IsAction(labels map[string]string) bool { return labels[Kind] == KindAction }

// IsSetup reports whether labels mark a skill's setup script in a terminal.
func IsSetup(labels map[string]string) bool { return labels[Kind] == KindSetup }

// IsCommand reports whether labels mark a command that the user allowed a thread.
func IsCommand(labels map[string]string) bool { return labels[Kind] == KindCommand }

// IsPanel reports whether labels mark a terminal a terminal tab shows (a shell, an
// action run, a skill's setup or an allowed command): one with an owner, closed with terminal.remove, and
// cleaned up when its owner goes away.
func IsPanel(labels map[string]string) bool {
	return IsShell(labels) || IsAction(labels) || IsSetup(labels) || IsCommand(labels)
}

// Free returns the labels of a free shell: one that belongs to no thread, project or
// worktree (terminal.new --no-thread).
func Free() map[string]string { return map[string]string{Kind: KindShell} }

// IsFree reports whether labels mark a free shell: KindShell without a Thread, Project
// or Worktree.
func IsFree(labels map[string]string) bool {
	return IsShell(labels) && labels[Thread] == "" && labels[Project] == "" && labels[Worktree] == ""
}

// QuickShell returns the labels of thread threadID's quick terminal: Shell's, plus Slot =
// SlotQuick.
func QuickShell(threadID, projectID, worktree string) map[string]string {
	l := Shell(threadID, projectID, worktree)
	l[Slot] = SlotQuick
	return l
}

// IsQuick reports whether labels mark a thread's quick terminal.
func IsQuick(labels map[string]string) bool {
	return IsShell(labels) && labels[Thread] != "" && labels[Slot] == SlotQuick
}

// Shell returns the labels of a shell owned by worktree path of project projectID, and by
// thread threadID when it is not empty.
func Shell(threadID, projectID, worktree string) map[string]string {
	l := map[string]string{Kind: KindShell, Project: projectID, Worktree: worktree}
	if threadID != "" {
		l[Thread] = threadID
	}
	return l
}

// ActionTerminal returns the labels of run runID of action actionID (named name) in a
// terminal owned like a shell (see Shell).
func ActionTerminal(threadID, projectID, worktree, actionID, name, runID string) map[string]string {
	l := Shell(threadID, projectID, worktree)
	l[Kind] = KindAction
	l[Action] = actionID
	l[ActionName] = name
	l[ActionRun] = runID
	return l
}

// SetupTerminal returns the labels of skill name's setup script in a terminal owned like
// a shell (see Shell), titled "Setup <name>".
func SetupTerminal(threadID, projectID, worktree, name string) map[string]string {
	l := Shell(threadID, projectID, worktree)
	l[Kind] = KindSetup
	l[Skill] = name
	l[Title] = "Setup " + name
	return l
}

// CommandTerminal returns the labels of the terminal that request requestID of thread threadID
// runs command in, owned like a shell (see Shell).
func CommandTerminal(threadID, projectID, worktree, requestID, command string) map[string]string {
	l := Shell(threadID, projectID, worktree)
	l[Kind] = KindCommand
	l[Request] = requestID
	l[Title] = command
	return l
}

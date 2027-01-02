package pluginsdk

import (
	"bytes"
	"encoding/json"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// SecretChanged is secret/changed's params: which secret has another value, or none.
type SecretChanged struct {
	// Key is the secret's name.
	Key string `json:"key"`
	// Deleted: the secret is gone. Left out when it was saved: read the new value with
	// secret/get.
	Deleted bool `json:"deleted,omitempty"`
}

// UiContext is what the user was looking at when a command ran or a surface opened. A
// command invoked from the CLI carries its --context-* flags.
type UiContext struct {
	// The file a file surface shows, an absolute path. ProjectID and WorktreePath are then
	// the registered checkout that holds it, and ThreadID the thread its tab belongs to;
	// each is left out when there is none. In the app's Diff tab a worktree surface gets the
	// tab's thread too, and so does a pr surface that provides one of the app's views.
	Path string `json:"path,omitempty"`
	// That file's path in WorktreePath, as Git has it: what diff.file takes. Symlinks are
	// resolved, so WorktreePath need not be a prefix of Path.
	PathInWorktree string `json:"pathInWorktree,omitempty"`
	// Home is the daemon's home folder, symlinks resolved, on a file surface: what "~" leads to
	// in a path, so that a view can write the file's folder as the app does without asking.
	Home string `json:"home,omitempty"`
	// The stable target of an item or pull request surface, independent of selection.
	Item string `json:"item,omitempty"`
	// Repo and Number are the pull request's, Repo as owner/name.
	Repo string `json:"repo,omitempty"`
	// Number is the pull request's in Repo.
	Number int32 `json:"number,omitempty"`
	// ThreadID is the thread the user was in, "" for none.
	ThreadID string `json:"threadId,omitempty"`
	// ProjectID is the project of that thread or tab, or the one a project surface shows.
	ProjectID string `json:"projectId,omitempty"`
	// WorktreePath is the checkout's folder, an absolute path.
	WorktreePath string `json:"worktreePath,omitempty"`
	// TerminalID is the terminal the user was in.
	TerminalID string `json:"terminalId,omitempty"`
	// WorkspaceID is the thread's workspace, or the one a workspace surface shows.
	WorkspaceID string `json:"workspaceId,omitempty"`
}

// CommandRequest is command/invoke's params: one of the manifest's commands with its
// validated args (as strings, defaults applied) and the caller's context.
type CommandRequest struct {
	// Command is the manifest name ("greet"), without the plugin.<name>. prefix.
	Command string `json:"command"`
	// Args are the arguments by name. Arg reads one.
	Args map[string]string `json:"args,omitempty"`
	// Context is what the caller was looking at.
	Context UiContext `json:"context"`
}

// Arg returns an argument's value, "" when absent.
func (r CommandRequest) Arg(name string) string { return r.Args[name] }

// CommandResult is what a command returns: Message is printed by the CLI and toasted by
// the palette; JSON is printed by the CLI with --json; a non-zero ExitCode is a failure and
// the CLI's exit code (not 2, 3, 124 or 125, which are the CLI's own), and --json then prints
// {"error", "code", "data"} with JSON as data.
type CommandResult struct {
	// Message is what the CLI prints and the palette shows as a toast.
	Message string `json:"message,omitempty"`
	// JSON is what the CLI prints with --json.
	JSON json.RawMessage `json:"json,omitempty"`
	// ExitCode is the CLI's exit status.
	ExitCode int `json:"exitCode,omitempty"`
}

// InvokeParams is host/invoke's params.
type InvokeParams struct {
	// Command is the command's whole name ("thread.send").
	Command string `json:"command"`
	// Args are its arguments by name, as the CLI's flags have them.
	Args map[string]string `json:"args,omitempty"`
	// Context is where it runs: what fills the arguments that are left out, such as the thread.
	Context UiContext `json:"context"`
	// Confirm says what happens to the question of a command that asks the user first.
	// Left out, it is ConfirmNever.
	Confirm Confirm `json:"confirm,omitempty"`
}

// Confirm is what happens to the question of a command that asks the user first, when a
// plugin invokes it.
type Confirm string

func (Confirm) Values() []string {
	return []string{string(ConfirmNever), string(ConfirmAsk), string(ConfirmYes)}
}

// The values of Confirm.
const (
	// ConfirmNever: such a command fails with CodeConfirmationRequired.
	ConfirmNever Confirm = "never"
	// ConfirmAsk: the host hands it to the GUI, which runs it through its own confirm dialog,
	// and answers at once with InvokeResult.Asked (still CodeConfirmationRequired when no GUI
	// is connected). The command runs once the user says yes. A plugin that has to know follows
	// what the command changes with Watch: nothing tells it of a user who says no. A command
	// with a dialog of its own in the app (pr.merge's merge dialog) asks there instead, filled
	// in with the call, and the call waits for the user: it answers with the command's result,
	// or fails with the data code "declined" when the user closed the dialog.
	ConfirmAsk Confirm = "ask"
	// ConfirmYes: the plugin answers it, as the CLI's --yes does, and the command runs without
	// a question. A second question, about uncommitted work that a removal would delete, still
	// fails with CodeConfirmationRequired: only the argument it names (force) answers that.
	ConfirmYes Confirm = "yes"
)

// InvokeResult is host/invoke's answer: what the command returned, or that the user is asked
// first.
type InvokeResult struct {
	CommandResult
	// Asked, when set, says that the command has not run: the app asks the user about it
	// (Confirm "ask"), and runs it if they say yes.
	Asked *AskedResult `json:"asked,omitempty"`
}

// AskedResult says that a command was handed to the user to confirm.
type AskedResult struct {
	// Windows is how many app windows were open to show the command's confirm dialog (at
	// least one: with none the call fails with CodeConfirmationRequired).
	Windows int `json:"windows"`
}

// LogParams is the log notification's params.
type LogParams struct {
	// Level is how serious the line is.
	Level pageapi.PluginLogLevel `json:"level"`
	// Msg is the line's text.
	Msg string `json:"msg"`
	// Attrs are the line's attributes by name, those of a group with its name and a dot before.
	Attrs map[string]any `json:"attrs,omitempty"`
}

// UnmarshalJSON decodes numbers in Attrs as json.Number, so an integer attr (a run id)
// prints as written ("39128319017"), never as a float ("3.9128319017e+10"). A member that no
// field names is an error, as in the params of every method.
func (p *LogParams) UnmarshalJSON(b []byte) error {
	type plain LogParams
	d := json.NewDecoder(bytes.NewReader(b))
	d.UseNumber()
	d.DisallowUnknownFields()
	var v plain
	if err := d.Decode(&v); err != nil {
		return err
	}
	*p = LogParams(v)
	return nil
}

// SecretInfo is one stored secret's name and when it was set; never its value.
type SecretInfo struct {
	// ServiceOrigin is the origin ("https://api.acme.dev") that the user connected it to: a
	// page's credential.fetch sends it nowhere else. Left out for any other secret.
	ServiceOrigin string `json:"serviceOrigin,omitempty"`
	// Key is the secret's name.
	Key string `json:"key"`
	// UpdatedAt is when it was last saved.
	UpdatedAt time.Time `json:"updatedAt"`
}

// ContextParams is context/set's params: a predicate key under "<plugin>.", global or
// for one thread or project.
type ContextParams struct {
	// Key is the fact's name without the plugin's: "phase" is <plugin>.phase in a when clause.
	Key string `json:"key"`
	// Value is a string, a bool, a number, a list of those, or nil, which removes the fact.
	Value any `json:"value"`
	// Thread is the id of the thread the fact is for.
	Thread string `json:"thread,omitempty"`
	// Project is the id of the project the fact is for.
	Project string `json:"project,omitempty"`
}

// Environment is the plugin's contribution to new Claude sessions: env, PATH entries
// and --add-dir directories.
type Environment struct {
	// Env are the variables by name. Some names are the host's or not allowed (SetEnvironment).
	Env map[string]string `json:"env,omitempty"`
	// PathPrepend are folders that go before the PATH's own, "~/" expanded.
	PathPrepend []string `json:"pathPrepend,omitempty"`
	// AddDirs are folders that Claude may work in besides its own (--add-dir), "~/" expanded.
	AddDirs []string `json:"addDirs,omitempty"`
	// Scope says which threads get it. Left out: every thread, with or without a project.
	Scope *EnvironmentScope `json:"scope,omitempty"`
}

// EnvironmentScope lists exactly the threads that get an Environment. With one that lists none,
// no thread gets it, and the answer says so (EnvironmentResult.Issues).
type EnvironmentScope struct {
	// Projects are the ids of the projects whose threads get it.
	Projects []string `json:"projects,omitempty"`
	// NoProject: threads without a project get it.
	NoProject bool `json:"noProject,omitempty"`
}

// EnvironmentResult is session/setEnvironment's answer.
type EnvironmentResult struct {
	// Applied: the environment is set, without what Issues names.
	Applied bool `json:"applied"`
	// Issues say what was left out, and why.
	Issues []string `json:"issues"`
}

// ToastLevel is how a toast looks: the level of notification.post, which a toast is.
type ToastLevel = pageapi.Tone

// The values of ToastLevel.
const (
	// ToastSuccess: something the user asked for is done.
	ToastSuccess ToastLevel = "success"
	// ToastInfo: something to know.
	ToastInfo ToastLevel = "info"
	// ToastWarning: something that may need the user.
	ToastWarning ToastLevel = "warning"
	// ToastError: something failed.
	ToastError ToastLevel = "error"
)

// ToastParams is view/toast's params.
type ToastParams struct {
	// Instance is the surface instance that it is about, if there is one.
	Instance string `json:"instance,omitempty"`
	// Level is how it looks.
	Level ToastLevel `json:"level"`
	// Text is the toast's title: short ("Note saved", "Build #42 queued again").
	Text string `json:"text"`
	// Description is optional detail under the title.
	Description string `json:"description,omitempty"`
}

// SurfaceOpen is surface/open's params.
type SurfaceOpen struct {
	// Instance is the host's id of what opens: Host.UpdatePage takes it.
	Instance string `json:"instance"`
	// Surface is the surface's id in the manifest (SurfaceSpec.ID).
	Surface string `json:"surface"`
	// Context is what it opens for: the thread, project or pull request of its scope.
	Context UiContext `json:"context"`
	// Facts are those the when clause read, as they were then. A pr.checks list may lack some
	// of the checks: read the pr.get operation, whose commit.checks says so, to tell that one is absent.
	Facts map[string]json.RawMessage `json:"facts,omitempty"`
}

// SurfaceClose is surface/close's params.
type SurfaceClose struct {
	// Instance is what closes.
	Instance string `json:"instance"`
	// Reason says why.
	Reason CloseReason `json:"reason,omitempty"`
}

// CloseReason says why a surface instance closed (Surface.Close). A plugin's state for
// an instance (the selected run, a tab's scroll) goes with it: keep what must outlive a
// close in the plugin (by thread, project or pull request) and restore it on the next
// surface/open.
type CloseReason string

func (CloseReason) Values() []string {
	return []string{string(CloseIdle), string(CloseContextGone), string(CloseUnavailable), string(CloseShutdown), string(CloseReopened)}
}

// Close reasons. The host sends the first three; the SDK closes with the last two.
const (
	// CloseIdle: no viewer for the host's grace (10 minutes).
	CloseIdle CloseReason = "idle"
	// CloseContextGone: the instance's thread was archived or removed, or its project
	// removed. It will not come back.
	CloseContextGone CloseReason = "context-gone"
	// CloseUnavailable: its when clause stopped holding while it was open (the pull
	// request's checks went away, a context fact changed). It opens afresh when the
	// clause holds again and someone looks.
	CloseUnavailable CloseReason = "unavailable"
	// CloseShutdown: the plugin is stopping (Serve is returning).
	CloseShutdown CloseReason = "shutdown"
	// CloseReopened: the host opened the same instance again (after a restart of the
	// host's side); the new Surface replaces this one.
	CloseReopened CloseReason = "reopened"
)

// SurfaceAct is surface/act's params: the user ran one of the page's actions.
type SurfaceAct struct {
	// Instance is the surface instance the user acted in.
	Instance string `json:"instance"`
	// Context is what the panel the user acted in shows: its thread (and that thread's
	// project, worktree, workspace), or its project. A shared instance (scope pr,
	// project or global) learns from it which thread an action came from. From the CLI
	// (plugin act) it is the --context-* flags'.
	Context UiContext `json:"context"`
	// Version is the revision the user acted on (it may be older than the latest).
	Version uint64 `json:"version"`
	// Name is the PageAction's.
	Name string `json:"name"`
}

// ThreadCreateParams is thread/create's params: a Claude thread the plugin owns (hidden
// from the user's thread list until thread.open opens it in a tab). The host checks Env
// and AddDirs like a session environment (reserved keys, paths under home, existing
// directories) and refuses the call naming each problem.
type ThreadCreateParams struct {
	// Name is the thread's name (one line, at most 120 characters).
	Name string `json:"name"`
	// Cwd is where Claude runs: an existing directory under the user's home ("~/" is
	// expanded). Default: the project's main worktree with Project, else the plugin's
	// data dir. With Project it must be one of that project's worktrees.
	Cwd string `json:"cwd,omitempty"`
	// Project is the id of a project, which makes it a thread of that project (its scope
	// for session environments, pull requests and Changes tabs).
	Project string `json:"project,omitempty"`
	// AddDirs are --add-dir directories (a SKILL.md tree, say), after the host's own.
	AddDirs []string `json:"addDirs,omitempty"`
	// Env is added to the thread's environment, every time its Claude starts. It
	// replaces the plugin's own session environment for this thread (other plugins'
	// still apply).
	Env map[string]string `json:"env,omitempty"`
	// Model and Effort default to the user's settings (threads.default_model,
	// threads.default_effort).
	Model string `json:"model,omitempty"`
	// Effort is Claude's effort level.
	Effort string `json:"effort,omitempty"`
	// PermissionMode is PermissionModeSupervised (asks before edits and commands;
	// read-only ones run unasked), PermissionModeAcceptEdits (file edits allowed) or
	// PermissionModeAuto (Claude's auto mode): thread.new's --permission values. Left out,
	// it is auto. Full access is not offered.
	PermissionMode pageapi.PermissionMode `json:"permissionMode,omitempty"`
	// Prompt, when set, is the thread's first message.
	Prompt string `json:"prompt,omitempty"`
}

// ThreadCreateParams.PermissionMode values.
const (
	// PermissionModeSupervised asks before edits and commands; read-only ones run unasked.
	PermissionModeSupervised pageapi.PermissionMode = "supervised"
	// PermissionModeAcceptEdits allows edits of files and asks before commands.
	PermissionModeAcceptEdits pageapi.PermissionMode = "accept-edits"
	// PermissionModeAuto is Claude's auto mode, and what a thread without a mode has.
	PermissionModeAuto pageapi.PermissionMode = "auto"
)

// ThreadCreateResult is thread/create's answer.
type ThreadCreateResult struct {
	// ThreadID is the new thread's id.
	ThreadID string `json:"threadId"`
}

// ThreadSendParams is thread/send's params.
type ThreadSendParams struct {
	// ID is the thread's.
	ID string `json:"id"`
	// Text is the message.
	Text string `json:"text"`
}

// ThreadRef names one of the plugin's threads.
type ThreadRef struct {
	// ID is the thread's.
	ID string `json:"id"`
}

// PluginThread is one of the plugin's threads (thread/list).
type PluginThread struct {
	// ID is the thread's.
	ID string `json:"id"`
	// Name is what it is called (ThreadCreateParams.Name).
	Name string `json:"name"`
	// Cwd is where its Claude runs.
	Cwd string `json:"cwd"`
	// ProjectID is the id of its project, left out without one.
	ProjectID string `json:"projectId,omitempty"`
	// Model is the model that it uses.
	Model string `json:"model"`
	// Effort is its effort level.
	Effort string `json:"effort,omitempty"`
	// State is Claude's process (disconnected: stopped, and the next message starts it).
	// Left out while the app does not know it.
	State pageapi.ThreadState `json:"state,omitempty"`
	// Status is what the thread does (attention: a question, a permission prompt or a
	// finished turn). Left out while the app does not know it.
	Status pageapi.ThreadStatus `json:"status,omitempty"`
	// Archived: it is archived, and its Claude is stopped (Host.ArchiveThread).
	Archived bool `json:"archived,omitempty"`
	// CreatedAt is when the plugin made it.
	CreatedAt time.Time `json:"createdAt"`
	// CostUSD is what the thread has cost so far, as costUsd of a row of the thread.list
	// read: US dollars at the prices of the Claude API. Left out when there is nothing
	// it could price.
	CostUSD float64 `json:"costUsd,omitempty"`
}

// TerminalCreateParams is terminal/create's params: a terminal the plugin owns, which
// terminal.open shows in a tab.
type TerminalCreateParams struct {
	// Argv is the program and its arguments (argv[0] is looked up on PATH). For the
	// user's own tools and aliases run "$SHELL", "-lc", "…".
	Argv []string `json:"argv"`
	// Cwd is an existing directory under the user's home; default the plugin's data dir.
	Cwd string `json:"cwd,omitempty"`
	// Env is added to the daemon's environment (checked like a session environment's).
	Env map[string]string `json:"env,omitempty"`
	// Name is what the terminal is called, on its tab too (default argv[0]).
	Name string `json:"name,omitempty"`
}

// TerminalCreateResult is terminal/create's answer.
type TerminalCreateResult struct {
	// TerminalID is the new terminal's id.
	TerminalID string `json:"terminalId"`
}

// TerminalRef names one of the plugin's terminals.
type TerminalRef struct {
	// ID is the terminal's.
	ID string `json:"id"`
}

// PluginTerminal is one of the plugin's terminals (terminal/list).
type PluginTerminal struct {
	// ID is the terminal's.
	ID string `json:"id"`
	// Name is what it is called (TerminalCreateParams.Name).
	Name string `json:"name"`
	// Argv is its program and the program's arguments.
	Argv []string `json:"argv"`
	// Cwd is the folder that the program was started in.
	Cwd string `json:"cwd"`
	// State says whether its program runs. An exited terminal stays (its output readable)
	// until the plugin closes it.
	State pageapi.TerminalState `json:"state"`
	// ExitCode is what its program exited with, once it has: 128 and the signal's number
	// for one that a signal ended.
	ExitCode *int `json:"exitCode,omitempty"`
	// StartedAt is when it was started.
	StartedAt time.Time `json:"startedAt"`
}

// TerminalReadParams is terminal/read's params. MaxBytes bounds the text (0: 64 KiB; at
// most 256 KiB); a longer screen gives its end. Scrollback reads the history above the
// screen too (MaxBytes 0: 1 MiB; at most 1 MiB).
type TerminalReadParams struct {
	// ID is the terminal's.
	ID string `json:"id"`
	// MaxBytes is how much text is wanted at most, 0 for the default.
	MaxBytes int `json:"maxBytes,omitempty"`
	// Scrollback: also the history above the screen.
	Scrollback bool `json:"scrollback,omitempty"`
}

// TerminalReadResult is terminal/read's answer: the terminal's screen (its rows, not the
// scrollback above them) as plain text, one line per row, trailing spaces trimmed, no
// escape sequences, no newline after the last line (blank rows below it are dropped).
// Truncated: only its last MaxBytes, from a line start. Lines is how many lines Text
// has.
//
// With Scrollback, Text is the scrollback the terminal kept (its last 30,000 rows by
// default, the scrollback rows setting) and the screen below it, oldest line first, a
// soft-wrapped line as one line.
type TerminalReadResult struct {
	// Text is what the terminal shows.
	Text string `json:"text"`
	// Truncated: there was more before Text.
	Truncated bool `json:"truncated,omitempty"`
	// Lines is how many lines Text has.
	Lines int `json:"lines"`
}

// TerminalExited is terminal/exited's params. ExitCode is the process's exit status,
// 128+n when signal n killed it.
type TerminalExited struct {
	// TerminalID is the terminal's id.
	TerminalID string `json:"terminalId"`
	// ExitCode is the process's exit status.
	ExitCode int `json:"exitCode"`
}

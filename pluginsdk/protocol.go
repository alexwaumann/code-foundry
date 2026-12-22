package pluginsdk

import (
	"bytes"
	"encoding/json"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Host → plugin methods.
const (
	// MethodInitialize (request, 5 s): InitializeParams → InitializeResult.
	MethodInitialize = "initialize"
	// MethodInitialized (notification): the plugin is running; Plugin.Init runs now.
	MethodInitialized = "initialized"
	// MethodCommandInvoke (request, the command's timeout): CommandRequest → CommandResult.
	MethodCommandInvoke = "command/invoke"
	// MethodPing (request, every 30 s, 5 s): {} → {}. Two misses and the host restarts it.
	MethodPing = "ping"
	// MethodShutdown (request, 2 s): {} → {}. The plugin then exits; the host closes
	// stdin and signals the process group if it does not.
	MethodShutdown = "shutdown"
	// MethodSurfaceOpen (request, 5 s): SurfaceOpen → {}. The first viewer of an
	// instance opens it; the plugin then sends its view with view/update (within 10 s,
	// or the host shows "not responding"). A view/update sent before the answer counts.
	MethodSurfaceOpen = "surface/open"
	// MethodSurfaceVisibility (notification): SurfaceVisibility, when the instance's
	// viewers go from none to some (true, also right after open) and back (false). A
	// hidden instance may stop polling.
	MethodSurfaceVisibility = "surface/visibility"
	// MethodSurfaceClose (notification): SurfaceClose, after the instance had no viewer
	// for the host's grace (10 minutes), at once when its thread or project went away or
	// its when clause stopped holding (SurfaceClose.Reason says which).
	MethodSurfaceClose = "surface/close"
	// MethodSurfaceAct (request, 10 s): SurfaceAct → {}. An error's message is shown to
	// the user.
	MethodSurfaceAct = "surface/act"
	// MethodTerminalExited (notification): TerminalExited, when the process of one of the
	// plugin's terminals exits (Plugin.OnTerminalExit). The terminal stays, its screen
	// readable with terminal/read, until the plugin closes it.
	MethodTerminalExited = "terminal/exited"
	// MethodSecretChanged (notification): SecretChanged, when one of the plugin's secrets was
	// saved or deleted by anyone but its own backend (Plugin.OnSecretChanged): the user in the
	// credential editor of one of its pages, `plugin secrets delete` or Settings, or another
	// plugin that the user lets replace it. Not sent for the plugin's own secret/set and
	// secret/delete.
	MethodSecretChanged = "secret/changed"
)

// SecretChanged is secret/changed's params: which secret has another value, or none.
type SecretChanged struct {
	Key string `json:"key"`
	// Deleted: the secret is gone. Left out when it was saved: read the new value with
	// secret/get.
	Deleted bool `json:"deleted,omitempty"`
}

// Plugin → host methods.
const (
	// MethodHostInvoke (request): InvokeParams → InvokeResult. Any command but the
	// plugin management ones.
	MethodHostInvoke = "host/invoke"
	// MethodLog (notification): LogParams, into the plugin's log.
	MethodLog = "log"
	// MethodSecretGet, MethodSecretSet, MethodSecretDelete, MethodSecretList (requests)
	// reach the plugin's own Keychain namespace. The first three of these constants reach
	// another plugin's secret, once the user has allowed this plugin that operation on it.
	MethodSecretRequestAccess = "secret/requestAccess"
	MethodSecretGetShared     = "secret/getShared"
	MethodSecretReplaceShared = "secret/replaceShared"
	MethodSecretGet           = "secret/get"
	MethodSecretSet           = "secret/set"
	MethodSecretDelete        = "secret/delete"
	MethodSecretList          = "secret/list"
	// A method that the host does not know answers CodeMethodNotFound.
	//
	// MethodViewUpdate (request): ViewUpdateParams → ViewUpdateResult. The whole Page
	// of an open instance; the host validates it (an invalid page is refused with
	// CodeInvalidParams naming the problem, and the previous one stays), numbers it,
	// and coalesces bursts. Sent as a notification it works too, but a refusal then
	// only reaches the plugin's log.
	MethodViewUpdate = "view/update"
	// MethodViewToast (notification): ToastParams, at most one a second.
	MethodViewToast = "view/toast"
	// MethodContextSet (notification): ContextParams, a predicate fact
	// <plugin>.<key> (global, or for one thread or project) the host's when clauses
	// read. A null value removes it. Facts last until the plugin process ends.
	MethodContextSet = "context/set"
	// MethodSetEnvironment (request): Environment → EnvironmentResult
	// (Host.SetEnvironment).
	MethodSetEnvironment = "session/setEnvironment"
	// Plugin threads: Claude threads the plugin owns, hidden from the user's thread list.
	//
	// MethodThreadCreate (request): ThreadCreateParams → ThreadCreateResult.
	MethodThreadCreate = "thread/create"
	// MethodThreadSend (request): ThreadSendParams → {}. Starts the thread's Claude when
	// it is stopped, like any message.
	MethodThreadSend = "thread/send"
	// MethodThreadArchive (request): ThreadRef → {}.
	MethodThreadArchive = "thread/archive"
	// MethodThreadList (request): {} → []PluginThread, the plugin's own threads, oldest
	// first.
	MethodThreadList = "thread/list"
	// Plugin terminals.
	//
	// MethodTerminalCreate (request): TerminalCreateParams → TerminalCreateResult.
	MethodTerminalCreate = "terminal/create"
	// MethodTerminalClose (request): TerminalRef → {}. Kills it (SIGHUP, then SIGKILL)
	// and forgets it.
	MethodTerminalClose = "terminal/close"
	// MethodTerminalList (request): {} → []PluginTerminal, the plugin's own terminals.
	MethodTerminalList = "terminal/list"
	// MethodTerminalRead (request): TerminalReadParams → TerminalReadResult, the plain
	// text on one of its terminals' screen, with Scrollback the history above it too.
	MethodTerminalRead = "terminal/read"
)

// Environment variables the host sets in a plugin's process.
const (
	// EnvPlugin is the plugin's name.
	EnvPlugin = "CODE_FOUNDRY_PLUGIN"
	// EnvPluginDir is the package directory (also the process's working directory).
	EnvPluginDir = "CODE_FOUNDRY_PLUGIN_DIR"
	// EnvPluginData is the plugin's own state directory (0700), kept across updates.
	EnvPluginData = "CODE_FOUNDRY_PLUGIN_DATA"
)

// UiContext is what the user was looking at when a command ran or a surface opened. A
// command invoked from the CLI carries its --context-* flags.
type UiContext struct {
	// The file a file surface shows, an absolute path. ProjectID and WorktreePath are then
	// the registered checkout that holds it, and ThreadID the thread its tab belongs to;
	// each is left out when there is none. In the app's Diff tab a worktree surface gets the
	// tab's thread too, and so does a pr surface that provides one of the app's views.
	Path string `json:"path,omitempty"`
	// That file's path in WorktreePath, as Git has it: what git.file takes. Symlinks are
	// resolved, so WorktreePath need not be a prefix of Path.
	PathInWorktree string `json:"pathInWorktree,omitempty"`
	// The stable target of an item or pull request surface, independent of selection.
	Item         string `json:"item,omitempty"`
	Repo         string `json:"repo,omitempty"`
	Number       int32  `json:"number,omitempty"`
	ThreadID     string `json:"threadId,omitempty"`
	ProjectID    string `json:"projectId,omitempty"`
	WorktreePath string `json:"worktreePath,omitempty"`
	TerminalID   string `json:"terminalId,omitempty"`
	WorkspaceID  string `json:"workspaceId,omitempty"`
}

// HostInfo is the host half of InitializeParams.
type HostInfo struct {
	Version      string   `json:"version"`
	Capabilities []string `json:"capabilities"`
}

// PluginInfo is what the host tells the plugin about itself.
type PluginInfo struct {
	Name    string `json:"name"`
	Dir     string `json:"dir"`
	DataDir string `json:"dataDir"`
	Dev     bool   `json:"dev,omitempty"`
}

// InitializeParams opens the session.
type InitializeParams struct {
	// Protocol is ProtocolVersion, which the plugin answers with its own.
	Protocol int        `json:"protocol"`
	Host     HostInfo   `json:"host"`
	Plugin   PluginInfo `json:"plugin"`
}

// InitializeResult is the plugin's answer.
type InitializeResult struct {
	Protocol int `json:"protocol"`
}

// CommandRequest is command/invoke's params: one of the manifest's commands with its
// validated args (as strings, defaults applied) and the caller's context.
type CommandRequest struct {
	// Command is the manifest name ("greet"), without the plugin.<name>. prefix.
	Command string            `json:"command"`
	Args    map[string]string `json:"args,omitempty"`
	Context UiContext         `json:"context"`
}

// Arg returns an argument's value, "" when absent.
func (r CommandRequest) Arg(name string) string { return r.Args[name] }

// CommandResult is what a command returns: Message is printed by the CLI and toasted by
// the palette; JSON is printed by the CLI with --json; a non-zero ExitCode is the CLI's
// exit status.
type CommandResult struct {
	Message  string          `json:"message,omitempty"`
	JSON     json.RawMessage `json:"json,omitempty"`
	ExitCode int             `json:"exitCode,omitempty"`
}

// InvokeParams is host/invoke's params.
type InvokeParams struct {
	Command string            `json:"command"`
	Args    map[string]string `json:"args,omitempty"`
	Context UiContext         `json:"context"`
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
	// what the command changes with Watch: nothing tells it of a user who says no.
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
	Level pageapi.PluginLogLevel `json:"level"`
	Msg   string                 `json:"msg"`
	Attrs map[string]any         `json:"attrs,omitempty"`
}

// UnmarshalJSON decodes numbers in Attrs as json.Number, so an integer attr (a run id)
// prints as written ("39128319017"), never as a float ("3.9128319017e+10"). A member that no
// field names is an error, as CheckParams has it for every method.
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

// SecretAccess is one independently revocable permission on a named key.
type SecretAccess string

func (SecretAccess) Values() []string { return []string{string(SecretRead), string(SecretReplace)} }

const (
	SecretRead    SecretAccess = "read"
	SecretReplace SecretAccess = "replace"
)

// SecretDecision is what the user said to a plugin's request for another plugin's secret.
type SecretDecision string

func (SecretDecision) Values() []string {
	return []string{string(SecretPending), string(SecretAllowed), string(SecretDenied)}
}

const (
	SecretPending SecretDecision = "pending"
	SecretAllowed SecretDecision = "allowed"
	SecretDenied  SecretDecision = "denied"
)

type SecretAccessParams struct {
	Owner  string       `json:"owner"`
	Key    string       `json:"key"`
	Access SecretAccess `json:"access"`
}

type SecretAccessResult struct {
	Decision SecretDecision `json:"decision"`
}

type SharedSecretParams struct {
	Owner string `json:"owner"`
	Key   string `json:"key"`
	Value string `json:"value,omitempty"`
}

// SecretKeyParams names one secret.
type SecretKeyParams struct {
	Key string `json:"key"`
}

// SecretSetParams stores a secret.
type SecretSetParams struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}

// SecretGetResult is secret/get's answer.
type SecretGetResult struct {
	Value string `json:"value,omitempty"`
	Found bool   `json:"found"`
}

// SecretInfo is one stored secret's name and when it was set; never its value.
type SecretInfo struct {
	ServiceOrigin string    `json:"serviceOrigin,omitempty"`
	Key           string    `json:"key"`
	UpdatedAt     time.Time `json:"updatedAt"`
}

// ContextParams is context/set's params: a predicate key under "<plugin>.", global or
// for one thread or project.
type ContextParams struct {
	Key   string `json:"key"`
	Value any    `json:"value"`
	// Thread is the id of the thread the fact is for.
	Thread string `json:"thread,omitempty"`
	// Project is the id of the project the fact is for.
	Project string `json:"project,omitempty"`
}

// Environment is the plugin's contribution to new Claude sessions: env, PATH entries
// and --add-dir directories.
type Environment struct {
	Env         map[string]string `json:"env,omitempty"`
	PathPrepend []string          `json:"pathPrepend,omitempty"`
	AddDirs     []string          `json:"addDirs,omitempty"`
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
	Applied bool     `json:"applied"`
	Issues  []string `json:"issues"`
}

// ToastLevel is how a toast looks.
type ToastLevel string

func (ToastLevel) Values() []string {
	return []string{string(ToastSuccess), string(ToastInfo), string(ToastWarning), string(ToastError)}
}

// The values of ToastLevel.
const (
	ToastSuccess ToastLevel = "success"
	ToastInfo    ToastLevel = "info"
	ToastWarning ToastLevel = "warning"
	ToastError   ToastLevel = "error"
)

// ToastParams is view/toast's params.
type ToastParams struct {
	Instance string     `json:"instance,omitempty"`
	Level    ToastLevel `json:"level"`
	// Text is the toast's title: short ("Note saved", "Build #42 queued again").
	Text string `json:"text"`
	// Description is optional detail under the title.
	Description string `json:"description,omitempty"`
}

// SurfaceOpen is surface/open's params.
type SurfaceOpen struct {
	Instance string    `json:"instance"`
	Surface  string    `json:"surface"`
	Context  UiContext `json:"context"`
	// Facts are those the when clause read, as they were then. A pr.checks list may lack some
	// of the checks: read the pr.checks operation, which says so, to tell that one is absent.
	Facts map[string]json.RawMessage `json:"facts,omitempty"`
}

// SurfaceVisibility is surface/visibility's params.
type SurfaceVisibility struct {
	Instance string `json:"instance"`
	Visible  bool   `json:"visible"`
}

// SurfaceClose is surface/close's params.
type SurfaceClose struct {
	Instance string      `json:"instance"`
	Reason   CloseReason `json:"reason,omitempty"`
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
	Instance string `json:"instance"`
	// Context is what the panel the user acted in shows: its thread (and that thread's
	// project, worktree, workspace), or its project. A shared instance (scope pr,
	// project or global) learns from it which thread an action came from. From the CLI
	// (plugin act) it is the --context-* flags'.
	Context UiContext `json:"context"`
	// Version is the revision the user acted on (it may be older than the latest).
	Version uint64 `json:"version"`
	// Action is the PageAction's key.
	Action string `json:"action"`
}

// ViewUpdateParams is view/update's params.
type ViewUpdateParams struct {
	Instance string `json:"instance"`
	// View is the Page.
	View json.RawMessage `json:"view"`
}

// ViewUpdateResult answers view/update: the instance's revision.
type ViewUpdateResult struct {
	Version uint64 `json:"version"`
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
	Model  string `json:"model,omitempty"`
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
	PermissionModeSupervised  pageapi.PermissionMode = "supervised"
	PermissionModeAcceptEdits pageapi.PermissionMode = "accept-edits"
	PermissionModeAuto        pageapi.PermissionMode = "auto"
)

// ThreadCreateResult is thread/create's answer.
type ThreadCreateResult struct {
	ThreadID string `json:"threadId"`
}

// ThreadSendParams is thread/send's params.
type ThreadSendParams struct {
	// ID is the thread's.
	ID   string `json:"id"`
	Text string `json:"text"`
}

// ThreadRef names one of the plugin's threads.
type ThreadRef struct {
	ID string `json:"id"`
}

// PluginThread is one of the plugin's threads (thread/list).
type PluginThread struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Cwd       string `json:"cwd"`
	ProjectID string `json:"projectId,omitempty"`
	Model     string `json:"model"`
	Effort    string `json:"effort,omitempty"`
	// State is Claude's process (disconnected: stopped, and the next message starts it).
	// Left out while the app does not know it.
	State pageapi.ThreadState `json:"state,omitempty"`
	// Status is what the thread does (attention: a question, a permission prompt or a
	// finished turn). Left out while the app does not know it.
	Status    pageapi.ThreadStatus `json:"status,omitempty"`
	Archived  bool                 `json:"archived,omitempty"`
	CreatedAt time.Time            `json:"createdAt"`
	// CostUSD is what the thread has cost so far, as costUsd of the thread.get page
	// operation: US dollars at the prices of the Claude API. Left out when there is nothing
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
	TerminalID string `json:"terminalId"`
}

// TerminalRef names one of the plugin's terminals.
type TerminalRef struct {
	ID string `json:"id"`
}

// PluginTerminal is one of the plugin's terminals (terminal/list).
type PluginTerminal struct {
	ID   string   `json:"id"`
	Name string   `json:"name"`
	Argv []string `json:"argv"`
	Cwd  string   `json:"cwd"`
	// State says whether its program runs. An exited terminal stays (its output readable)
	// until the plugin closes it.
	State pageapi.TerminalState `json:"state"`
	// ExitCode is what its program exited with, once it has: 128 and the signal's number
	// for one that a signal ended.
	ExitCode  *int      `json:"exitCode,omitempty"`
	StartedAt time.Time `json:"startedAt"`
}

// TerminalReadParams is terminal/read's params. MaxBytes bounds the text (0: 64 KiB; at
// most 256 KiB); a longer screen gives its end. Scrollback reads the history above the
// screen too (MaxBytes 0: 1 MiB; at most 1 MiB).
type TerminalReadParams struct {
	// ID is the terminal's.
	ID         string `json:"id"`
	MaxBytes   int    `json:"maxBytes,omitempty"`
	Scrollback bool   `json:"scrollback,omitempty"`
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
	Text      string `json:"text"`
	Truncated bool   `json:"truncated,omitempty"`
	Lines     int    `json:"lines"`
}

// TerminalExited is terminal/exited's params. ExitCode is the process's exit status,
// 128+n when signal n killed it.
type TerminalExited struct {
	TerminalID string `json:"terminalId"`
	ExitCode   int    `json:"exitCode"`
}

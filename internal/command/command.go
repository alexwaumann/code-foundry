// Package command is the daemon's command registry. Every user action is a Command:
// the GUI palette, keybindings, and CLI verbs are three front doors to one Registry.
//
// Commands are registered explicitly, never from init(). Each domain exposes a
// Register<Domain> function (RegisterDaemon, RegisterUI, RegisterTerminal, RegisterProject)
// that takes the registry plus the narrow dependencies it needs. The daemon calls them
// once at startup through internal/command/all. Explicit registration keeps the full set
// of commands visible at one call site, lets tests build a registry with fakes, and
// avoids import-order side effects.
package command

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"regexp"
	"slices"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Command is one user-facing action.
type Command struct {
	// Name is the dotted, stable identifier, e.g. "terminal.new". It must match NamePattern.
	Name string
	// Title is the palette title, e.g. "New Terminal".
	Title string
	// DynamicTitle, when set and non-empty, replaces Title in List (e.g. "Update to
	// v0.2.0"). It must be cheap: List calls it for every listed command.
	DynamicTitle func(Context) string
	// Description is one or two sentences for help output and the palette.
	Description string
	// Category is the palette group, e.g. "Terminal".
	Category string
	// Args describes the string-encoded arguments the command accepts.
	Args []ArgSpec
	// Keybindings are default GUI chords, e.g. "cmd+t".
	Keybindings []string
	// KeybindingsYield marks default Keybindings given to a chord users could already bind
	// themselves: a user's override that binds one of them to another command keeps it, and
	// this command goes without that chord (its keybinding reads "none"), where any other
	// default wins over a colliding override.
	KeybindingsYield bool
	// NoKeybinding marks a command a GUI chord is no use for: a CLI query that prints
	// (listings, settings.get, app.status), a wait, or a verb the CLI uses to drive
	// the GUI (notification.post --toast, thread.open). The settings page offers no keybinding for it,
	// and it may not have default Keybindings. The palette still lists it.
	NoKeybinding bool
	// NoPalette marks a command the GUI palette does not list: a query whose only output
	// is a text toast (listings, thread.list, settings.get), a verb for the model or the
	// CLI to drive the app (notification.post --toast, thread.respond, file.open), or one whose
	// required arg is an opaque id the palette can only take as typed text (a plugin
	// name, a repo slug and PR number) where a page offers the action on the right row.
	// The CLI, pages and chords still have it (palette_test.go keeps the list).
	NoPalette bool
	// NoIndex marks a command the agents' command index leaves out (the skills' and
	// `code-foundry guide`'s list, internal/guide): one a control of the GUI runs, or the
	// user's own, that a model has no use for or has a better verb for. Unset, a new verb
	// is listed; nothing else needs editing. The CLI, --help and command.list still
	// have it (index_test.go keeps the list).
	NoIndex bool
	// Internal: the command is the app's own part, such as a row's button that nobody else
	// has a use for (internal.go). The user's palette, menus and keys in the window have it
	// as any other. Public, the zero value, is everybody's.
	Internal Internal
	// Rows are further calls of the command that a key, the palette or a menu makes, each with
	// its own arguments, title and chord (row.go).
	Rows []Row
	// Ask names optional arguments that the user is asked for when a key or the palette runs
	// the command itself, of a command with Rows, as a Row's Ask does for the row: a command
	// with rows asks for none by itself (row.go).
	Ask []string
	// Dialog is the command's dialog in the app, which a call with ask opens with what the call
	// gives, and whose answer is the call's (dialog.go). Nil: the command has none, and ask is refused.
	Dialog *AppDialog
	// CallDetail, when set, adds what the call alone does not show to the question an
	// unnamed caller's call is (Context.Unnamed), such as the command line of the action it
	// names. Its error is the call's.
	CallDetail func(ctx context.Context, uctx Context, args Args) (string, error)
	// ReadOnly marks a command that only reads: it creates, changes, sends, runs, opens
	// or writes nothing, and moves no window (view.* and ui.* are not read-only). A page's
	// bridge runs a read-only verb freely and any other only from a user gesture in the
	// page. Unset, a command counts as a change, so a new verb is one until it is
	// classified (readonly_test.go keeps the list).
	ReadOnly bool
	// AnswersForUser marks a command that answers for the user: it allows or approves
	// something, says something to a thread in their name, or changes what a thread may do
	// without asking. A chord pressed in a page never runs it, not even one the window saw
	// pressed (keys/frameKeys.ts): in the app such a chord answers what the user is looking
	// at, and from a page it would answer what they are not ("press ⌘↩ to go on" would be a
	// yes to a card behind the page). answers_test.go keeps the list.
	AnswersForUser bool
	// When reports whether the command is available in a context; nil means always.
	// On Invoke it sees the caller's context with explicitly passed context-bound args
	// overlaid (see ArgSpec.Context), so it must be a pure function of Context. A false When
	// is ErrNotApplicable: the same call is refused again until the context changes.
	When func(Context) bool
	// WhyUnavailable, when set, explains a false When in the error Invoke returns, e.g.
	// "repository has no remote". It sees the same context as When; "" adds nothing.
	WhyUnavailable func(Context) string
	// WhenUnknown, when set, reports that When is false only because what it depends on is not
	// known yet, such as a pull request's checks before they are fetched, or what the app's
	// window has not said yet. That passes by itself, so the call is then ErrUnavailable.
	WhenUnknown func(Context) bool
	// CallWhen, when set, is whether the command's own call, without arguments, is offered (a
	// key, the palette) where the command is available: a command whose rows need less than it
	// does (terminal.new --no-thread needs no thread). The call runs either way, and its Run
	// says what it lacks.
	CallWhen func(Context) bool
	// JSON is the type of Result.JSON, what the CLI prints with --json: reflect.TypeFor of it, or
	// NoJSON for a command that has none. A page operation of the command's name has the same one
	// as its result (cmd/contractlint). Invoke checks that Run keeps to it.
	JSON reflect.Type
	// Run executes the command with validated args.
	Run func(ctx context.Context, uctx Context, args Args) (Result, error)
	// Asks, when set, is what the user is asked before a thread's or an HTML page's call runs,
	// and exactly what their yes then carries out (asks.go); nil for a call that asks nothing.
	// It answers nil only once it has found that this call needs no question (it changes nothing,
	// or runs no command line); a lookup that fails, or finds none or several, is its error, and
	// the call is refused (unworkable), never let through unasked. Where the ask and the run
	// each read what the call acts on, the run is held to what the card showed (a ForQuestion
	// arg). It is asked in sandboxed threads only, because it gets past the sandbox: a command, a
	// terminal's text, code that is installed. The user wants to be asked as seldom as
	// possible, so what is marked is docs/PLUGIN-ACTIONS.md "What asks first" and no more.
	Asks func(ctx context.Context, uctx Context, args Args) (*request.Ask, error)
	// AsksUnsandboxed, with Asks: it is asked in every thread, because it speaks for the user.
	AsksUnsandboxed bool
	// SpeaksForUser, with Confirm: what the call does is the user's to decide, so a thread's or
	// an HTML page's call asks them in every thread, with the command's own question (asks_user.go).
	// Their own clicks and terminal get that question as they always did, and one yes answers it.
	// ConfirmIf says which calls ask, for everybody. Register makes Asks of it.
	SpeaksForUser bool
	// CardQuestion, with SpeaksForUser, is the title and the note of a thread's card when they are
	// not the user's question cut at its first "?": the title says the deed and the note what it
	// costs, where the user's own question leads with the cost (app.restart: "3 threads … will be
	// cut off. Restart Code Foundry anyway?"), or the card names in full what the question names
	// some of. A title of "" leaves the card to the user's question.
	CardQuestion func(ctx context.Context, uctx Context, args Args) (title, note string)
	// CallersOwn, with SpeaksForUser, reports a thread's or a page's call that is its own business,
	// which asks no more than the user's own call does: thread.remove of a thread it started.
	CallersOwn func(ctx context.Context, uctx Context, args Args) bool
	// Confirm, when set, makes the command destructive: Invoke refuses to run it unless
	// the caller passes Confirmed(true) or Yes, returning a *ConfirmError whose Message is this
	// template with each {arg-name} replaced by the arg's value. It is the question alone,
	// "Remove “{thread}”?", which the GUI's dialog and a thread's card have for their title;
	// what it costs goes in ConfirmDetail. The CLI prints both and prompts (or takes --yes),
	// then they invoke again. (A question with no detail is still drawn as before, under the
	// command's title, until every built-in one is written as a question and its detail.)
	Confirm string
	// ConfirmDetail, when set with Confirm, is the text under the question, a template as
	// Confirm is: "Its conversation and terminals are deleted. This cannot be undone." A blank
	// line starts a paragraph, and lines that start with "- " are a list, which the GUI draws
	// as rows.
	ConfirmDetail string
	// Consent, when set with Confirm, says that the question is the user's consent to run
	// somebody's code: a page or a plugin cannot give it for them, so their Yes leaves it
	// asked (TestConsentIsNeverGivenForTheUser keeps the list).
	Consent bool
	// DynamicConfirm, when set with Confirm and returning a question, replaces the rendered
	// Confirm and ConfirmDetail at invoke time, both ("Remove 3 threads?", "Their
	// conversations …"; a detail of "" has none). It sees the effective context and
	// validated args.
	DynamicConfirm func(ctx context.Context, uctx Context, args Args) (question, detail string)
	// ConsentParts, when set with Consent, is the question asked (message) in parts, for a
	// window that lays it out (ConfirmError.Consent): nil when they do not word message, which
	// the window then shows whole.
	ConsentParts func(ctx context.Context, uctx Context, args Args, message string) *v1.PluginConsent
	// ConfirmLabel, when set with Confirm, is the GUI confirm button's words ("Forget
	// all"), in sentence case; empty, the GUI uses the title without a "Category: "
	// prefix. Every built-in command with Confirm sets it (TestConfirmingCommandsHaveLabels).
	ConfirmLabel string
	// DynamicConfirmLabel, when set with ConfirmLabel and returning non-empty, replaces
	// ConfirmLabel at invoke time, for a command whose action depends on the state
	// (app.restart with an update downloaded: "Install and restart").
	DynamicConfirmLabel func(ctx context.Context, uctx Context, args Args) string
	// ConfirmTone, when set with Confirm, is how the GUI draws the question:
	// ConfirmToneSuccess for a step forward the user asked for (pr.merge), not a
	// destructive one; empty, the warning look.
	ConfirmTone string
	// ConfirmIf, when set with Confirm, decides at invoke time whether this call needs
	// the confirmation at all: false runs the command without one (e.g. thread.archive
	// asks only while Claude is working or waiting on the user). nil means always.
	// Listing still reports the command as requiring confirmation, so clients offer
	// their confirm flag. It sees the effective context and validated args.
	ConfirmIf func(ctx context.Context, uctx Context, args Args) bool
	// BindConfirm, when set with Confirm, names a ForQuestion arg the confirmation fills in:
	// the ConfirmError carries Bind {BindConfirm: ConfirmDigest(its Text)}, which clients
	// send back on the confirmed re-invoke, so Run can refuse when what it would ask now
	// differs from what the user agreed to (plugin consent). A call confirmed without
	// being asked (the CLI's --yes) has it empty.
	BindConfirm string
	// ConfirmBind, when set with BindConfirm, is the value Bind carries in place of
	// ConfirmDigest(message). It sees what was asked (ConfirmError.Text), so it can bind what
	// that names (thread.unsubscribe --all --shells: the ids of the shells it names).
	ConfirmBind func(ctx context.Context, uctx Context, args Args, message string) string
	// AskedAgain, when set with BindConfirm, reports that what the yes of args was given for has
	// changed since the question (app.restart: unsaved text of a file that it did not name), so
	// that the yes does not cover it: nothing runs, and the user is asked again with the words of
	// now (Registry.askAgain). A thread's request is checked so before it is carried out, so that
	// the user's answer can say that it was put again (Registry.Recheck).
	AskedAgain func(args Args) bool
	// Undo, when set, is how a call's change is taken back (undo.go): the registry records it in
	// the store's own transaction and puts it in the answer (Result.Undo), and undo.run takes it
	// back. Nil for a change that has none.
	Undo *Undo
	// Page is how a page and a plugin's view call the command when pluginsdk/pageapi declares
	// nothing of its name by hand: cmd/pageactiongen writes that declaration from this command,
	// its arguments and its JSON, so that there is no second copy of them (page_action.go). Nil
	// for a command with a declaration of its own, or one that no page calls, which
	// internal/pageop's coverage list then says why.
	Page *PageAction

	// selects and watches are set by Register for a command with the name of a read, and of
	// one that can be watched: --select prints some of its fields, and --watch follows it on
	// the command line (read_flags.go).
	selects, watches bool
}

// Watches reports that --watch follows the read of the command's name: a line of JSON now and
// on each change, until the caller goes (Registry.WatchRequest).
func (c Command) Watches() bool { return c.watches }

// NoJSON is the Command.JSON of a command without a structured result.
var NoJSON = reflect.TypeFor[pageapi.None]()

// Available reports whether c is available in uctx.
func (c *Command) Available(uctx Context) bool {
	return c.When == nil || c.When(uctx)
}

// Context is what the caller is looking at. It mirrors codefoundry.v1.UiContext. The
// GUI sends its real context; the CLI sends whatever --context-* flags were given.
type Context struct {
	ActiveTerminalID   string
	ActiveThreadID     string
	ActiveProjectID    string
	ActiveWorktreePath string
	// ActiveView is a logical view name ("thread", "projects", ...). Empty from the CLI.
	ActiveView string
	// ActiveWorkspaceID is the workspace that owns what is active (the active thread's
	// workspace, or the workspace a composer or page is for). Empty for a project
	// thread and, unless --context-workspace is given, from the CLI.
	ActiveWorkspaceID string
	// ActivePullRequest is the pull request tab the caller is on, "owner/name#123": the
	// GUI's focused tab, or the CLI's --context-pr. Empty otherwise.
	ActivePullRequest string
	// CallerThreadID is the thread that asks: an agent's own (Thread), and for anybody else
	// ActiveThreadID as the caller sent it, before Invoke overlaid an explicit thread arg (--thread),
	// such as the GUI's active thread. Invoke sets it for ConfirmIf, DynamicConfirm and Run; When
	// does not see it. The thread that a call is about, which the caller chooses
	// (--context-thread), is ActiveThreadID.
	CallerThreadID string
	// Window: the caller holds the credential of the app's window. Agent: it holds one that the
	// daemon gave to a Claude it started, so it is not the user. Thread: the thread whose
	// credential it holds. Search: the agent search whose run it is. internal/api reads
	// them from the call's token (internal/capability), so none is a claim of the caller.
	Window, Agent  bool
	Thread, Search string
	// Origin is what asked, when that is not what the rest of the context looks like: a
	// page has the context of the CLI in its thread, and a plugin chooses its own. An agent's
	// is always the CLI's (ByAgent).
	Origin v1.CallOrigin
	// ViewFile is the file of the File tab that the plugin's view that asks draws, where its links
	// lead: what the user typed there and did not save is the view's to hand in, read, save and
	// drop (mayHoldText). Only the plugin store sets it, from the tab and never from the call, and
	// only for a file that pages may read. Nothing on the wire has it, so a window, the CLI, an HTML
	// page and a plugin's own process never do.
	ViewFile string
	// AfterClick: a page's act that the window saw the page's own click or key start just
	// before, within the minute that one click lets a page act (pageGesture). Only the plugin
	// store sets it, for that act alone; nothing on the wire has it. A plugin's process, which a
	// page's call may start, never has it, nor does what a command runs on its own (asker).
	// Not quite always a press: a view's file.edit, which hands in its text unpressed, has it too.
	AfterClick bool
	// ViewTab is the layout tab that the window shows the page that asks in, for a call that the
	// window relays: opening what that tab shows uses that tab, where it is (layout.OpenSurface.Own).
	// Only the plugin store sets it, from the window's relay and never from the call.
	ViewTab string
	// Plugin is the plugin whose page or program asks, by its id, and PageName what the user knows
	// that page by. PageThread is the thread of the tab that the page is in, "" for a page in no
	// thread's tab and for a plugin's program, which names its own context. Only the plugin store
	// sets them, from the page's credential and the layout, never from the call. What the plugin
	// does without a click of the user's is its own (principal), and shows in PageThread.
	Plugin, PageName, PageThread string
}

// ViewOf reports whether a plugin's view asks about the file of its own File tab: real, where
// the file's links lead.
func (c Context) ViewOf(real string) bool {
	return !c.Agent && c.Origin == OriginPlugin && c.ViewFile != "" && c.ViewFile == real
}

// ByAgent is c for a call with an agent's credential, of thread ("" for none). What the call
// said of who asks (its origin, its view) is gone, so that nothing which reads that can take it
// for the user, the window, a page or a plugin. What it said it is about stays.
func (c Context) ByAgent(thread string) Context {
	c.Window, c.Agent, c.Thread = false, true, thread
	c.Origin, c.ActiveView, c.AfterClick = OriginCLI, "", false
	c.Plugin, c.PageName, c.PageThread = "", "", ""
	return c
}

// asker is only who asks, for a command that runs another one about something else.
func (c Context) asker() Context {
	return Context{ActiveView: c.ActiveView, Origin: c.Origin, Window: c.Window, Agent: c.Agent, Thread: c.Thread, Search: c.Search,
		Plugin: c.Plugin, PageName: c.PageName, PageThread: c.PageThread}
}

// callerThread is CallerThreadID for a call as it came in.
func (c Context) callerThread() string {
	if c.Agent {
		return c.Thread
	}
	return c.ActiveThreadID
}

// The Origins a call can have besides the unset one, which is the app's own controls.
const (
	OriginPage   = v1.CallOrigin_CALL_ORIGIN_PAGE
	OriginPlugin = v1.CallOrigin_CALL_ORIGIN_PLUGIN
	OriginCLI    = v1.CallOrigin_CALL_ORIGIN_CLI
	// OriginUnknown is never on the wire: internal/api gives it to a call that names no
	// origin and no view, and to a page's that names no file, so such a call is not taken
	// for the app, a CLI or a trusted page (Unnamed).
	OriginUnknown v1.CallOrigin = -1

	originApp = v1.CallOrigin_CALL_ORIGIN_UNSPECIFIED
)

// FromUser reports whether the user asked in person: from the app's own controls or a
// CLI outside a thread, not a page, a plugin or a thread's CLI (ActiveView is empty only
// from a CLI or a page). That it is no agent is known from its credential; the rest is what
// the caller says. Only Run sees CallerThreadID.
func (c Context) FromUser() bool {
	return !c.Agent && (c.Origin == originApp || c.Origin == OriginCLI) && (c.ActiveView != "" || c.CallerThreadID == "")
}

// ByUser reports whether the user asked, for what is the user's alone: the window's own controls
// or a CLI that no thread runs. FromUser also takes the word of a caller that says it is a
// window; this wants the window's credential.
func (c Context) ByUser() bool {
	return c.FromWindow() || !c.Agent && c.Origin == OriginCLI && c.CallerThreadID == ""
}

// AskingThread is the thread whose own CLI asked, or "". What it opens waits until it, or the
// tab's thread, is on screen (layout.OpenSurface.By). A page or a plugin is not one: the user is
// looking at the page that asks.
func (c Context) AskingThread() string {
	if c.FromUser() || c.Origin == OriginPage || c.Origin == OriginPlugin {
		return ""
	}
	return c.CallerThreadID
}

// FromWindow reports whether a window's own controls asked (its keys, palette or buttons). It
// takes the window's credential: a process that has another one, or none, is not a window,
// whatever it says. The window says itself what it does for a page or a plugin, which are not.
func (c Context) FromWindow() bool {
	return c.Window && c.Origin == originApp && c.ActiveView != ""
}

// SenderThread is the thread that a message, a stop or a request comes from; "" for the user or
// a plugin. It is the thread whose credential the call has, or whose page the window shows, so
// a caller cannot name another one.
func (c Context) SenderThread() string {
	if c.Thread == "" && c.Window && c.Origin == OriginPage {
		return c.CallerThreadID
	}
	return c.Thread
}

// ContextField names a Context field an argument can default from.
type ContextField int

const (
	// NoContext means the argument has no context default.
	NoContext ContextField = iota
	// ContextTerminal is Context.ActiveTerminalID.
	ContextTerminal
	// ContextThread is Context.ActiveThreadID.
	ContextThread
	// ContextProject is Context.ActiveProjectID.
	ContextProject
	// ContextWorktree is Context.ActiveWorktreePath.
	ContextWorktree
	// ContextPullRequest is Context.ActivePullRequest ("owner/name#123"). An explicit
	// value is checked and spelled as ParsePullRequestRef has it.
	ContextPullRequest
	// ContextWorkspace is Context.ActiveWorkspaceID.
	ContextWorkspace
)

// Get returns field f of c.
func (c Context) Get(f ContextField) string {
	switch f {
	case ContextTerminal:
		return c.ActiveTerminalID
	case ContextThread:
		return c.ActiveThreadID
	case ContextProject:
		return c.ActiveProjectID
	case ContextWorktree:
		return c.ActiveWorktreePath
	case ContextPullRequest:
		return c.ActivePullRequest
	case ContextWorkspace:
		return c.ActiveWorkspaceID
	default:
		return ""
	}
}

// With returns a copy of c with field f set to v.
func (c Context) With(f ContextField, v string) Context {
	switch f {
	case ContextTerminal:
		c.ActiveTerminalID = v
	case ContextThread:
		c.ActiveThreadID = v
	case ContextProject:
		c.ActiveProjectID = v
	case ContextWorktree:
		c.ActiveWorktreePath = v
	case ContextPullRequest:
		c.ActivePullRequest = v
	case ContextWorkspace:
		c.ActiveWorkspaceID = v
	}
	return c
}

// Describe returns a phrase for help text, e.g. "the active terminal".
func (f ContextField) Describe() string {
	switch f {
	case ContextTerminal:
		return "the active terminal"
	case ContextThread:
		return "the active thread"
	case ContextProject:
		return "the active project"
	case ContextWorktree:
		return "the active worktree"
	case ContextPullRequest:
		return "the pull request tab, else the active thread's pull request"
	case ContextWorkspace:
		return "the active workspace"
	default:
		return ""
	}
}

// Result is what a command returns to its caller.
type Result struct {
	// Message is shown in the palette toast or printed by the CLI. May be empty.
	Message string
	// JSON is an optional structured result, printed by the CLI with --json. It is
	// encoded with protojson when it is a proto.Message and encoding/json otherwise.
	JSON any
	// ExitCode is the exit code of a command that failed and has a result all the same: 1
	// for its own failure, else that of the program it ran (action.run --wait). The CLI
	// exits with it, and its --json gives the result as the failure's data. The palette
	// ignores it.
	ExitCode int
	// Warnings are notes about the result: the CLI prints each to stderr as a
	// "warning: " line, keeping stdout the result. The palette ignores them.
	Warnings []string
	// LayoutRevision is the layout's revision with the change that the command made in it, 0
	// for none. Only the app's window reads it: it waits for the change to arrive.
	LayoutRevision int64
	// LayoutTab is the tab of that change, the one it opened, moved or focused: for the app's
	// window, which needs it from a command whose JSON is a page's (composer.open).
	LayoutTab string
	// Undo is how the change can be taken back (undo.run), which the registry sets for a command
	// that declares one (Command.Undo); nil for none. It is beside the JSON, not in it, because
	// the same record is also given by reads that have no undo.
	Undo *pageapi.Undo
	// panel is where a command that gives a page's NavigationResult placed its tab, for tests.
	panel *PanelResult
}

// NamePattern is the required shape of command names: lowercase dotted segments, at
// least two, e.g. "terminal.new", "git.branch.delete". Segments after the first may be
// kebab-case ("thread.pass-up"), which the CLI accepts as a word as it is.
var NamePattern = regexp.MustCompile(`^[a-z]+(\.[a-z][a-z0-9]*(-[a-z0-9]+)*)+$`)

// argNamePattern is the required shape of argument names. Kebab-case, so names map
// one-to-one onto CLI flags (--delete-branch).
var argNamePattern = regexp.MustCompile(`^[a-z][a-z0-9]*(-[a-z0-9]+)*$`)

// ReservedArgNames are CLI flags every generated verb has; commands may not use them, nor any
// that starts with "context-": those say what the caller is looking at (--context-thread).
var ReservedArgNames = []string{
	"json", "help", "h", "yes",
}

// Sentinel errors. Use errors.Is; internal/api maps them to Connect codes.
var (
	// ErrInvalidCommand is returned by Register for a malformed Command.
	ErrInvalidCommand = errors.New("invalid command")
	// ErrDuplicate is returned by Register when the name is taken.
	ErrDuplicate = errors.New("duplicate command")
	// ErrUnknownCommand is returned by Invoke for an unregistered name.
	ErrUnknownCommand = errors.New("unknown command")
	// ErrNotApplicable is a refusal that the same call would always get, until what it names or
	// comes from changes: Invoke's when the command's When is false (with WhenUnknown false), and
	// a caller's that may not make the call. A page and the CLI get not-applicable. NotApplicable
	// makes one with the reason as its words. It is refuse's, which a store's refusal matches too.
	ErrNotApplicable = refuse.ErrNotApplicable
	// ErrUnavailable is a refusal that may pass while the call stays the same: no window to ask
	// in, a plugin that does not run, what When depends on not known yet. A page and a watch may
	// try it again by themselves (pageapi.Unavailable), so in this package only Passing makes one
	// (cmd/codelint). It is refuse's, which a store's passing refusal matches too.
	ErrUnavailable = refuse.ErrPassing
	// ErrInvalidArgs is wrapped by every *ArgError.
	ErrInvalidArgs = errors.New("invalid arguments")
)

// validate checks c's static shape.
func (c *Command) validate() error {
	invalid := func(format string, a ...any) error {
		return fmt.Errorf("%w %q: %s", ErrInvalidCommand, c.Name, fmt.Sprintf(format, a...))
	}
	if !NamePattern.MatchString(c.Name) {
		return invalid("name must match %s", NamePattern)
	}
	if c.Title == "" {
		return invalid("title is required")
	}
	if c.Category == "" {
		return invalid("category is required")
	}
	if c.Run == nil {
		return invalid("Run is required")
	}
	seen := make(map[string]bool, len(c.Args))
	for i, a := range c.Args {
		if err := a.validate(); err != nil {
			return invalid("arg %q: %v", a.Name, err)
		}
		if a.Rest && slices.ContainsFunc(c.Args[i+1:], func(b ArgSpec) bool { return b.Positional }) {
			return invalid("arg %q takes the rest of the words but is not the last positional arg", a.Name)
		}
		// Repeatable positionals at the end take the words in turn (ArgSpec.Repeatable).
		if a.Positional && a.Repeatable && slices.ContainsFunc(c.Args[i+1:], func(b ArgSpec) bool { return b.Positional && (!b.Repeatable || b.Type != String || a.Type != String) }) {
			return invalid("arg %q takes every word left but is not the last positional arg", a.Name)
		}
		if seen[a.Name] {
			return invalid("arg %q declared twice", a.Name)
		}
		for _, n := range a.ThreadEnvUnless {
			if n == a.Name || !slices.ContainsFunc(c.Args, func(b ArgSpec) bool { return b.Name == n }) {
				return invalid("arg %q gives way to %q, which is no other arg of the command", a.Name, n)
			}
		}
		seen[a.Name] = true
	}
	if slices.Contains(c.Keybindings, "") {
		return invalid("empty keybinding")
	}
	if c.NoKeybinding && len(c.Keybindings) > 0 {
		return invalid("NoKeybinding with default keybindings")
	}
	if err := c.validateRows(); err != nil {
		return invalid("%v", err)
	}
	if err := validateConfirm(c.Confirm, c.Args); err != nil {
		return invalid("%v", err)
	}
	if err := validateConfirm(c.ConfirmDetail, c.Args); err != nil {
		return invalid("%v", err)
	}
	if c.ConfirmDetail != "" && c.Confirm == "" {
		return invalid("ConfirmDetail without Confirm")
	}
	if err := c.validateInternal(); err != nil {
		return invalid("%v", err)
	}
	if err := c.validateUndo(); err != nil {
		return invalid("%v", err)
	}
	if c.BindConfirm != "" {
		i := slices.IndexFunc(c.Args, func(a ArgSpec) bool { return a.Name == c.BindConfirm })
		if c.Confirm == "" || i < 0 || c.Args[i].Internal != ForQuestion {
			return invalid("BindConfirm %q must name a ForQuestion arg of a command with Confirm", c.BindConfirm)
		}
	}
	if c.ConfirmBind != nil && c.BindConfirm == "" {
		return invalid("ConfirmBind without BindConfirm")
	}
	if c.AskedAgain != nil && c.BindConfirm == "" {
		return invalid("AskedAgain without BindConfirm")
	}
	if c.AsksUnsandboxed && c.Asks == nil {
		return invalid("AsksUnsandboxed without Asks")
	}
	if c.SpeaksForUser && (c.Confirm == "" || c.Asks != nil) {
		return invalid("SpeaksForUser needs Confirm, whose question it asks, and no Asks of its own")
	}
	if c.CallersOwn != nil && !c.SpeaksForUser {
		return invalid("CallersOwn without SpeaksForUser")
	}
	if c.CardQuestion != nil && !c.SpeaksForUser {
		return invalid("CardQuestion without SpeaksForUser")
	}
	if c.Consent && c.Confirm == "" {
		return invalid("Consent without Confirm")
	}
	if c.ConsentParts != nil && !c.Consent {
		return invalid("ConsentParts without Consent")
	}
	if c.ConfirmLabel != "" && c.Confirm == "" {
		return invalid("ConfirmLabel without Confirm")
	}
	if c.DynamicConfirmLabel != nil && c.ConfirmLabel == "" {
		return invalid("DynamicConfirmLabel without ConfirmLabel")
	}
	if c.ConfirmTone != "" && (c.Confirm == "" || !slices.Contains(confirmTones, c.ConfirmTone)) {
		return invalid("ConfirmTone %q needs Confirm and must be one of %v", c.ConfirmTone, confirmTones)
	}
	return nil
}

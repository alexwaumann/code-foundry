package command

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/model"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/publicvalue"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Threads: the thread.* commands drive a thread's Claude, which runs headless, and read
// the conversation the daemon records as items.

// RespondThreadParams is what Thread.Respond takes.
type RespondThreadParams struct {
	ThreadID  string
	RequestID string
	Decision  v1.ThreadDecision
	// A question's answers (required to allow one): question -> chosen label(s).
	Answers map[string]string
	// DENY: the user's reason. Claude sees it inside Claude Code's own rejection text
	// ("The user doesn't want to proceed with this tool use. … the user said: <message>");
	// without one, the plain rejection ("… STOP what you are doing and wait for the user to
	// tell you how to proceed."). A question is denied (skipped) the same way.
	Message string
	// DENY: also stop the turn.
	Interrupt bool
}

// WaitThreadParams is what Thread.Wait takes.
type WaitThreadParams struct {
	ID    string
	Until v1.ThreadWaitCondition
	// How long to wait. Zero: until the call is cancelled.
	Timeout time.Duration
	// An item of the thread (its id, or its ordinal in decimal): the condition counts
	// only once Claude has reacted after that item, that is once a top-level turn end,
	// error, permission request or question item follows it. Waiting with after set to a
	// message just sent therefore never returns for the status of the turn before it.
	// NOT_FOUND for an id that is not the thread's. Empty: the thread's latest top-level
	// user message (a wake message included), so a wait right after a send is race-free;
	// no check for a thread with no message.
	After string
	// The thread waiting, when a thread is. A thread it created that asks it something
	// (Ask) while it waits ends the wait: its wake would queue behind this very call.
	ByThreadID string
}

// WaitThreadResult is what Thread.Wait gives.
type WaitThreadResult struct {
	// The thread when the condition held, or when the timeout passed.
	Thread *v1.Thread
	// The timeout passed before the condition held; thread is the current record.
	TimedOut bool
	// The thread was removed, before the wait or while it waited (a thread being removed
	// meets no condition): thread is unset and this is what is known of it.
	Removed *v1.RemovedThread
	// A thread ByThreadID created asked it something: the wait ended early, and thread
	// is the waited-on thread as it is now, its condition not met.
	Asked *v1.ThreadAsk
	// What the thread said last in its latest turn, as a wake's LastMessage carries it:
	// its last top-level assistant text, cut at 16 Ki characters with a note saying where
	// the rest is. Set only when the condition held and the thread is idle by the IDLE
	// condition's rule (no pending prompt or question), and that turn said something.
	LastMessage string
}

// SendThreadMessageParams is what Thread.Send takes.
type SendThreadMessageParams struct {
	ThreadID string
	// As typed; "@cf-file://<project id>/<path>" tags become absolute paths for Claude.
	Text string
	// StageAttachment paths.
	Attachments []string
	// The composer's text (UserMessageItem.ComposerText), kept on the item for display.
	ComposerText string
	// The thread that sends it (the CLI sends $CODE_FOUNDRY_THREAD); empty for the user.
	// Kept on the item, so prompt history (ListPrompts) leaves the message out. Only the
	// user's message (none) ends a snooze; a thread's leaves the thread snoozed, and is
	// FAILED_PRECONDITION on an archived thread it did not create.
	ByThreadID string
	// A send ByThreadID to a thread whose --notify subscription from it ended (the thread
	// finished) subscribes it again the same way, armed on this message; true opts out
	// (thread send --notify=false, and --wait, which waits instead), and a wanted reply sets
	// up no wake for its answer.
	NoNotify bool
	// Required when ByThreadID is another thread than ThreadID (INVALID_ARGUMENT
	// without): WANTED when the sender needs the answer (woken by it), NONE for an
	// instruction, a hand-off or information (the receiver does not confirm or report back;
	// no --notify renewal). Ignored on the user's messages.
	Reply v1.ReplyMark
}

// ArchiveThreadResult is what Thread.Archive gives.
type ArchiveThreadResult struct {
	Thread *v1.Thread
	// The thread asked this of itself mid-turn: it is archived when the turn ends, so
	// thread is as it is now.
	Deferred bool
}

// CancelThreadSetupResult is what Thread.CancelSetup gives.
type CancelThreadSetupResult struct {
	Thread *v1.Thread
	// Worktrees the setup made that stayed for the work in them; a thread sharing one is not
	// counted.
	KeptWorktrees []string
}

// MoveThreadParams is what Thread.Move takes.
type MoveThreadParams struct {
	ID string
	// The project (id or name); with WorkspaceID the primary: a member, or "workspace"
	// for the workspace's folder (default: the workspace's default primary).
	ProjectID string
	// An existing checkout of the project to run in (in place).
	WorktreePath string
	// The workspace (id or name): its members are the thread's projects.
	WorkspaceID string
	// A new worktree: on a new branch named from the conversation (BaseRef, the
	// composer's "Branch from"), or on an existing branch (branch; BaseRef ignored),
	// made when missing.
	NewWorktree *v1.NewWorktree
	// The project's folder (each member's own checkout), no worktree. Not with
	// NewWorktree. Neither, nor WorktreePath: threads.DefaultWorktree decides.
	CheckoutMode bool
}

// MoveThreadResult is what Thread.Move gives.
type MoveThreadResult struct {
	// The thread: moved, or with PendingMove set while a running turn holds the move.
	Thread *v1.Thread
	// What the placement did with the primary, as CreateThreadResult's fields.
	MadeWorktree     bool
	MadeBranch       bool
	ExistingWorktree bool
	SharedWith       string
	// Collision hints, as CreateThreadResult.hints.
	Hints []string
}

// CreateThreadParams is what Thread.Create takes.
type CreateThreadParams struct {
	ProjectID    string
	WorktreePath string
	Model        string
	Effort       string
	// Optional explicit name; disables auto-naming.
	Name string
	// Optional first prompt, sent as the thread's first user message once Claude has
	// started (attachments as image or document blocks).
	InitialPrompt  string
	PermissionMode v1.PermissionMode
	// When set, Create makes a new worktree for the thread before claude starts and
	// WorktreePath is ignored. The branch is cf/<slug>, the slug of the explicit name,
	// else of the title named from InitialPrompt (bounded wait), else cf/<thread id>.
	NewWorktree *v1.NewWorktree
	// Paths returned by StageAttachment, appended to InitialPrompt.
	Attachments []string
	// Workspace (id or name) the thread references (Thread.WorkspaceID): its instructions
	// and skills reach the thread. Without ProjectIDs its members are the set. The primary
	// is ProjectID, else the workspace's DefaultPrimary, else the first member;
	// "workspace" as ProjectID (or as the default) runs the thread in the workspace's
	// managed dir, or its root when it has one, with every member as an --add-dir.
	WorkspaceID string
	// The composer's text of InitialPrompt, kept on the first user message for display
	// (ThreadItem UserMessageItem.ComposerText).
	ComposerPrompt string
	// When set, the thread has no project: it runs in the daemon's home directory with an
	// empty ProjectID and WorkspaceID (see the ownership rule on Thread). Exclusive with
	// ProjectID, WorktreePath, NewWorktree and WorkspaceID
	// (InvalidArgument). RunIn refuses such a thread; Fork keeps its cwd.
	NoProject bool
	// The thread whose agent asks for this one (Thread.CreatedBy); it must exist
	// (INVALID_ARGUMENT otherwise). The CLI sends $CODE_FOUNDRY_THREAD; the GUI never
	// sets it. The daemon writes a "Created by <name> · brief: <brief>" note as the new
	// thread's first item.
	CreatedBy string
	// Thread.brief: trimmed, at most 500 characters (INVALID_ARGUMENT otherwise).
	Brief string
	// Thread.labels: each validated (lowercased first), then deduplicated and sorted.
	Labels []string
	// Thread.BudgetUSD; 0 for none, never negative.
	BudgetUSD float64
	// With CreatedBy: also subscribe the creator to the new thread, condition SETTLED,
	// repeat (Thread.Subscribe), so the creator's agent is woken when the new thread
	// settles, until a wake reports it finished a turn: then the subscription ends, and the
	// creator's next send to it subscribes it again (SendThreadMessageParams.NoNotify;
	// ThreadSubscription.args "until": "finished"). INVALID_ARGUMENT without CreatedBy.
	Notify bool
	// Implies notify: the creator's wake waits until every thread of this group settled, and
	// comes at once for one that failed or needs it.
	NotifyGroup string
	// With notify: the subscription does not end when the thread finishes; it wakes the
	// creator each time the thread settles until it is archived (Ember's workers).
	NotifyRepeat bool
	// An idempotency key (at most 128 characters): a Create with a key its creator
	// (CreatedBy, or the user when empty) already used within the last 24 hours returns
	// the thread that first Create made (CreateThreadResult.reused) and starts nothing;
	// the repeat's other fields are ignored. A Create still making the thread for the
	// key is waited for. Persisted (a removed thread forgets its key).
	RequestID string
	// model (effort) was filled from the user's settings, not chosen: the CLI's thread.new
	// without --model (--effort) sets it. A thread Ember (or a thread below it) creates then
	// runs on Ember's worker model (effort) instead, as with an empty one. An explicit model
	// always wins.
	ModelDefaulted  bool
	EffortDefaulted bool
	// Appended to Claude's system prompt on every spawn of the thread (Thread's own append,
	// as ReseedThreadParams.SystemPromptAppend sets it): context the model needs that is
	// not the user's words, so it stays out of the first message (theme.ask's "the user
	// asked on the Themes page"). At most 64 KiB, no NUL. Empty: none.
	SystemPromptAppend string
	// The project set (id, name when unique, or an absolute path inside one; with
	// NewWorktree "<project>:<base ref>" gives that member its own base). ProjectID,
	// when set, is the primary and must be in it; otherwise the first listed is. Every
	// member's checkout is derived (Thread): with NewWorktree, a worktree on one new
	// branch in every git member, made in parallel (one failure fails the Create, naming
	// the project). Empty: ProjectID's alone, or a copied thread's (LikeThreadID, or the
	// creating thread, or WorkspaceID's members). Not with NoProject.
	ProjectIDs []string
	// Copy the project set, branch, primary, workspace reference and mode from this
	// thread ("New thread on this branch"): ProjectIDs narrows the set, ProjectID picks
	// the primary (it must be in the set), NewWorktree or NewBranch branches off,
	// CheckoutMode leaves worktree mode. Without it, a Create with CreatedBy copies the
	// same from its creator unless ProjectID or WorktreePath name a place outside the
	// creator's set.
	LikeThreadID string
	// With LikeThreadID (or a creating thread with a project): a new branch for the same
	// set, in worktree mode, named as NewWorktree's.
	NewBranch bool
	// Run every member in its own checkout even when the copied thread is in worktree mode
	// (thread new --new-worktree=false). Not with NewWorktree or NewBranch.
	CheckoutMode bool
	// Return as soon as the thread exists, its message in the timeline, and do the slow
	// part (naming, fetches, worktrees, starting Claude) in the background: Thread.setup
	// follows it, and a failure is the thread's (setup FAILED, status ERROR), not this
	// call's. Refusals that need no slow work still fail the call, with no thread made.
	// The reply's hints and made_*, ExistingWorktree, SharedWith and
	// WorktreeModeDropped are empty: they are not known yet. Without it the call waits
	// for the same work and a failure leaves no thread behind.
	BackgroundSetup bool
	// The composer's draft, opaque to the daemon and kept with the setup until it ends, so
	// a failed setup can hand it back. At most 1 MiB. Set by the GUI.
	DraftJSON string
}

// CreateThreadResult is what Thread.Create gives.
type CreateThreadResult struct {
	Thread *v1.Thread
	// The RequestID was seen before: thread is the one made then; nothing new started.
	Reused bool
	// Collision hints, one line each, never a refusal: a member checkout another thread
	// that is not archived also has ("<name> @ <branch> is also open in <thread>"), or in
	// worktree mode a plain-folder member another thread also works in ("<name> is a
	// folder, not a repo: thread <thread> also works there"). The CLI prints them on
	// stderr.
	Hints []string
	// What the placement did with the primary, for the CLI's summary (not set when
	// reused). MadeWorktree: this create made the primary's worktree (from
	// thread.BaseRef). ExistingWorktree: it existed and is reused; SharedWith is then
	// another thread that is not archived with it as a checkout ("<name> (<id>)"), empty
	// when none. Neither: the primary is not a worktree (a folder, a workspace's folder,
	// a checkout-mode checkout).
	MadeWorktree     bool
	ExistingWorktree bool
	SharedWith       string
	// The copied thread works in worktrees, but the projects given have no git, so this
	// one runs in their folders (checkout mode).
	WorktreeModeDropped bool
	// With MadeWorktree: its branch was made too (from thread.BaseRef); false: an
	// existing branch, local or origin's, was checked out.
	MadeBranch bool
}

// DiscardThreadSetupResult is what Thread.DiscardSetup gives.
type DiscardThreadSetupResult struct {
	// CreateThreadParams.DraftJSON, as it came.
	DraftJSON string
	// Why the setup failed; empty after a cancel.
	Error string
	// The first message; unset for a thread created without one.
	First *v1.ThreadSetupMessage
	// The messages sent behind it, in order.
	Queued []*v1.ThreadSetupMessage
	// As CancelThreadSetupResult.KeptWorktrees.
	KeptWorktrees []string
}

// SnoozeThreadParams is what Thread.Snooze takes.
type SnoozeThreadParams struct {
	ID string
	// When the thread wakes; must be in the future. Zero (without save) unsnoozes.
	Until time.Time
	// Save the thread for later: a snooze with no wake time (Thread.SavedAt). Not with
	// until (INVALID_ARGUMENT).
	Save bool
	// The thread that asks for it, as ArchiveThreadParams.ByThreadID. A snooze is never
	// deferred: it cuts nothing off. A thread may unsnooze, or snooze an archived thread (which
	// unarchives it), only when it created that thread (FAILED_PRECONDITION otherwise).
	ByThreadID string
	// Snooze until an event instead of a time: the snooze ends when it happens, or when it
	// can no longer happen. Not with until or save (INVALID_ARGUMENT). An event that already
	// happened is FAILED_PRECONDITION.
	Event *v1.SnoozeEvent
}

// SnoozeThreadResult is what Thread.Snooze gives.
type SnoozeThreadResult struct {
	Thread *v1.Thread
	// Always false since a snooze stops nothing; it was true when a thread snoozing
	// itself mid-turn waited for the turn's end.
	Deferred bool
}

// ThreadBackend is what the thread.* commands need of internal/api's Thread.
type ThreadBackend interface {
	// The lifecycle (commands_thread_lifecycle.go and the thread.pin, thread.archive,
	// thread.snooze and thread.run-in files).
	Create(context.Context, CreateThreadParams) (*CreateThreadResult, error)
	Fork(ctx context.Context, id, name, at string) (*v1.Thread, error)
	List(context.Context, *connect.Request[v1.ListThreadsRequest]) (*connect.Response[v1.ListThreadsResponse], error)
	Get(ctx context.Context, id string, withDetail bool) (*v1.Thread, error)
	Rename(ctx context.Context, id, name string) (*v1.Thread, error)
	RegenerateName(ctx context.Context, id string) (*v1.Thread, error)
	Remove(ctx context.Context, id string) error
	RetrySetup(ctx context.Context, id, byThreadID string) (*v1.Thread, error)
	CancelSetup(ctx context.Context, id string) (*CancelThreadSetupResult, error)
	DiscardSetup(ctx context.Context, id string) (*DiscardThreadSetupResult, error)
	RunIn(ctx context.Context, id, projectID, worktreePath string) (*v1.Thread, error)
	Move(context.Context, MoveThreadParams) (*MoveThreadResult, error)
	Pin(ctx context.Context, id string, pinned bool, byThreadID string) (*v1.Thread, error)
	Archive(ctx context.Context, id string, archived bool, byThreadID string) (*ArchiveThreadResult, error)
	Snooze(context.Context, SnoozeThreadParams) (*SnoozeThreadResult, error)
	SnoozeEvents(ctx context.Context, id string) (*v1.SnoozeEventsResponse, error)
	// The conversation.
	ListItems(context.Context, *connect.Request[v1.ListThreadItemsRequest]) (*connect.Response[v1.ListThreadItemsResponse], error)
	Send(context.Context, SendThreadMessageParams) (*v1.ThreadItem, error)
	Compact(ctx context.Context, threadID string) (*v1.ThreadItem, error)
	Respond(context.Context, RespondThreadParams) (*v1.ThreadItem, error)
	Interrupt(ctx context.Context, threadID, byThreadID string) error
	SetModel(ctx context.Context, threadID, model string) (*v1.Thread, error)
	SetPermissionMode(ctx context.Context, threadID string, permissionMode v1.PermissionMode) (*v1.Thread, error)
	SetEffort(ctx context.Context, threadID, effort string) (*v1.Thread, error)
	// Wait backs thread.wait (commands_thread_wait.go).
	Wait(context.Context, WaitThreadParams) (*WaitThreadResult, error)
	// McpBackend backs thread.mcp and thread.mcp-reconnect (commands_mcp.go).
	McpBackend
	// SlashBackend backs thread.commands (commands_slash.go).
	SlashBackend
	// MetadataBackend backs thread.label, thread.report and thread.budget
	// (commands_thread_metadata.go).
	MetadataBackend
	// SubscriptionBackend backs thread.subscribe, thread.unsubscribe and
	// thread.subscriptions (commands_thread_subscribe.go).
	SubscriptionBackend
	// RestartBackend backs thread.restart (commands_thread_restart.go).
	RestartBackend
	// ShellBackend backs thread.shell.stop (commands_thread_shell.go).
	ShellBackend
	// UnsnoozeBackend backs thread.unsnooze (commands_thread_unsnooze.go).
	UnsnoozeBackend
	// UnreadBackend backs thread.unread (commands_thread_unread.go).
	UnreadBackend
	// PassUpBackend backs thread.pass-up (commands_thread_passup.go).
	PassUpBackend
	// StopWaitingBackend backs thread.stop-waiting (commands_thread_stop_waiting.go).
	StopWaitingBackend
	// WorkspaceRefBackend backs thread.workspace (commands_thread_workspace.go).
	WorkspaceRefBackend
	// ProjectSetBackend backs thread.project.add and thread.project.remove
	// (commands_thread_project.go).
	ProjectSetBackend
	// PullRequestLinkBackend backs thread.pr.link (commands_thread_prlink.go).
	PullRequestLinkBackend
	// PullRequestTaskBackend backs pr.task's forward (commands_prtask_forward.go).
	PullRequestTaskBackend
	// ReseedBackend backs thread.reseed (commands_thread_reseed.go).
	ReseedBackend
	// ThemeCardShower backs theme.save's card (commands_theme_card.go).
	ThemeCardShower
	// CheckoutsBackend backs thread.checkouts (commands_thread_checkouts.go).
	CheckoutsBackend
	// AttachmentBackend stages the files of thread.send and thread.new
	// (commands_thread_attachments.go).
	AttachmentBackend
	// PromptsBackend backs thread.prompts (commands_thread_prompts.go).
	PromptsBackend
	// SearchBackend backs thread.search (commands_thread_search.go).
	SearchBackend
	// MessageBackend backs thread.message.cancel and thread.message.resend
	// (commands_thread_message.go).
	MessageBackend
}

// threadRecord is the --json of a command that prints a thread, as thread.get does.
var threadRecord = reflect.TypeFor[pageapi.ThreadSummary]()

// respondSettle is how long thread.respond (from the CLI) waits for Claude's next
// request or the turn's end before it names what is still pending.
const respondSettle = 500 * time.Millisecond

// ThreadDecisions are thread.respond's decision values.
var ThreadDecisions = []string{"allow", "allow-session", "deny"}

var threadDecisions = map[string]v1.ThreadDecision{
	"allow":         v1.ThreadDecision_THREAD_DECISION_ALLOW,
	"allow-session": v1.ThreadDecision_THREAD_DECISION_ALLOW_FOR_SESSION,
	"deny":          v1.ThreadDecision_THREAD_DECISION_DENY,
}

// RegisterThread registers thread.send, thread.compact, thread.respond, thread.interrupt,
// thread.message.cancel, thread.message.resend, thread.read, thread.set-model, thread.set-mode, thread.set-effort, thread.wait,
// thread.subscribe, thread.unsubscribe and thread.subscriptions.
func RegisterThread(r *Registry, b ThreadBackend) error {
	idArg := ArgSpec{Name: "id", Type: String, Required: true, Context: ContextThread, ID: ThreadID, Description: "Thread id" + IDHelp}
	if b != nil {
		r.SetIDLister(ThreadID, threadIDs(b))
		r.SetIDFallback(ThreadID, removedThreadIDs(b))
		r.SetIDLister(SubscriptionID, subscriptionIDs(b))
	}
	return r.RegisterAll(needs(b,
		Command{
			Name:      "thread.send",
			JSON:      reflect.TypeFor[ThreadSent](),
			NoPalette: true,
			Title:     "Send to Thread",
			Description: "Send a message to a thread, also while it works: Claude picks it up mid-turn. " +
				"A thread whose Claude is not running starts with it. During a setup it waits behind the first prompt; " +
				"after a failed or canceled setup it tries the setup again. " +
				"From a thread: a snoozed thread gets it and stays snoozed; an archived thread it did not create refuses it (read it, or ask the user). " +
				"From a thread to another thread, reply is required: wanted when you need its answer (you are woken when it answers; do not poll), " +
				"none for an instruction, a hand-off or information (it does not confirm or report back, and you do not hear back).",
			Category: "Thread",
			Args: []ArgSpec{
				idArg,
				{Name: "text", Type: String, Required: true, Positional: true, FileOrStdin: true, Description: "The message" + FileInput},
				attachmentsArg,
				{Name: "composer-text", Type: String, Internal: ForWindow, Description: "The GUI composer's text with its tag tokens, kept on the message for display"},
				{Name: "wait", Type: Bool, Description: "Then wait like thread.wait until Claude has answered it and the thread settled"},
				withDefault(ArgSpec{Name: "for", Type: String, Description: "With wait: how long to wait at most, as thread.wait's for"},
					waitForArg.Default),
				{Name: "notify", Type: Bool, Default: "true", Description: "When your thread's --notify subscription to the thread ended with its finish, subscribe it again, " +
					"so the answer wakes it (=false: no; never with wait, which waits instead, or reply none)"},
				{Name: "reply", Type: Enum, Enum: ReplyMarks, Description: "Required from a thread to another thread: wanted (a question, or a request whose result " +
					"you need: it answers once and that wakes you) or none (an instruction, a hand-off or information: it does not confirm or report back). " +
					"wait implies wanted. The user's own messages take none"},
			},
			When: hasThread,
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				if err := notSelfSend(uctx, a); err != nil {
					return Result{}, err
				}
				var limit time.Duration
				if a.Bool("wait") {
					var err error
					if limit, err = waitLimit(a); err != nil {
						return Result{}, err
					}
				}
				// Inside a thread the message is that thread's, not the user's: prompt history
				// leaves it out, and what it may do to a snoozed or archived thread hangs on it.
				by := uctx.SenderThread()
				reply := a.String("reply")
				if a.Bool("wait") {
					if reply == "none" {
						return Result{}, InvalidArg("reply", "--wait waits for its answer, so it goes with --reply wanted (or none given), not none")
					}
					reply = "wanted"
				}
				attachments, err := stageAttachments(ctx, b, a)
				if err != nil {
					return Result{}, err
				}
				res, err := b.Send(ctx, SendThreadMessageParams{
					ThreadID: a.String("id"), Text: a.String("text"), Attachments: attachments,
					ComposerText: a.String("composer-text"), ByThreadID: by,
					NoNotify: !a.Bool("notify") || a.Bool("wait"), Reply: replyMarks[reply],
				})
				if r, ok := removedFrom(err); ok {
					return Result{}, removedError(r, "") // exit 1, not a usage error
				}
				if err != nil {
					return Result{}, err
				}
				id, item := a.String("id"), res
				sent := "sent to thread " + id
				n := item.GetOrdinal()
				if n > 0 {
					sent += fmt.Sprintf(" (#%d)", n)
				}
				switch marked := item.GetUserMessage().GetReply(); {
				case a.Bool("wait"):
				case marked != v1.ReplyMark_REPLY_MARK_UNSPECIFIED:
					sent += ". " + sentReply(ctx, b, by, id, marked, n)
				case n > 0:
					sent += "; " + sendNext(ctx, b, uctx.CallerThreadID, id, n)
				}
				message := publicrecord.Item(item, true)
				out := ThreadSent{Item: &message}
				if !a.Bool("wait") {
					return Result{Message: sent, JSON: out}, nil
				}
				// Past the message's own item: the status of the turn before it (still
				// "finished" until the new turn's busy is published) does not count.
				res2, err := waitThread(ctx, b, id, "settled", item.GetId(), limit, sent+"; ", by)
				if w, ok := res2.JSON.(ThreadWaited); ok {
					out.ThreadWaited = &w
				}
				res2.JSON = out
				return res2, err
			},
		},
		threadCompact(b, idArg),
		Command{
			Name:      "thread.respond",
			JSON:      reflect.TypeFor[ThreadResponded](),
			NoPalette: true,
			Title:     "Answer Thread Request",
			Description: "Answer a thread's pending permission request (decision) or question (answer). " +
				"Told too little, it answers nothing and lists what is pending. Prints what is still pending.",
			Category:     "Thread",
			NoKeybinding: true,
			Args: []ArgSpec{
				idArg,
				{Name: "decision", Type: Enum, Enum: ThreadDecisions, Positional: true,
					Description: "allow, allow-session (allow and keep Claude's suggested rule for the session), or deny (required without answer)"},
				{Name: "request", Type: String, Description: "Request id (required while several are pending)"},
				{Name: "answer", Type: String, Description: `A question's answer: an option label (one question) or {"question": "label", ...}`},
				{Name: "message", Type: String, FileOrStdin: true, Description: "With deny: the reason Claude sees (@<path>: read from that file, -: stdin)"},
				{Name: "interrupt", Type: Bool, Description: "With deny: also stop the turn"},
			},
			When: hasThread,
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				id := a.String("id")
				items, err := b.ListItems(ctx, connect.NewRequest(&v1.ListThreadItemsRequest{ThreadId: id}))
				if err != nil {
					return Result{}, err
				}
				snap := items.Msg.GetSnapshot()
				req := a.String("request")
				if !uctx.ByUser() {
					if err := usersOwn(snap, req); err != nil {
						return Result{}, err
					}
				}
				if err := respondArgs(a, snap); err != nil {
					return Result{}, err
				}
				var pending *v1.ThreadPendingRequest
				for _, p := range snap.GetPending() {
					if req == "" || p.GetRequestId() == req { // respondArgs: without req there is at most one
						pending = p
						break
					}
				}
				// An answer alone allows the question: it is what the user would choose in it.
				decision := threadDecisions[cmp.Or(a.String("decision"), "allow")]
				if pending == nil {
					if req == "" {
						// Nothing about the arguments is wrong: the command's own failure, exit 1.
						return Result{}, Failed(fmt.Errorf("thread %s has no pending request", id))
					}
					// Answered or cancelled already (an agent retrying its own answer), or
					// never this thread's.
					if it := requestItem(snap, req); it != nil && requestResolved(it) {
						if a.Has("answer") && it.GetQuestion() == nil {
							return Result{}, noQuestion(req, snap)
						}
						return respondedBefore(snap, threadName(ctx, b, id), it, decision, a.String("answer"))
					}
					return Result{}, InvalidArg("request", "thread %s has no request %s%s", id, req, pendingIDs(snap.GetPending()))
				}
				msg := RespondThreadParams{
					ThreadID: id, RequestID: pending.GetRequestId(), Decision: decision,
					// Trimmed: a reason piped in (--message -) ends with a newline.
					Message: strings.TrimSpace(a.String("message")), Interrupt: a.Bool("interrupt"),
				}
				if a.Has("answer") && !pending.GetQuestion() {
					return Result{}, noQuestion(pending.GetRequestId(), snap)
				}
				if pending.GetQuestion() && msg.Decision != v1.ThreadDecision_THREAD_DECISION_DENY {
					questions := questionTexts(snap, pending.GetItemId())
					if msg.Answers, err = parseAnswers(a.String("answer"), questions); err != nil {
						return Result{}, err
					}
				}
				res, err := b.Respond(ctx, msg)
				if c := connect.CodeOf(err); c == connect.CodeNotFound || c == connect.CodeFailedPrecondition {
					// Resolved between the read above and the answer (another answer, Claude
					// withdrew it, the thread closed): read again and say so as above.
					if again, lerr := b.ListItems(ctx, connect.NewRequest(&v1.ListThreadItemsRequest{ThreadId: id})); lerr == nil {
						snap := again.Msg.GetSnapshot()
						if it := requestItem(snap, pending.GetRequestId()); it != nil && requestResolved(it) {
							return respondedBefore(snap, threadName(ctx, b, id), it, decision, a.String("answer"))
						}
					}
				}
				if err != nil {
					return Result{}, err
				}
				line := fmt.Sprintf("%s: %s", pending.GetSummary(), describeRequest(res))
				if q := res.GetQuestion(); q != nil && len(q.GetAnswers()) > 0 {
					line = answeredLine(q.GetAnswers())
				}
				// What still waits on an answer, so a caller answering one request sees the
				// next without a wake. Claude asks for parallel tool calls one after the
				// other, the next a few ms after an answer (w2a: 15 ms), so a CLI caller
				// (no view in its context) gives the thread respondSettle to react first;
				// the GUI shows the next prompt itself and does not wait.
				if uctx.ActiveView == "" {
					_, _ = b.Wait(ctx, WaitThreadParams{
						ID: id, Until: v1.ThreadWaitCondition_THREAD_WAIT_CONDITION_ATTENTION,
						After: res.GetId(), Timeout: respondSettle,
					})
				}
				out := ThreadResponded{Item: publicrecord.Item(res, true), Pending: []pageapi.PendingRequest{}}
				if after, err := b.ListItems(ctx, connect.NewRequest(&v1.ListThreadItemsRequest{ThreadId: id})); err == nil {
					snap := after.Msg.GetSnapshot()
					line += "; " + stillPending(snap.GetPending(), pending.GetRequestId())
					out.Pending = pendingRecords(snap, threadName(ctx, b, id), pending.GetRequestId())
				}
				return Result{Message: line, JSON: out}, nil
			},
		},
		Command{
			Name:        "thread.interrupt",
			JSON:        NoJSON,
			Title:       "Interrupt Thread",
			Description: "Stop a thread's running turn. Pending requests are withdrawn.",
			Category:    "Thread",
			// No keybinding: Escape (Claude Code's key) stopped turns by accident. The GUI
			// interrupts from the composer's Interrupt button only.
			Args: []ArgSpec{positional(idArg)},
			When: hasThread,
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				// Inside a thread the stopped thread's next message names the thread that
				// stopped it, not the user.
				if err := b.Interrupt(ctx, a.String("id"), uctx.SenderThread()); err != nil {
					return Result{}, err
				}
				return Result{Message: "interrupted thread " + a.String("id")}, nil
			},
		},
		threadMessageCancel(b, idArg),
		threadMessageResend(b, idArg),
		Command{
			Name:        "thread.set-model",
			JSON:        threadRecord,
			Title:       "Set Thread Model",
			Description: "Switch a thread's model from its next request.",
			Category:    "Thread",
			Args: []ArgSpec{
				idArg,
				{Name: "model", Type: Enum, Enum: ThreadModels, Required: true, Positional: true, Description: threadModelHelp},
			},
			When: hasThread,
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				s, err := b.SetModel(ctx, a.String("id"), a.String("model"))
				if err != nil {
					return Result{}, err
				}
				return Result{Message: "thread " + threadLabel(s) + " uses " + model.Label(s.GetModel()), JSON: publicrecord.Thread(s)}, nil
			},
		},
		Command{
			Name:        "thread.set-mode",
			JSON:        threadRecord,
			Title:       "Set Thread Permissions",
			Description: "Switch a thread's permission mode (thread.new's permission): supervised, accept-edits, or auto.",
			Category:    "Thread",
			Args: []ArgSpec{
				idArg,
				{Name: "permission", Type: Enum, Enum: ThreadPermissions, Required: true, Positional: true, Description: "supervised, accept-edits, or auto"},
			},
			When: hasThread,
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				s, err := b.SetPermissionMode(ctx, a.String("id"), threadPermissionModes[a.String("permission")])
				if err != nil {
					return Result{}, err
				}
				return Result{Message: "thread " + threadLabel(s) + " runs " + a.String("permission"), JSON: publicrecord.Thread(s)}, nil
			},
		},
		Command{
			Name:  "thread.set-effort",
			JSON:  threadRecord,
			Title: "Set Thread Reasoning",
			Description: "Change a thread's reasoning level. A running Claude restarts with it (resuming the " +
				"conversation) once idle; a stopped one gets it at its next start.",
			Category: "Thread",
			Args: []ArgSpec{
				idArg,
				{Name: "effort", Type: Enum, Enum: ThreadEfforts, Required: true, Positional: true, Description: "low, medium, high, or xhigh"},
			},
			When: hasThread,
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				s, err := b.SetEffort(ctx, a.String("id"), a.String("effort"))
				if err != nil {
					return Result{}, err
				}
				msg := "thread " + threadLabel(s) + " restarts with reasoning " + s.GetEffort()
				switch {
				case s.GetEffortPending() && onTurn(s):
					msg = "thread " + threadLabel(s) + " switches to reasoning " + s.GetEffort() + " after this turn"
				case notRunning(s):
					msg = "thread " + threadLabel(s) + " uses reasoning " + s.GetEffort() + " from its next message"
				}
				return Result{Message: msg, JSON: publicrecord.Thread(s)}, nil
			},
		},
		threadWait(b, idArg),
		threadRead(b, idArg),
		threadSubscribe(b),
		threadUnsubscribe(b),
		threadSubscriptions(r, b),
	)...)
}

// respondArgs refuses thread.respond's args that do not say what to answer, or how: nothing is
// answered by a default, since what is pending may not be what the caller has in mind. Its error
// lists what is pending in snap, each with the line that answers it.
func respondArgs(a Args, snap *v1.ThreadItemsSnapshot) error {
	refuse := func(arg, format string, args ...any) error {
		return InvalidArg(arg, "%s%s", fmt.Sprintf(format, args...), listed(pendingLines(snap)))
	}
	decision, pending := a.String("decision"), snap.GetPending()
	switch {
	case len(pending) == 0 && a.String("request") == "":
		return nil // the caller says so
	case decision != "deny" && a.Has("message"):
		return refuse("message", "--message is the reason of a deny and never allows a request: give deny with it, or leave it out")
	case decision != "deny" && a.Bool("interrupt"):
		return refuse("interrupt", "--interrupt goes only with deny")
	case decision == "deny" && a.Has("answer"):
		return refuse("answer", "give deny or --answer, not both")
	case decision == "" && !a.Has("answer"):
		return refuse("decision", "say what to answer: allow, allow-session or deny, or --answer for a question")
	case a.String("request") == "" && len(pending) > 1:
		return refuse("request", "%d requests are pending: name the one to answer with --request", len(pending))
	}
	return nil
}

// noQuestion refuses an answer to request, which asks for a permission.
func noQuestion(request string, snap *v1.ThreadItemsSnapshot) error {
	return InvalidArg("answer", "request %s is a permission and takes no --answer: give allow, allow-session or deny%s", request, listed(pendingLines(snap)))
}

// listed are lines under a message; "" for none.
func listed(lines []string) string {
	if len(lines) == 0 {
		return ""
	}
	return "\n" + strings.Join(lines, "\n")
}

// threadName is the name of thread id, "" when it has none or cannot be read.
func threadName(ctx context.Context, b ThreadBackend, id string) string {
	res, err := b.Get(ctx, id, false)
	if err != nil {
		return ""
	}
	return res.GetName()
}

// sendNext is what thread.send tells its caller to do next about message n to thread
// id: end its turn when it holds a wake subscription that the answer meets (settled,
// idle or attention; E3, W2: the wait hint contradicted --notify), else the wait for
// the answer, ready to paste. A failed look-up gives the wait hint.
func sendNext(ctx context.Context, b SubscriptionBackend, caller, id string, n int64) string {
	if sub := answerSubscription(ctx, b, caller, id); sub != "" {
		return "you are subscribed (" + sub + "): end your turn; it wakes you"
	}
	return fmt.Sprintf("wait with: code-foundry thread wait %s --after %d", id, n)
}

// ReplyMarks are thread.send's reply values.
var ReplyMarks = []string{"wanted", "none"}

var replyMarks = map[string]v1.ReplyMark{"wanted": v1.ReplyMark_REPLY_MARK_WANTED, "none": v1.ReplyMark_REPLY_MARK_NONE}

// sentReply is what thread by is told after sending thread id the message #n with reply
// mark marked: whether it hears back, and how.
func sentReply(ctx context.Context, b SubscriptionBackend, by, id string, marked v1.ReplyMark, n int64) string {
	sub := answerSubscription(ctx, b, by, id)
	if marked == v1.ReplyMark_REPLY_MARK_NONE {
		out := "Delivered, no reply expected. You will not hear back, not even a confirmation, unless that thread needs something from you."
		if sub != "" {
			out += " (Your subscription " + sub + " to it still wakes you when its turn ends.)"
		}
		return out
	}
	if sub == "" {
		return fmt.Sprintf("Delivered, but no wake could be set up for its answer: wait with code-foundry thread wait %s --after %d", id, n)
	}
	return "Delivered. You will be woken when it answers; do not poll it."
}

// answerSubscription is the id of a subscription of thread by to thread id that its
// answer meets (a reply-wait included); "" for none, or when it cannot be listed.
func answerSubscription(ctx context.Context, b SubscriptionBackend, by, id string) string {
	if by == "" || by == id {
		return ""
	}
	res, err := b.ListSubscriptions(ctx, by)
	if err != nil {
		return ""
	}
	for _, s := range res {
		if s.GetTarget() == v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_THREAD && s.GetTargetId() == id &&
			slices.Contains(answerConditions, s.GetCondition()) {
			return s.GetId()
		}
	}
	return ""
}

// answerConditions are the wake conditions a thread's answer to a message meets.
var answerConditions = []v1.ThreadSubscriptionCondition{
	v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_SETTLED,
	v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_IDLE,
	v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_ATTENTION,
}

// stillPending is thread.respond's tail: "nothing pending", or "1 more pending:
// permission: Bash ls (request r2)" with each request still pending but answered.
func stillPending(pending []*v1.ThreadPendingRequest, answered string) string {
	var parts []string
	for _, p := range pending {
		if p.GetRequestId() == answered {
			continue
		}
		part := "permission"
		if p.GetQuestion() {
			part = "question"
		}
		if s := p.GetSummary(); s != "" {
			part += ": " + s
		}
		parts = append(parts, part+" (request "+p.GetRequestId()+")")
	}
	if len(parts) == 0 {
		return "nothing pending"
	}
	return fmt.Sprintf("%d more pending: %s", len(parts), strings.Join(parts, " | "))
}

// notRunning: s has no Claude process up (stopped, or on its way down); a setting
// applies when the next message starts it.
func notRunning(s *v1.Thread) bool {
	st := s.GetState()
	return st == v1.ThreadState_THREAD_STATE_DISCONNECTED || st == v1.ThreadState_THREAD_STATE_CLOSING
}

// questionTexts are the questions of the question item itemID.
func questionTexts(snap *v1.ThreadItemsSnapshot, itemID string) []string {
	for _, it := range snap.GetItems() {
		if it.GetId() != itemID || it.GetQuestion() == nil {
			continue
		}
		var in struct {
			Questions []struct {
				Question string `json:"question"`
			} `json:"questions"`
		}
		_ = json.Unmarshal([]byte(it.GetQuestion().GetInputJson()), &in)
		var out []string
		for _, q := range in.Questions {
			out = append(out, q.Question)
		}
		return out
	}
	return nil
}

// parseAnswers reads thread.respond's answer: a JSON object of question to label, or
// a bare label when there is exactly one question.
func parseAnswers(answer string, questions []string) (map[string]string, error) {
	answer = strings.TrimSpace(answer)
	if answer == "" {
		return nil, InvalidArg("answer", "this request is a question; give answer (questions: %s)", strings.Join(questions, " | "))
	}
	if strings.HasPrefix(answer, "{") {
		var m map[string]string
		if err := json.Unmarshal([]byte(answer), &m); err != nil {
			return nil, InvalidArg("answer", "answer is not a JSON object of question to label: %v", err)
		}
		return m, nil
	}
	if len(questions) != 1 {
		return nil, InvalidArg("answer", "there are %d questions; answer with a JSON object of question to label", len(questions))
	}
	return map[string]string{questions[0]: answer}, nil
}

// answeredLine is thread.respond's line for an answered question: `answered "Which
// color?": Blue`, the questions in order of their text (E3 item 6: "allowed (allow):
// <question> = <label>" read as a permission).
func answeredLine(answers map[string]string) string {
	var parts []string
	for _, q := range slices.Sorted(maps.Keys(answers)) {
		parts = append(parts, strconv.Quote(q)+": "+answers[q])
	}
	return "answered " + strings.Join(parts, "; ")
}

// describeRequest is a resolved request's outcome, e.g. "allowed (allow-session)".
func describeRequest(it *v1.ThreadItem) string {
	r := it.GetPermission()
	if r == nil {
		r = it.GetQuestion()
	}
	if r == nil {
		return "answered"
	}
	out := strings.ToLower(strings.TrimPrefix(r.GetState().String(), "THREAD_REQUEST_STATE_"))
	if r.GetDecision() != "" {
		out += " (" + publicvalue.Word(r.GetDecision()) + ")"
	}
	if len(r.GetAnswers()) > 0 {
		keys := make([]string, 0, len(r.GetAnswers()))
		for k := range r.GetAnswers() {
			keys = append(keys, k)
		}
		slices.Sort(keys)
		var parts []string
		for _, k := range keys {
			parts = append(parts, k+" = "+r.GetAnswers()[k])
		}
		out += ": " + strings.Join(parts, "; ")
	}
	if r.GetMessage() != "" {
		out += ": " + r.GetMessage()
	}
	return out
}

// FormatThreadItems renders a thread's items as a readable log, one entry per item. A
// subagent's is indented under the Agent call and tagged [subagent] after its #N, so a
// reader cannot take it for the thread's own (agent search's run quoted one, which search
// does not cover). full prints whole texts, tool inputs and outputs; otherwise each is cut
// to one line.
func FormatThreadItems(snap *v1.ThreadItemsSnapshot, full bool) string {
	var sb strings.Builder
	line := func(s string) string {
		s = strings.TrimSpace(s)
		if full {
			return s
		}
		first, rest, more := strings.Cut(s, "\n")
		if len([]rune(first)) > 160 {
			first = string([]rune(first)[:160]) + "…"
		} else if more && strings.TrimSpace(rest) != "" {
			first += " …"
		}
		return first
	}
	for _, it := range snap.GetItems() {
		indent, tag := "", ""
		if it.GetParentToolUseId() != "" {
			indent, tag = "    ", "[subagent] "
		}
		prefix := fmt.Sprintf("%s#%d %s", indent, it.GetOrdinal(), tag)
		var body string
		switch {
		case it.GetUserMessage() != nil:
			u := it.GetUserMessage()
			who := "you"
			if by := u.GetSentByThreadId(); by != "" && by != snap.GetThreadId() {
				// Another thread's message (thread send from inside a thread): name it, so
				// a reader does not take it for the user's. A self-send (/compact) stays "you".
				who = "thread " + by
			}
			body = who + ": " + line(u.GetText())
			if u.GetOrigin() == v1.MessageOrigin_MESSAGE_ORIGIN_WAKE {
				// The daemon's, for a wake subscription (commands_thread_subscribe.go);
				// full adds its JSON (E7: the title alone hid the report and pending).
				body = "wake: " + line(u.GetWakeTitle())
				if full && u.GetWakeJson() != "" {
					body += "\n" + strings.TrimSpace(u.GetWakeJson())
				}
			}
			if n := u.GetResumeNote(); n != "" {
				// What Claude got before the text; --json has it too.
				body += "\n" + indent + "    " + line(n)
			}
			switch {
			case u.GetQueued():
				// Claude reads it at its next tool call.
				body += " (queued)"
			case u.GetDelivery() == v1.MessageDelivery_MESSAGE_DELIVERY_UNSENT:
				// Its process ended before Claude read it.
				body += " (not sent)"
			}
			for _, a := range u.GetAttachments() {
				kind := "image"
				if strings.EqualFold(filepath.Ext(a), ".pdf") {
					kind = "pdf"
				}
				body += "\n" + indent + "    [" + kind + " " + a + "]"
			}
		case it.GetAssistantText() != nil:
			body = "claude: " + line(it.GetAssistantText().GetText())
			if it.GetAssistantText().GetApiError() {
				// Claude Code's error wording, not a reply.
				body = "claude (API error): " + line(it.GetAssistantText().GetText())
			}
		case it.GetThinking() != nil:
			body = "thinking"
			if t := it.GetThinking().GetText(); t != "" {
				body += ": " + line(t)
			}
		case it.GetToolCall() != nil:
			t := it.GetToolCall()
			st := strings.ToLower(strings.TrimPrefix(t.GetStatus().String(), "TOOL_CALL_STATUS_"))
			body = fmt.Sprintf("tool %s [%s] %s", t.GetName(), st, line(t.GetInputJson()))
			if out := t.GetOutput(); out != "" {
				body += "\n" + indent + "    → " + line(out)
			}
		case it.GetPermission() != nil:
			r := it.GetPermission()
			body = fmt.Sprintf("permission %s %s: %s", r.GetToolName(), r.GetDescription(), describeRequest(it))
			if r.GetState() == v1.ThreadRequestState_THREAD_REQUEST_STATE_PENDING {
				body += " (request " + r.GetRequestId() + ")"
			}
		case it.GetQuestion() != nil:
			body = "question: " + describeRequest(it)
			for _, q := range questionTexts(snap, it.GetId()) {
				body += "\n" + indent + "    ? " + q
			}
			if it.GetQuestion().GetState() == v1.ThreadRequestState_THREAD_REQUEST_STATE_PENDING {
				body += "\n" + indent + "    (request " + it.GetQuestion().GetRequestId() + ")"
			}
		case it.GetTurnEnd() != nil:
			t := it.GetTurnEnd()
			body = fmt.Sprintf("turn end: %s, %.1fs, %d in / %d out tokens", t.GetSubtype(),
				float64(t.GetDurationMs())/1000, t.GetInputTokens()+t.GetCacheReadTokens()+t.GetCacheWriteTokens(), t.GetOutputTokens())
			if t.TurnCostUsd != nil {
				body += fmt.Sprintf(", $%.4f", t.GetTurnCostUsd())
			}
			if t.GetCostUsd() > 0 {
				// None on a turn end the daemon wrote for a process that ended first.
				body += fmt.Sprintf(", $%.4f so far", t.GetCostUsd())
			}
			if t.GetModel() != "" {
				body += ", " + t.GetModel()
			}
			if t.GetInterrupted() {
				body += " (interrupted)"
			}
		case it.GetError() != nil:
			body = "error: " + line(it.GetError().GetText())
		case it.GetCompaction() != nil:
			c := it.GetCompaction()
			body = fmt.Sprintf("compaction (%s, %d → %d tokens)", c.GetTrigger(), c.GetPreTokens(), c.GetPostTokens())
			if full && c.GetSummary() != "" {
				body += "\n" + c.GetSummary()
			}
		case it.GetCommandOutput() != nil:
			body = "output: " + line(it.GetCommandOutput().GetText())
		case it.GetNote() != nil:
			body = "note: " + line(it.GetNote().GetText())
		case it.GetHtml() != nil:
			h := it.GetHtml()
			body = "artifact: " + h.GetPath()
			if id := h.GetArtifactId(); id != "" {
				body = "artifact " + id + ": " + h.GetPath()
			}
			if n := len(h.GetFiles()) - 1; n > 0 {
				body += fmt.Sprintf(" and %d more", n)
			}
			if h.GetMarkup() != "" {
				body = "visual"
			}
			if h.GetTitle() != "" {
				body += " (" + line(h.GetTitle()) + ")"
			}
		case it.GetTheme() != nil:
			c := it.GetTheme()
			t := c.GetTheme()
			body = fmt.Sprintf("theme: %s (%s), %s", line(t.GetName()), t.GetId(), t.GetScheme())
			if c.GetApplied() {
				body += ", applied"
				switch p := c.GetPrevious(); {
				case p == "":
				case p == t.GetId():
					body += " (undo: its colors before"
				default:
					body += " (undo: " + p
				}
				if c.GetPrevious() != "" {
					if c.GetPreviousGone() {
						body += ", no longer there"
					}
					body += ")"
				}
			}
		default:
			body = "(unknown item " + it.GetId() + ")"
		}
		if it.GetStreaming() {
			body += " …"
		}
		sb.WriteString(prefix + body + "\n")
	}
	if len(snap.GetItems()) == 0 {
		sb.WriteString("(no items yet)\n")
	}
	return strings.TrimRight(sb.String(), "\n")
}

// onTurn: the thread is on a turn (working, or waiting on a permission or a question
// mid-turn), so an effort change waits for its end. "finished" or a turn's error waits
// for nobody: the restart is immediate.
func onTurn(s *v1.Thread) bool {
	switch s.GetStatus() {
	case v1.ThreadStatus_THREAD_STATUS_BUSY:
		return true
	case v1.ThreadStatus_THREAD_STATUS_NEEDS_ATTENTION:
		r := s.GetStatusReason()
		return strings.HasPrefix(r, "permission") || strings.HasPrefix(r, "question")
	}
	return false
}

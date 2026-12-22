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
	"google.golang.org/protobuf/types/known/durationpb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/model"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/publicvalue"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Threads (docs/notes/rendered-threads-1-daemon.md): the thread.* commands drive a
// thread's Claude, which runs headless, and read the conversation the daemon records as
// items.

// ThreadBackend is the slice of ThreadService the thread.* commands need, in generated
// Connect signatures. The API handler, any ThreadServiceHandler, and a
// ThreadServiceClient satisfy it.
type ThreadBackend interface {
	// The lifecycle (commands_thread_lifecycle.go and the thread.pin, thread.archive,
	// thread.snooze and thread.run-in files).
	Create(context.Context, *connect.Request[v1.CreateThreadRequest]) (*connect.Response[v1.CreateThreadResponse], error)
	Fork(context.Context, *connect.Request[v1.ForkThreadRequest]) (*connect.Response[v1.ForkThreadResponse], error)
	List(context.Context, *connect.Request[v1.ListThreadsRequest]) (*connect.Response[v1.ListThreadsResponse], error)
	Get(context.Context, *connect.Request[v1.GetThreadRequest]) (*connect.Response[v1.GetThreadResponse], error)
	Rename(context.Context, *connect.Request[v1.RenameThreadRequest]) (*connect.Response[v1.RenameThreadResponse], error)
	RegenerateName(context.Context, *connect.Request[v1.RegenerateNameRequest]) (*connect.Response[v1.RegenerateNameResponse], error)
	Remove(context.Context, *connect.Request[v1.RemoveThreadRequest]) (*connect.Response[v1.RemoveThreadResponse], error)
	RetrySetup(context.Context, *connect.Request[v1.RetryThreadSetupRequest]) (*connect.Response[v1.RetryThreadSetupResponse], error)
	CancelSetup(context.Context, *connect.Request[v1.CancelThreadSetupRequest]) (*connect.Response[v1.CancelThreadSetupResponse], error)
	DiscardSetup(context.Context, *connect.Request[v1.DiscardThreadSetupRequest]) (*connect.Response[v1.DiscardThreadSetupResponse], error)
	RunIn(context.Context, *connect.Request[v1.RunInThreadRequest]) (*connect.Response[v1.RunInThreadResponse], error)
	Move(context.Context, *connect.Request[v1.MoveThreadRequest]) (*connect.Response[v1.MoveThreadResponse], error)
	Pin(context.Context, *connect.Request[v1.PinThreadRequest]) (*connect.Response[v1.PinThreadResponse], error)
	Archive(context.Context, *connect.Request[v1.ArchiveThreadRequest]) (*connect.Response[v1.ArchiveThreadResponse], error)
	Snooze(context.Context, *connect.Request[v1.SnoozeThreadRequest]) (*connect.Response[v1.SnoozeThreadResponse], error)
	SnoozeEvents(context.Context, *connect.Request[v1.SnoozeEventsRequest]) (*connect.Response[v1.SnoozeEventsResponse], error)
	// The conversation.
	ListItems(context.Context, *connect.Request[v1.ListThreadItemsRequest]) (*connect.Response[v1.ListThreadItemsResponse], error)
	Send(context.Context, *connect.Request[v1.SendThreadMessageRequest]) (*connect.Response[v1.SendThreadMessageResponse], error)
	Compact(context.Context, *connect.Request[v1.CompactThreadRequest]) (*connect.Response[v1.CompactThreadResponse], error)
	Respond(context.Context, *connect.Request[v1.RespondThreadRequest]) (*connect.Response[v1.RespondThreadResponse], error)
	Interrupt(context.Context, *connect.Request[v1.InterruptThreadRequest]) (*connect.Response[v1.InterruptThreadResponse], error)
	SetModel(context.Context, *connect.Request[v1.SetThreadModelRequest]) (*connect.Response[v1.SetThreadModelResponse], error)
	SetPermissionMode(context.Context, *connect.Request[v1.SetThreadPermissionModeRequest]) (*connect.Response[v1.SetThreadPermissionModeResponse], error)
	SetEffort(context.Context, *connect.Request[v1.SetThreadEffortRequest]) (*connect.Response[v1.SetThreadEffortResponse], error)
	// Wait backs thread.wait (commands_thread_wait.go).
	Wait(context.Context, *connect.Request[v1.WaitThreadRequest]) (*connect.Response[v1.WaitThreadResponse], error)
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
	// SnoozeClearBackend backs thread.snooze.clear (commands_thread_snooze_clear.go).
	SnoozeClearBackend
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
	// HTMLShower backs view.inline (commands_view_inline.go).
	HTMLShower
	// ThemeCardShower backs theme.save's card (commands_theme_card.go).
	ThemeCardShower
	// CheckoutsBackend backs thread.checkouts (commands_thread_checkouts.go).
	CheckoutsBackend
	// PlacementBackend backs thread.placement.check (commands_thread_placement.go).
	PlacementBackend
	// PromptsBackend backs thread.prompts (commands_thread_prompts.go).
	PromptsBackend
	// SearchBackend backs thread.search (commands_thread_search.go).
	SearchBackend
	// MessageBackend backs thread.message.cancel and thread.message.resend
	// (commands_thread_message.go).
	MessageBackend
}

var (
	_ ThreadBackend = codefoundryv1connect.ThreadServiceHandler(nil)
	_ ThreadBackend = codefoundryv1connect.ThreadServiceClient(nil)
)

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
// thread.message.cancel, thread.message.resend, thread.items, thread.read, thread.set-model, thread.set-mode, thread.set-effort, thread.wait,
// thread.subscribe, thread.unsubscribe and thread.subscriptions.
func RegisterThread(r *Registry, b ThreadBackend) error {
	idArg := ArgSpec{Name: "id", Type: String, Required: true, Context: ContextThread, ID: ThreadID, Description: "Thread id" + IDHelp}
	r.SetIDLister(ThreadID, threadIDs(b))
	r.SetIDFallback(ThreadID, removedThreadIDs(b))
	r.SetIDLister(SubscriptionID, subscriptionIDs(b))
	return r.RegisterAll(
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
				{Name: "attachments", Type: String, Description: "Comma-separated image or PDF paths from StageAttachment"},
				{Name: "composer-text", Type: String, Description: "The GUI composer's text with its tag tokens, kept on the message for display (the GUI sets it)"},
				// Inside a thread the message is that thread's, not the user's: prompt history
				// leaves it out (docs/notes/prompt-history-1-daemon.md).
				{Name: "by", Type: String, DefaultToThreadEnv: true, ID: ThreadID,
					Description: "Thread that sends it, kept on the message so the user's prompt history leaves it out (the CLI sets it from $CODE_FOUNDRY_THREAD)"},
				{Name: "wait", Type: Bool, Description: "Then wait like thread.wait until Claude has answered it and the thread settled"},
				withDefault(ArgSpec{Name: "for", Type: String, Description: "With wait: how long to wait at most, as thread.wait's for"},
					waitForArg.Default),
				{Name: "notify", Type: Bool, Default: "true", Description: "When by's --notify subscription to the thread ended with its finish, subscribe it again, " +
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
				// A thread's CLI that opts out of by (--by=) still sends as that thread: what
				// it may do to a snoozed or archived thread hangs on it
				// (docs/notes/snooze-holds-archive-refuses.md).
				by := cmp.Or(a.String("by"), askingThread(uctx))
				reply := a.String("reply")
				if a.Bool("wait") {
					if reply == "none" {
						return Result{}, InvalidArg("reply", "--wait waits for its answer, so it goes with --reply wanted (or none given), not none")
					}
					reply = "wanted"
				}
				res, err := b.Send(ctx, connect.NewRequest(&v1.SendThreadMessageRequest{
					ThreadId: a.String("id"), Text: a.String("text"), Attachments: splitList(a.String("attachments")),
					ComposerText: a.String("composer-text"), ByThreadId: by,
					NoNotify: !a.Bool("notify") || a.Bool("wait"), Reply: replyMarks[reply],
				}))
				if r, ok := removedFrom(err); ok {
					return Result{}, removedError(r, "") // exit 1, not a usage error
				}
				if err != nil {
					return Result{}, err
				}
				id, item := a.String("id"), res.Msg.GetItem()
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
				msg := &v1.RespondThreadRequest{
					ThreadId: id, RequestId: pending.GetRequestId(), Decision: decision,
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
				res, err := b.Respond(ctx, connect.NewRequest(msg))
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
				line := fmt.Sprintf("%s: %s", pending.GetSummary(), describeRequest(res.Msg.GetItem()))
				if q := res.Msg.GetItem().GetQuestion(); q != nil && len(q.GetAnswers()) > 0 {
					line = answeredLine(q.GetAnswers())
				}
				// What still waits on an answer, so a caller answering one request sees the
				// next without a wake. Claude asks for parallel tool calls one after the
				// other, the next a few ms after an answer (w2a: 15 ms), so a CLI caller
				// (no view in its context) gives the thread respondSettle to react first;
				// the GUI shows the next prompt itself and does not wait.
				if uctx.ActiveView == "" {
					_, _ = b.Wait(ctx, connect.NewRequest(&v1.WaitThreadRequest{
						Id: id, Until: v1.ThreadWaitCondition_THREAD_WAIT_CONDITION_ATTENTION,
						After: res.Msg.GetItem().GetId(), Timeout: durationpb.New(respondSettle),
					}))
				}
				out := ThreadResponded{Item: publicrecord.Item(res.Msg.GetItem(), true), Pending: []pageapi.PendingRequest{}}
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
			Args: []ArgSpec{positional(idArg),
				// Inside a thread the stopped thread's next message names the thread that
				// stopped it, not the user (docs/notes/orch-child-context.md). Not the context
				// thread: an explicit --id stands in for it.
				{Name: "by", Type: String, DefaultToThreadEnv: true, ID: ThreadID,
					Description: "Thread that interrupts, named in the stopped thread's next message (the CLI sets it from $CODE_FOUNDRY_THREAD)"}},
			When: hasThread,
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				if _, err := b.Interrupt(ctx, connect.NewRequest(&v1.InterruptThreadRequest{ThreadId: a.String("id"), ByThreadId: a.String("by")})); err != nil {
					return Result{}, err
				}
				return Result{Message: "interrupted thread " + a.String("id")}, nil
			},
		},
		threadMessageCancel(b, idArg),
		threadMessageResend(b, idArg),
		Command{
			Name:         "thread.items",
			JSON:         reflect.TypeFor[ThreadItemList](),
			NoPalette:    true,
			ReadOnly:     true,
			Title:        "Show Thread Conversation",
			Description:  "Print a thread's conversation as a readable log.",
			Category:     "Thread",
			NoKeybinding: true,
			Args: []ArgSpec{
				idArg,
				{Name: "full", Type: Bool, Description: "Print whole texts, tool inputs and outputs instead of one line each"},
			},
			When: hasThread,
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				res, err := b.ListItems(ctx, connect.NewRequest(&v1.ListThreadItemsRequest{ThreadId: a.String("id")}))
				if r, ok := removedFrom(err); ok {
					return Result{}, removedError(r, "") // exit 1, like thread.read
				}
				if err != nil {
					return Result{}, err
				}
				snap := res.Msg.GetSnapshot()
				items := make([]pageapi.TranscriptItem, len(snap.GetItems()))
				for i, it := range snap.GetItems() {
					items[i] = publicrecord.Item(it, a.Bool("full"))
				}
				return Result{Message: FormatThreadItems(snap, a.Bool("full")), JSON: ThreadItemList{Items: items}}, nil
			},
		},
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
				res, err := b.SetModel(ctx, connect.NewRequest(&v1.SetThreadModelRequest{ThreadId: a.String("id"), Model: a.String("model")}))
				if err != nil {
					return Result{}, err
				}
				s := res.Msg.GetThread()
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
				res, err := b.SetPermissionMode(ctx, connect.NewRequest(&v1.SetThreadPermissionModeRequest{
					ThreadId: a.String("id"), PermissionMode: threadPermissionModes[a.String("permission")],
				}))
				if err != nil {
					return Result{}, err
				}
				s := res.Msg.GetThread()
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
				res, err := b.SetEffort(ctx, connect.NewRequest(&v1.SetThreadEffortRequest{ThreadId: a.String("id"), Effort: a.String("effort")}))
				if err != nil {
					return Result{}, err
				}
				s := res.Msg.GetThread()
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
	)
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
	res, err := b.Get(ctx, connect.NewRequest(&v1.GetThreadRequest{Id: id}))
	if err != nil {
		return ""
	}
	return res.Msg.GetThread().GetName()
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

// ReplyMarks are thread.send's reply values (docs/notes/thread-reply-mark.md).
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
	res, err := b.ListSubscriptions(ctx, connect.NewRequest(&v1.ListThreadSubscriptionsRequest{SubscriberThreadId: by}))
	if err != nil {
		return ""
	}
	for _, s := range res.Msg.GetSubscriptions() {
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
				// What Claude got before the text (orch-child-context.md); --json has it too.
				body += "\n" + indent + "    " + line(n)
			}
			switch {
			case u.GetQueued():
				// Claude reads it at its next tool call (docs/notes/orch-queued-placement.md).
				body += " (queued)"
			case u.GetDelivery() == v1.MessageDelivery_MESSAGE_DELIVERY_UNSENT:
				// Its process ended before Claude read it (docs/notes/steer-segments.md).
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
				// Claude Code's error wording, not a reply (docs/notes/api-error-reply-flag.md).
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
			body = "page: " + h.GetPath()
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

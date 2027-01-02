package api

import (
	"context"
	"errors"
	"slices"
	"strings"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/detached"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Command implements codefoundryv1connect.CommandServiceHandler over a command.Registry.
type Command struct {
	reg  *command.Registry
	data DataSource
	// The pages that the window shows, whose reads Invoke makes when it names one (WithPageReads).
	pageReads *Page
}

var _ codefoundryv1connect.CommandServiceHandler = (*Command)(nil)

// NewCommand returns a CommandService handler for reg.
func NewCommand(reg *command.Registry) *Command { return &Command{reg: reg} }

// WithPageReads is the pages that Invoke reads for, when the window names one.
func (h *Command) WithPageReads(pages *Page) *Command {
	h.pageReads = pages
	return h
}

// WithData is what Watch follows the reads of commands in (*plugin.Manager).
func (h *Command) WithData(data DataSource) *Command {
	h.data = data
	return h
}

// Route mounts the service.
func (h *Command) Route(opts ...connect.HandlerOption) Route {
	path, handler := codefoundryv1connect.NewCommandServiceHandler(h, opts...)
	return Route{Path: path, Handler: handler}
}

// List returns the commands available in the request's context.
func (h *Command) List(ctx context.Context, req *connect.Request[v1.ListCommandsRequest]) (*connect.Response[v1.ListCommandsResponse], error) {
	listed := h.reg.List(identified(ctx, contextFromProto(req.Msg.GetContext())), req.Msg.GetIncludeUnavailable())
	if req.Msg.GetContext().GetOrigin() == v1.CallOrigin_CALL_ORIGIN_PAGE {
		// What cf.run offers a page: a plugin's own commands, which run as the page's acts
		// (InvokeCommandRequest.page). The app's are operations, which a page calls by their names.
		listed = slices.DeleteFunc(listed, func(c command.Listed) bool { return !plugin.PluginCommand(c.Name) })
	}
	out := make([]*v1.Command, len(listed))
	for i, c := range listed {
		out[i] = commandToProto(c)
	}
	return connect.NewResponse(&v1.ListCommandsResponse{Commands: out}), nil
}

// Available says whether a command is available in each of the contexts given, as List does
// with include_unavailable: the window's palette asks it when it picks what a command acts on.
func (h *Command) Available(ctx context.Context, req *connect.Request[v1.AvailableRequest]) (*connect.Response[v1.AvailableResponse], error) {
	contexts := make([]command.Context, len(req.Msg.GetContexts()))
	for i, c := range req.Msg.GetContexts() {
		contexts[i] = identified(ctx, contextFromProto(c))
	}
	got, err := h.reg.Availability(req.Msg.GetCommand(), contexts)
	if err != nil {
		return nil, commandError(req.Msg.GetCommand(), err)
	}
	out := &v1.AvailableResponse{Availability: make([]*v1.Availability, len(got))}
	for i, a := range got {
		out.Availability[i] = &v1.Availability{Available: a.Available, Reason: a.Reason}
	}
	return connect.NewResponse(out), nil
}

// DeclaredCommands is every command that reg declares, internal ones and arguments too, for
// cmd/mockgen: a caller's list is List's.
func DeclaredCommands(reg *command.Registry) *v1.ListCommandsResponse {
	out := &v1.ListCommandsResponse{}
	for _, c := range reg.Declared() {
		out.Commands = append(out.Commands, commandToProto(c))
	}
	return out
}

// Invoke runs a command.
// A request made with a scoped token (agent search's run) may invoke only what its scope
// allows (capability.Scope.AllowCommand); anything else is PermissionDenied.
func (h *Command) Invoke(ctx context.Context, req *connect.Request[v1.InvokeCommandRequest]) (*connect.Response[v1.InvokeCommandResponse], error) {
	if s, ok := capability.FromContext(ctx); ok {
		if err := s.AllowCommand(req.Msg.GetName(), req.Msg.GetArgs()); err != nil {
			return nil, connect.NewError(connect.CodePermissionDenied, err)
		}
	}
	if req.Msg.GetPage() != nil {
		return h.invokePage(ctx, req.Msg)
	}
	if req.Msg.GetArgsJson() != "" || len(req.Msg.GetSelect()) > 0 || req.Msg.GetGesture() || req.Msg.GetAnswer() != nil || req.Msg.GetSettle() != "" || req.Msg.GetOverPageDialog() {
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("args_json, select, gesture, answer, settle and over_page_dialog are a page's, which names its page"))
	}
	if req.Msg.GetContext().GetOrigin() == v1.CallOrigin_CALL_ORIGIN_PAGE {
		return nil, errPageOrigin
	}
	uctx := identified(ctx, callerContext(req.Msg.GetContext()))
	res, err := h.reg.Invoke(ctx, uctx, req.Msg.GetName(), req.Msg.GetArgs(), answers(uctx, req.Msg)...)
	if err != nil {
		return nil, commandError(req.Msg.GetName(), err)
	}
	js, err := res.EncodeJSON()
	if err != nil {
		return nil, connect.NewError(connect.CodeInternal, err)
	}
	return connect.NewResponse(&v1.InvokeCommandResponse{Message: res.Message, ResultJson: js, ExitCode: int32(res.ExitCode), Warnings: res.Warnings, LayoutRevision: res.LayoutRevision, LayoutTab: res.LayoutTab,
		UndoJson: undoJSON(res.Undo)}), nil
}

// undoJSON is u as InvokeCommandResponse.undo_json carries it, "" for none.
func undoJSON(u *pageapi.Undo) string {
	if u == nil {
		return ""
	}
	b, err := publicrecord.Encode(u, "undo")
	if err != nil {
		return ""
	}
	return string(b)
}

// invokePage is a call for a page, which only the window makes: the page's one-shot read by its
// name, its act after a gesture (page_act.go), or the user's answer to the question of an act.
// Each answers to its page, never to a context or arguments that the window sends beside what it
// takes, so a call with more is refused rather than have it ignored.
func (h *Command) invokePage(ctx context.Context, q *v1.InvokeCommandRequest) (*connect.Response[v1.InvokeCommandResponse], error) {
	if h.pageReads == nil {
		return nil, connect.NewError(connect.CodeUnimplemented, errors.New("no page is read here"))
	}
	doc, mounted, err := h.pageReads.windowPage(ctx, q.GetPage())
	if err != nil {
		return nil, err
	}
	var res *v1.InvokeCommandResponse
	switch {
	case q.GetAnswer() != nil:
		if q.GetName() != "" || len(q.GetArgs()) > 0 || q.GetArgsJson() != "" || len(q.GetSelect()) > 0 || q.GetContext() != nil || q.GetConfirmed() || q.GetYes() || q.GetAsk() || q.GetPick() || q.GetGesture() || q.GetWindow() != "" || q.GetOverPageDialog() {
			return nil, errPageAnswer
		}
		res, err = h.pageReads.answerPage(ctx, doc, mounted, q.GetAnswer(), q.GetSettle())
	case q.GetGesture():
		thread := q.GetContext().GetActiveThreadId()
		if len(q.GetArgs()) > 0 || len(q.GetSelect()) > 0 || q.GetConfirmed() || !proto.Equal(q.GetContext(), threadContext(q.GetContext())) {
			return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("a page's act takes its arguments in args_json, and of a context only the thread it acts for"))
		}
		if thread != "" && mounted != nil {
			return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("a plugin's page acts in its own context, which names its thread"))
		}
		if q.GetOverPageDialog() && (q.GetName() != "dialog.show" || q.GetWindow() == "") {
			return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("over_page_dialog is the window's word on a page's dialog.show, with the window that sends it"))
		}
		res, err = h.pageReads.actPage(ctx, doc, mounted, q.GetPage().GetHtml().GetViewId(), q.GetName(), q.GetArgsJson(), thread, plugin.Upfront{Yes: q.GetYes(), Ask: q.GetAsk(), Pick: q.GetPick()}, q.GetSettle(), pageWindow{id: q.GetWindow(), overOwnDialog: q.GetOverPageDialog()})
	default:
		if len(q.GetArgs()) > 0 || q.GetContext() != nil || q.GetConfirmed() || q.GetYes() || q.GetAsk() || q.GetPick() || q.GetSettle() != "" || q.GetWindow() != "" || q.GetOverPageDialog() {
			return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("a page's read takes its arguments in args_json and its context from its page, settles nothing and opens no dialog"))
		}
		var data string
		data, err = h.pageReads.readPage(ctx, doc, mounted, q.GetPage().GetHtml().GetViewId(), q.GetName(), q.GetArgsJson(), q.GetSelect())
		res = &v1.InvokeCommandResponse{ResultJson: data}
	}
	if err != nil && doc != nil {
		err = h.pageReads.withAccess(ctx, doc.Path, err)
	}
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(res), nil
}

// threadContext is c with nothing but its thread, nil for a c that has none.
func threadContext(c *v1.UiContext) *v1.UiContext {
	if c == nil {
		return nil
	}
	return &v1.UiContext{ActiveThreadId: c.GetActiveThreadId()}
}

// Watch follows the read of a command's name with the command's arguments (command --watch).
// It is refused what Invoke refuses: a scoped token's command, an untrusted page, an internal
// command, arguments that do not hold. What the read keeps from the caller is the read's to say.
func (h *Command) Watch(ctx context.Context, req *connect.Request[v1.WatchCommandRequest], stream *connect.ServerStream[v1.WatchCommandResponse]) error {
	if s, ok := capability.FromContext(ctx); ok {
		if err := s.AllowCommand(req.Msg.GetName(), req.Msg.GetArgs()); err != nil {
			return connect.NewError(connect.CodePermissionDenied, err)
		}
	}
	if req.Msg.GetContext().GetOrigin() == v1.CallOrigin_CALL_ORIGIN_PAGE {
		return errPageOrigin
	}
	if h.data == nil {
		return connect.NewError(connect.CodeFailedPrecondition, errors.New("this host has no data to watch"))
	}
	uctx := identified(ctx, callerContext(req.Msg.GetContext()))
	q, err := h.reg.WatchRequest(ctx, uctx, req.Msg.GetName(), req.Msg.GetArgs())
	if err != nil {
		return commandError(req.Msg.GetName(), err)
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	ch, err := h.data.WatchData(ctx, plugin.DataCall{Resource: q.Resource, Args: q.ArgsJSON, Select: q.Select, Thread: q.ThreadID, By: q.By})
	if err != nil {
		return dataFailure(err)
	}
	return sendWatch(ctx, ch, stream.Send)
}

// errPageOrigin refuses a call that says it is a page's without naming its page: an older
// window's, whose page the daemon could not check. A page's call names its page (page), whose
// trust the daemon holds for the call.
var errPageOrigin = connect.NewError(connect.CodeInvalidArgument, errors.New("a page's call names its page, and has no page origin"))

// commandError maps registry and command errors to Connect errors. Errors that already
// carry a Connect code (from a store-backed command's backend) keep it. A command that
// needs confirmation fails with FailedPrecondition and a ConfirmationRequired detail; a
// command's own failure (command.FailedError) with InvalidArgument or FailedPrecondition
// and a CommandFailed detail.
func commandError(name string, err error) error {
	var (
		ce      *connect.Error
		confirm *command.ConfirmError
	)
	switch {
	case errors.As(err, &confirm):
		out := connect.NewError(connect.CodeFailedPrecondition, err)
		cr := &v1.ConfirmationRequired{
			Command: confirm.Command, Message: confirm.Message, Detail: confirm.Detail, Title: confirm.Title, Args: confirm.Args, Bind: confirm.Bind,
			ConfirmLabel: confirm.Label, Tone: confirm.Tone, Consent: confirm.Consent,
		}
		if res := confirm.Declined; res != nil {
			js, _ := res.EncodeJSON()
			cr.Declined = &v1.InvokeCommandResponse{Message: res.Message, ResultJson: js, ExitCode: int32(res.ExitCode), Warnings: res.Warnings}
		}
		if d, derr := connect.NewErrorDetail(cr); derr == nil {
			out.AddDetail(d)
		}
		return out
	case errors.As(err, new(*detached.Error)):
		// What the command started goes on without its caller: a page's cf.run is told so, as its
		// cf.invoke is (running), and the CLI's --json too.
		code := connect.CodeOf(err)
		if code == connect.CodeUnknown {
			code = connect.CodeDeadlineExceeded
		}
		out := connect.NewError(code, err)
		if d, derr := connect.NewErrorDetail(&v1.CommandFailed{Command: name, Code: string(plugin.CommandErrorCode(err))}); derr == nil {
			out.AddDetail(d)
		}
		return out
	case command.IsFailed(err), errors.Is(err, command.ErrNotApplicable):
		// The command's own failure or refusal says which in the detail's code: a plugin's
		// CLI and pages read it before the Connect code.
		code := connect.CodeFailedPrecondition
		if errors.Is(err, command.ErrInvalidArgs) {
			code = connect.CodeInvalidArgument
		}
		out := connect.NewError(code, err)
		if d, derr := connect.NewErrorDetail(&v1.CommandFailed{Command: name, Code: string(plugin.CommandErrorCode(err))}); derr == nil {
			out.AddDetail(d)
		}
		return out
	case errors.Is(err, thread.ErrTranscriptMissing):
		// Not the caller's mistake: the thread cannot continue (the thread store's
		// transcriptmissing.go). The CLI prints the words and exits 1, no help pointer.
		return commandError(name, command.Failed(thread.ErrTranscriptMissing))
	case errors.Is(err, plugin.ErrDevBuildFailed):
		// A watched dev plugin's build failed (plugin install --watch, plugin check and act
		// right after an edit): the build's words, exit 1, no help pointer.
		msg := err.Error()
		if errors.As(err, &ce) {
			msg = ce.Message()
		}
		return commandError(name, command.Failed(errors.New(msg)))
	case errors.Is(err, command.ErrUnknownCommand):
		return connect.NewError(connect.CodeNotFound, err)
	case errors.Is(err, command.ErrInvalidArgs):
		return connect.NewError(connect.CodeInvalidArgument, err)
	case !errors.As(err, &ce) && (errors.Is(err, command.ErrUnavailable) || errors.Is(err, refuse.ErrChanged) || errors.Is(err, refuse.ErrGone)):
		// A plugin that does not run, or a store's refusal that may pass, that was made over what
		// has changed since, or of what is gone, as it is: it says so in the detail, since
		// FailedPrecondition alone is not-applicable.
		return refuse.Connect(connect.CodeFailedPrecondition, err)
	case errors.As(err, &ce):
		return marked(withWords(err, ce), err)
	case errors.Is(err, context.Canceled):
		return connect.NewError(connect.CodeCanceled, err)
	case errors.Is(err, context.DeadlineExceeded):
		return connect.NewError(connect.CodeDeadlineExceeded, err)
	default:
		return connect.NewError(connect.CodeUnknown, err)
	}
}

// marked is out with the code of a refusal that err wraps in a PageCallFailure detail, if a
// store's mapper left it out: without it FailedPrecondition reads as not-applicable, and a
// refusal that may pass would be given up on (internal/refuse).
func marked(out *connect.Error, err error) *connect.Error {
	c, ok := refuse.Code(err)
	if !ok || out.Code() != connect.CodeFailedPrecondition {
		return out
	}
	if _, said := refuse.WireCode(out); said {
		return out
	}
	if d, derr := connect.NewErrorDetail(&v1.PageCallFailure{Code: string(c)}); derr == nil {
		out.AddDetail(d)
	}
	return out
}

// withWords is ce, the Connect error err wraps, answered in err's words: what a command
// wrapped it in ("install v1.2.0: …", "the worker did not start, …: …") reaches the
// client, with ce's code, details and metadata. ce's own Error() leads with its code
// ("unavailable: …"), so its Message takes that place in the words.
func withWords(err error, ce *connect.Error) *connect.Error {
	if e, ok := err.(*connect.Error); ok && e == ce {
		return ce
	}
	msg := strings.Replace(err.Error(), ce.Error(), ce.Message(), 1)
	out := connect.NewError(ce.Code(), &worded{msg: msg, err: err})
	for _, d := range ce.Details() {
		out.AddDetail(d)
	}
	for k, v := range ce.Meta() {
		out.Meta()[k] = v
	}
	return out
}

// worded is an error chain told in other words.
type worded struct {
	msg string
	err error
}

func (w *worded) Error() string { return w.msg }
func (w *worded) Unwrap() error { return w.err }

// callerContext is an Invoke's context. The app's controls always send a view and a CLI
// says it is one, so a call with neither is from something that did not say who it is, and
// gets the strict path.
func callerContext(c *v1.UiContext) command.Context {
	uctx := contextFromProto(c)
	if uctx.Origin == v1.CallOrigin_CALL_ORIGIN_UNSPECIFIED && uctx.ActiveView == "" {
		uctx.Origin = command.OriginUnknown
	}
	return uctx
}

// identified is uctx with who the caller is, by the token of its request (internal/capability).
// This is the one place where a call that came in gets that, so whatever a command checks of
// who asks, now or later, an agent's call cannot answer with a claim.
func identified(ctx context.Context, uctx command.Context) command.Context {
	by := capability.CallerFromContext(ctx)
	if by.Agent {
		uctx = uctx.ByAgent(by.Thread)
	}
	uctx.Window = by.Window
	if s, ok := capability.FromContext(ctx); ok {
		uctx.Search = s.Search
	}
	return uctx
}

// answers is what a call says to its command's question. Only the window's credential answers
// for the user (confirmed): the window asked them, or it is their own terminal. An agent's
// confirmed, which a thread's --yes sends, says yes up front as a page's does (command.Yes): it
// answers an ordinary "are you sure", and leaves asked what is the user's to agree to.
func answers(uctx command.Context, req *v1.InvokeCommandRequest) []command.InvokeOption {
	yes := req.GetYes()
	var opts []command.InvokeOption
	if uctx.Agent {
		yes = yes || req.GetConfirmed()
	} else {
		opts = append(opts, command.Confirmed(req.GetConfirmed()))
	}
	if yes {
		opts = append(opts, command.Yes(yesFrom(uctx)))
	}
	if req.GetAsk() {
		opts = append(opts, command.Ask())
	}
	if req.GetPick() {
		opts = append(opts, command.Pick())
	}
	return opts
}

// yesFrom is who says yes to a command's question up front, as the log names it: not which
// page, since the log does not name a user's file.
func yesFrom(uctx command.Context) string {
	switch {
	case uctx.Agent && uctx.Thread != "":
		return "thread"
	case uctx.Agent:
		return "agent"
	}
	switch uctx.Origin {
	case command.OriginPage:
		return "page"
	case command.OriginPlugin:
		return "plugin"
	case command.OriginCLI:
		return "cli"
	}
	return "app"
}

func contextFromProto(c *v1.UiContext) command.Context {
	return command.Context{
		ActiveTerminalID:   c.GetActiveTerminalId(),
		ActiveThreadID:     c.GetActiveThreadId(),
		ActiveProjectID:    c.GetActiveProjectId(),
		ActiveWorktreePath: c.GetActiveWorktreePath(),
		ActiveView:         c.GetActiveView(),
		ActiveWorkspaceID:  c.GetActiveWorkspaceId(),
		ActivePullRequest:  pullRequestRef(c.GetActivePullRequest()),
		Origin:             c.GetOrigin(),
	}
}

// pullRequestRef is a context's pull request as command.PullRequestRef spells it; one that is
// none is kept as it is, for what reads it to refuse.
func pullRequestRef(v string) string {
	if ref, err := command.NormalizePullRequestRef(v); err == nil {
		return ref
	}
	return v
}

var argTypes = map[command.ArgType]v1.ArgType{
	command.String: v1.ArgType_ARG_TYPE_STRING,
	command.Bool:   v1.ArgType_ARG_TYPE_BOOL,
	command.Int:    v1.ArgType_ARG_TYPE_INT,
	command.Enum:   v1.ArgType_ARG_TYPE_ENUM,
	command.Path:   v1.ArgType_ARG_TYPE_PATH,
	// The command line writes a JSON value as text; the daemon checks that it is JSON.
	command.Object: v1.ArgType_ARG_TYPE_STRING,
}

// commandToProto maps a listed command. A required arg that can default from the
// caller's context is sent as not required (the caller may omit it) and its description
// says where the default comes from.
func commandToProto(c command.Listed) *v1.Command {
	args := make([]*v1.ArgSpec, len(c.Args))
	for i, a := range c.Args {
		desc := a.Description
		if a.Context != command.NoContext && !strings.Contains(desc, "(default:") {
			desc += " (default: " + a.Context.Describe() + ")"
		}
		args[i] = &v1.ArgSpec{
			Name:               a.Name,
			Type:               argTypes[a.Type],
			Required:           a.Required && a.Context == command.NoContext,
			Description:        desc,
			EnumValues:         a.Enum,
			DefaultValue:       a.Default,
			Positional:         a.Positional,
			DefaultToCwd:       a.DefaultToCwd,
			DefaultToThreadEnv: a.DefaultToThreadEnv,
			ThreadEnvUnless:    a.ThreadEnvUnless,
			FileOrStdin:        a.FileOrStdin,
			Repeatable:         a.Repeatable,
			Rest:               a.Rest,
			Id:                 a.ID != command.NoID,
			ContextBound:       a.Context != command.NoContext,
			Internal:           a.Internal != command.Public,
			Pick:               string(a.Pick),
		}
	}
	var rows []*v1.CommandRow
	var ask []string
	for i, r := range c.Calls {
		if i == 0 {
			ask = r.Ask // the command itself
			continue
		}
		rows = append(rows, &v1.CommandRow{
			Call: r.Call, Args: r.Args, Title: r.Title, Description: r.Description, Category: r.Category,
			Keybindings: r.Keybindings, Available: r.Available, NoPalette: r.NoPalette, Ask: r.Ask,
		})
	}
	return &v1.Command{
		Name:        c.Name,
		Title:       c.Title,
		Description: c.Description,
		Category:    c.Category,
		Args:        args,
		Keybindings: c.Keybindings,
		// What the window offers is the command's own call, which CallWhen can narrow: a key
		// and the palette run it without arguments.
		Available:            c.Available && (len(c.Calls) == 0 || c.Calls[0].Available),
		RequiresConfirmation: c.Confirm != "",
		ReadOnly:             c.ReadOnly,
		NoPalette:            c.NoPalette,
		NoIndex:              c.NoIndex,
		Internal:             c.Internal != command.Public,
		AnswersForUser:       c.AnswersForUser,
		Dialog:               c.Dialog != nil && !c.Dialog.Pick,
		Pick:                 c.Dialog != nil && c.Dialog.Pick,
		Rows:                 rows,
		Ask:                  ask,
		Watch:                c.Watches(),
	}
}

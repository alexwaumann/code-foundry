package plugin

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/detached"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Actor provides one declared action (pluginsdk/pageapi) with code of its own. Its arguments
// are an A and its result is an R. As with a Reader, the manager has checked the arguments
// against the declaration, decides who may act, and does not tell who asks.
//
// Whatever answers an action, a page gets to run it only just after a click in the page: the
// app's window sees to that for every call that is not a read.
type Actor[A, R any] interface {
	// Normalize is a Reader's. Two calls with the same arguments after it are the same
	// action, and the second is refused while the first runs or asks.
	Normalize(*A) error
	// Act does it. The text of an error is for the page, which takes it that nothing was
	// done and may let the user try again.
	Act(context.Context, A) (R, error)
}

// Asker is an Actor or a Navigator that asks the user first, in the app's own dialog, like a
// command with a confirmation of its own.
type Asker[A any] interface {
	// Ask is the question, nil if there is none this time. Act gets the arguments as Ask
	// leaves them, so it can add what the user was shown and Act must find again. An error
	// refuses the action.
	Ask(context.Context, *A) (*Question, error)
}

// Question is what the dialog asks. Label is on the button that says yes. Tone is
// command.ConfirmToneSuccess, ToneNeutral, or empty for a warning.
type Question struct {
	// Title is the command's; Message the question, the dialog's title; Detail the text under it.
	Title, Message, Detail, Label, Tone string
}

// ToneNeutral is the tone of a question about something that does no harm.
const ToneNeutral = "neutral"

// Action provides an action with an Actor.
func Action[A, R any](op pageapi.ActionOp[A, R], actor Actor[A, R]) Provider {
	return Provider{op: op.Operation, act: func(m *Manager, call pageCall) (*PageAction, error) {
		args, err := checkedArgs(op.Operation, call, actor.Normalize)
		if err != nil {
			return nil, err
		}
		act := func(ctx context.Context, _ actionCaller, a A) (stepResult, error) {
			r, err := actor.Act(ctx, a)
			if err != nil {
				return stepResult{}, err
			}
			return stepResult{ActionResult: ActionResult{Data: m.actionData(op.Operation, func() (any, error) { return r, nil })}}, nil
		}
		return &PageAction{key: keyOf(op.Operation, args), step: askFirst(actor, args, act)}, nil
	}}
}

// ByCommand provides an action with the app's command of the same name. The command has the
// action's arguments (CommandArg) and asks the user what it asks them anywhere. normalize is
// an Actor's, and nil if the declaration says it all. fixed are the arguments of the command
// that a page does not choose.
//
// The page gets the fields that the command's result shares with the declared one. That
// result is a pointer, since a command does not promise any, or there is none.
func ByCommand[A, R any](op pageapi.ActionOp[A, R], normalize func(*A) error, fixed map[string]string) Provider {
	return byCommand(op, normalize, fixed, false)
}

// InNewTab is ByCommand for an action whose command opens a tab for what it makes. The user is
// taken there if they clicked, as by a navigation (ToOwnTab). htmlOnly are the command's names of
// the arguments that no plugin's page may give.
func InNewTab[A, R any](op pageapi.ActionOp[A, R], normalize func(*A) error, htmlOnly ...string) Provider {
	return byCommand(op, normalize, nil, true, htmlOnly...)
}

// MovesFocus is ByCommand for an action whose command can move the user's focus, as its focus
// argument says: they are taken there if they clicked in the page, as by a navigation, and not
// when the page says false. A command that does nothing but move the focus then refuses.
// htmlOnly are the command's names of the arguments that no plugin's page may give.
func MovesFocus[A, R any](op pageapi.ActionOp[A, R], normalize func(*A) error, htmlOnly ...string) Provider {
	return byCommand(op, normalize, nil, true, htmlOnly...)
}

// ForHTMLPages refuses p to a plugin's page, for the reason why: an HTML page has it as its
// thread has it. Which page is a plugin's the window says, never the page.
func ForHTMLPages(p Provider, why string) Provider {
	act := p.act
	p.act = func(m *Manager, call pageCall) (*PageAction, error) {
		if call.plugin != "" {
			return nil, fmt.Errorf("%w: a plugin's page does not call %s: %s", ErrFailedPrecondition, p.op.Name, why)
		}
		return act(m, call)
	}
	return p
}

// AfterClick is ByCommand for an action whose command shows the user something in the app's
// window, such as a switcher, and has no focus argument to leave them where they are: only the
// window's call, just after a click in the page, does it.
func AfterClick[A, R any](op pageapi.ActionOp[A, R], normalize func(*A) error) Provider {
	return byCommand(op, normalize, nil, false).windowOnly()
}

// goesThere is whether the user is taken to the tab that a command opens: when they clicked,
// unless the page says to leave them where they are.
func goesThere(given map[string]string, by actionCaller) string {
	return strconv.FormatBool(by.window && given["focus"] != "false")
}

func byCommand[A, R any](op pageapi.ActionOp[A, R], normalize func(*A) error, fixed map[string]string, focuses bool, htmlOnly ...string) Provider {
	return Provider{op: op.Operation, command: true, fixed: fixed, act: func(m *Manager, call pageCall) (*PageAction, error) {
		args, err := checkedArgs(op.Operation, call, normalize)
		if err != nil {
			return nil, err
		}
		// A command takes the end of a thread's id for the whole, and that could be another
		// thread once the user has answered.
		if id := pageapi.ThreadOf(&args); id != nil && call.plugin == "" && !wholeThreadID(string(*id)) {
			return nil, fmt.Errorf("%w: supply an explicit thread id", ErrInvalidArgument)
		}
		given, err := commandArgs(args)
		if err != nil {
			return nil, err
		}
		for _, name := range htmlOnly {
			if _, ok := given[name]; ok && call.plugin != "" {
				return nil, fmt.Errorf("%w: %s of %s is for HTML pages: a plugin's page types nothing into a shell", ErrInvalidArgument, name, op.Name)
			}
		}
		maps.Copy(given, fixed)
		return &PageAction{key: keyOf(op.Operation, args), step: commandStep(m, op, given, focuses)}, nil
	}}
}

func checkedArgs[A any](op pageapi.Operation, call pageCall, normalize func(*A) error) (A, error) {
	args, err := decodeArgs[A](op, call)
	if err == nil && normalize != nil {
		if err := normalize(&args); err != nil {
			return args, argumentError(err)
		}
	}
	return args, err
}

// actionStep does an action, or returns the question that comes first.
type actionStep func(context.Context, actionCaller) (stepResult, error)

type stepResult struct {
	ActionResult
	asks *Question
	// yes does it once the user has agreed.
	yes actionStep
	// confirm is the question of a command, which a page without a window hands to one.
	confirm *commandConfirm
}

type commandConfirm struct {
	err  *command.ConfirmError
	args map[string]string
	// command is the one that asks.
	command string
}

// askFirst is do with args, after the question of who answers the operation, if it is an Asker
// and has one.
func askFirst[A any](who any, args A, do func(context.Context, actionCaller, A) (stepResult, error)) actionStep {
	asker, ok := who.(Asker[A])
	if !ok {
		return func(ctx context.Context, by actionCaller) (stepResult, error) { return do(ctx, by, args) }
	}
	return func(ctx context.Context, by actionCaller) (stepResult, error) {
		asked := args
		q, err := asker.Ask(ctx, &asked)
		if err != nil {
			return stepResult{}, err
		}
		yes := func(ctx context.Context, by actionCaller) (stepResult, error) { return do(ctx, by, asked) }
		if q == nil {
			return yes(ctx, by)
		}
		return stepResult{asks: q, yes: yes}, nil
	}
}

func commandStep[A, R any](m *Manager, op pageapi.ActionOp[A, R], args map[string]string, focuses bool) actionStep {
	return namedCommandStep(m, namedCommand{op: op.Operation, name: op.Name, focuses: focuses, result: func(v any) (any, error) { return commandResult[R](v) }}, args, false)
}

// namedCommand is the app's command that answers an action: the one of the action's name
// (ByCommand), or one the page names (ByMenu), with the context it runs in.
type namedCommand struct {
	op   pageapi.Operation
	name string
	// context, when not nil, replaces the page's, but for who asks: its Origin, and the plugin
	// and page it came from, whose principal the act's undo is (command.Context.Plugin).
	context *command.Context
	// focuses: the command opens a tab, and has a focus argument for whether the user goes there.
	focuses bool
	// result is the declared result of the command's JSON; nil for an action without one.
	result func(any) (any, error)
	// raw: the page gets the command's JSON as it is, a plugin's command that no operation
	// declares (pageCommand).
	raw bool
}

func namedCommandStep(m *Manager, c namedCommand, args map[string]string, agreed bool) actionStep {
	return func(ctx context.Context, by actionCaller) (stepResult, error) {
		if c.context != nil {
			uctx := *c.context
			uctx.Origin = by.context.Origin
			uctx.Plugin, uctx.PageName, uctx.PageThread = by.context.Plugin, by.context.PageName, by.context.PageThread
			by.context = uctx
		}
		if c.focuses {
			args = maps.Clone(args)
			args["focus"] = goesThere(args, by)
		}
		res, err := m.invoke(ctx, by, c.name, args, agreed)
		var ce *command.ConfirmError
		// A question with Args or Declined is about something that the command has done in
		// part already, which no declared action has an answer for. After a yes, the command
		// asks only when what it was asked about has changed since (Command.AskedAgain).
		if (!agreed || by.reask) && errors.As(err, &ce) && ce.Command == c.name && len(ce.Args) == 0 && ce.Declined == nil {
			bound := maps.Clone(args)
			maps.Copy(bound, ce.Bind)
			return stepResult{
				asks:    &Question{Title: ce.Title, Message: ce.Message, Detail: ce.Detail, Label: ce.Label, Tone: ce.Tone},
				yes:     namedCommandStep(m, c, bound, true),
				confirm: &commandConfirm{err: ce, args: args, command: c.name},
			}, nil
		}
		if err != nil {
			m.invokeFailed(by, c.name, err)
			return stepResult{}, &pageapi.Error{Code: CommandErrorCode(err), Err: invokeError(err)}
		}
		out := ActionResult{Message: res.Message, ExitCode: res.ExitCode, Undo: res.Undo}
		switch {
		case res.JSON == nil:
		case c.raw: // as CommandService.Invoke gives it, whatever the exit code
			if out.Data, err = m.commandData(c.name, res); err != nil {
				return stepResult{}, err
			}
		case res.ExitCode == 0 && c.result != nil:
			out.Data = m.actionData(c.op, func() (any, error) { return c.result(res.JSON) })
		}
		return stepResult{ActionResult: out}, nil
	}
}

// CommandErrorCode is why a command failed, for a page and for --json: the code the command
// gave its failure, if it gave one (pageapi.Error), else what kind of failure it is.
func CommandErrorCode(err error) pageapi.ErrorCode {
	var (
		coded *pageapi.Error
		left  *detached.Error
	)
	switch {
	case errors.As(err, &coded):
		return coded.Code
	case errors.As(err, &left): // before its context's error, which it wraps
		return pageapi.Running
	case errors.Is(err, command.ErrInvalidArgs):
		return pageapi.Invalid
	case errors.Is(err, command.ErrNotApplicable):
		return pageapi.NotApplicable
	case errors.Is(err, command.ErrUnavailable):
		return pageapi.Unavailable
	case errors.Is(err, context.DeadlineExceeded):
		return pageapi.Timeout
	}
	return ServiceErrorCode(err)
}

// actionData is what value returns as the page gets it, nil for an action without a result.
// The action is done by now. A result that is not the declared one is a mistake of the app,
// for the log: an error would have the page do it again, so it gets null.
func (m *Manager) actionData(op pageapi.Operation, value func() (any, error)) json.RawMessage {
	if op.Result() == reflect.TypeFor[pageapi.None]() {
		return nil
	}
	v, err := value()
	var data json.RawMessage
	if err == nil {
		data, err = EncodeResult(v, op.Name)
	}
	if err == nil && len(data) > MaxReadBytes {
		err = errors.New("result exceeds 2 MiB")
	}
	if err != nil {
		m.log.Error("a page's action ran, and its result is not the declared one", "operation", op.Name, "err", err)
		return nil
	}
	return data
}

// commandResult is the members of a command's result that R, a pointer to the declared one,
// has too.
func commandResult[R any](result any) (R, error) {
	var out R
	raw, err := json.Marshal(result)
	if message, ok := result.(proto.Message); ok {
		raw, err = ProtoJSON(message)
	}
	if err != nil {
		return out, err
	}
	var members map[string]json.RawMessage
	if err := json.Unmarshal(raw, &members); err != nil {
		return out, err
	}
	for _, f := range pageapi.Fields(reflect.TypeFor[R]().Elem()) {
		if members[f.Name] == nil && !f.Optional {
			return out, fmt.Errorf("the command's result has no %s", f.Name)
		}
	}
	return out, json.Unmarshal(raw, &out)
}

// CommandArg is the registry's name for a page's argument: the same words with hyphens. A member
// of an argument that is an object is the argument's name and its own: quote.file is quote-file.
func CommandArg(name string) string {
	var b strings.Builder
	for _, r := range name {
		if 'A' <= r && r <= 'Z' {
			b.WriteByte('-')
			r += 'a' - 'A'
		}
		b.WriteRune(r)
	}
	return b.String()
}

// commandArgs are an action's arguments as the registry takes them. What the declaration
// leaves out when it has no value is left to the command. A list of strings is a repeatable
// argument, given once for each (a value on two lines would be two); an object's members are
// arguments of their own (CommandArg); a list of objects is one argument, its JSON.
func commandArgs(args any) (map[string]string, error) {
	raw, err := json.Marshal(args)
	if err != nil {
		return nil, err
	}
	decode := json.NewDecoder(bytes.NewReader(raw))
	decode.UseNumber()
	var members map[string]any
	if err := decode.Decode(&members); err != nil {
		return nil, err
	}
	out := make(map[string]string, len(members))
	for name, v := range members {
		if err := commandArg(out, CommandArg(name), v, true); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// commandArg puts one argument in out, as commandArgs says; nested says whether an object may
// hold it.
func commandArg(out map[string]string, name string, v any, nested bool) error {
	switch v := v.(type) {
	case string, json.Number, bool:
		out[name] = fmt.Sprint(v)
	case []any:
		if slices.ContainsFunc(v, func(item any) bool { _, ok := item.(map[string]any); return ok }) && nested {
			// A list of objects is an Object arg (command.ArgSpec.Shape), which the command
			// takes as JSON: the page's own, which checkArg held to the declared shape.
			raw, err := json.Marshal(v)
			if err != nil {
				return err
			}
			out[name] = string(raw)
			return nil
		}
		values := make([]string, len(v))
		for i, item := range v {
			s, ok := item.(string)
			if !ok || strings.ContainsAny(s, "\r\n") {
				return fmt.Errorf("%w: each of %s is one line", ErrInvalidArgument, name)
			}
			values[i] = s
		}
		if len(values) > 0 {
			out[name] = strings.Join(values, "\n")
		}
	case map[string]any:
		if !nested {
			return fmt.Errorf("a command has no argument like %s", name)
		}
		for member, mv := range v {
			if err := commandArg(out, name+"-"+CommandArg(member), mv, false); err != nil {
				return err
			}
		}
	default:
		return fmt.Errorf("a command has no argument like %s", name)
	}
	return nil
}

func wholeThreadID(id string) bool {
	return len(id) > 2 && strings.HasPrefix(id, "s-") && !strings.ContainsAny(id, " ,\t\r\n")
}

// actionCaller is the page that asks for an action: what the user knows it by, and the
// context its commands run in. A plugin's page has the plugin's actor, for its log.
type actionCaller struct {
	name    string
	context command.Context
	actor   *actor
	// window: the app's window asks, just after a click in the page it shows.
	window bool
	// yes: the page or the plugin says yes to a command's question up front (command.Yes).
	// What else there is to ask stays: an Asker's question.
	yes bool
	// ask: the page opens the command's dialog in the app (command.Ask).
	ask bool
	// pick: the page has the user pick in the command's picker (command.Pick).
	pick bool
	// inDialog: the plugin hands the command's question to the user (confirm "ask"), which a
	// command with a dialog of its own asks there (command.InDialog).
	inDialog bool
	// backend: the plugin's backend asks (host/invoke), not one of its pages.
	backend bool
	// reask: a yes that no longer covers what the command would ask now is a new question, and
	// not the command's refusal. Only the page acts of CommandService.Invoke ask again; the
	// window's older ways of a page's act take the refusal.
	reask bool
}

// PageAction is an action or a navigation that a page has asked for, checked and not done yet.
type PageAction struct {
	key  readKey
	step actionStep
	by   actionCaller
	log  *slog.Logger
	// limit bounds one run (Manager.callLimit), 0 for none: a call with ask or pick, or one that
	// waits for the user (pageapi.Operation.WaitsForUser), waits in the app's dialog as long as
	// they take, and the dialog bounds the work after their answer (command.dialogWork). The user's answer to a question has its own time.
	limit time.Duration
}

// ActionResult is what an action did, or the question to ask the user first.
type ActionResult struct {
	// Data is the declared result, nil for null.
	Data json.RawMessage
	// Message is the words of a command for the user.
	Message  string
	ExitCode int
	// Question is for the app's window alone.
	Question *FrontendConfirmation
	// LayoutRevision and LayoutTab are a navigation's tab when it took the user's focus, and the
	// layout's revision with it there, for the app's window alone (command.Result.LayoutTab).
	LayoutRevision int64
	LayoutTab      string
	// Undo is how the command's change can be taken back (command.Result.Undo), for the app's
	// window, which relays the act and draws its toast; nil for none.
	Undo *pageapi.Undo
}

// FrontendConfirmation is a question that only the app's window gets. The page hears how its
// action ended.
type FrontendConfirmation struct {
	ID, Caller string
	Question
	// Yes is the action as the user was asked about it, to run if they agree.
	Yes     *PageAction
	confirm *commandConfirm
}

// action is the call of an action or a navigation, checked and ready to run. This and Run are
// the one way to them, for a plugin's page and a trusted HTML file, and whatever provides them.
func (m *Manager) action(op pageapi.Operation, call pageCall, by actionCaller) (a *PageAction, err error) {
	p, ok := m.providers[op.Name]
	if !ok || p.act == nil {
		return nil, fmt.Errorf("%w: %s is unavailable", ErrFailedPrecondition, op.Name)
	}
	log := m.log.With("operation", op.Name)
	call.ask = by.ask
	if err := guard(log, func() (err error) {
		a, err = p.act(m, call)
		return err
	}); err != nil {
		return nil, err
	}
	a.by, a.log = by, log
	if !by.ask && !by.pick && !op.WaitsForUser() {
		a.limit = m.callLimit(op)
	}
	return a, nil
}

// Key is the same for two calls that would do the same.
func (a *PageAction) Key() string { return a.key.op + " " + a.key.args }

// Run does the action. If it has a question for the user, it has done nothing and returns
// that, and the question's Yes does it.
func (a *PageAction) Run(ctx context.Context) (ActionResult, error) {
	cancel := context.CancelFunc(func() {})
	if a.limit > 0 {
		ctx, cancel = context.WithTimeout(ctx, a.limit)
	}
	defer cancel()
	var out stepResult
	err := guard(a.log, func() (err error) {
		out, err = a.step(ctx, a.by)
		return err
	})
	switch {
	case err == nil && out.asks != nil:
		yes := *a
		yes.step = out.yes
		out.Question = &FrontendConfirmation{
			Caller: a.by.name, Question: *out.asks, Yes: &yes, confirm: out.confirm,
		}
		return out.ActionResult, nil
	case err == nil:
		return out.ActionResult, nil
	case pluginsdk.ErrorCode(err) == pluginsdk.CodeInvalidParams, ReadErrorCode(err) == pageapi.Invalid:
		return ActionResult{}, fmt.Errorf("%w: %w", ErrInvalidArgument, err)
	}
	return ActionResult{}, backendError(err)
}

package command

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"unicode"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// What a thread's call asks the user first (docs/PLUGIN-VIEWS.md section 4). A sandboxed
// thread cannot reach the network or write outside its folders, but the daemon can, and does
// what the thread asks. So the calls that would get past that are put before the user, and
// so, for every thread, is what speaks for them or is their consent to give. A command says
// beside its own definition which of its calls these are (Command.Asks); everything else asks
// nothing.
//
// Such a call answers at once: it waits, with the request's id (AskedResult), and the thread
// is woken with the result. Nothing that the caller says answers the question, neither --yes
// nor confirmed. An HTML page has no turn to end, so its call asks in the app's own dialog,
// as any question of a command does, and only the user's click there answers it. The user's own
// clicks and terminal, and an installed plugin, ask nothing here.

// UserQueue is what decides whether a thread's call is asked, and the queue that asks it.
type UserQueue interface {
	// Sandboxed reports whether thread's Claude is in a sandbox. An unknown thread's is.
	Sandboxed(thread string) bool
	// Ask puts a before the user (request.Store.Ask).
	Ask(ctx context.Context, a request.Ask) (request.Request, error)
	// ReadAsk is the question before thread reads terminal id, nil when it reads it without
	// asking (request.Store.ReadAsk).
	ReadAsk(ctx context.Context, thread, id string) (*request.Ask, error)
}

// SetUserQueue is where the calls of threads ask the user. Without it they are refused: call
// it before the first Invoke.
func (r *Registry) SetUserQueue(q UserQueue) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.queue = q
}

// Allowed runs the call as the user allowed it, for the queue that carries it out. No client
// can say so.
func Allowed() InvokeOption {
	return func(o *invokeOptions) { o.allowed, o.confirmed = true, true }
}

// AskedResult is the JSON of a thread's call that waits for the user's yes, in place of the
// command's own.
type AskedResult struct {
	RequestID string               `json:"requestId" doc:"The request, for request.list."`
	State     pageapi.RequestState `json:"state" doc:"pending while it waits for the user, and running when they had allowed it for the thread before."`
}

// consentOfAgent reports a thread's call whose question is the user's consent (Command.Consent):
// only the user can give it, so it is asked in every thread, as it is in a sandboxed one.
func (c Command) consentOfAgent(ctx context.Context, uctx Context, args Args) bool {
	return uctx.Agent && c.Consent && (c.ConfirmIf == nil || c.ConfirmIf(ctx, uctx, args))
}

// reasonArg is the argument that every command with Asks has beside its own (Register).
var reasonArg = notForPages(ArgSpec{Name: "reason", Type: String,
	Description: "Why, in a sentence: the user reads it when a thread's call has to wait for their yes"})

// maxReason bounds what a thread says for its request, in characters.
const maxReason = 500

// ask puts the call before the user when it has to be asked. asked says that it was, and res
// or err is then the call's answer; otherwise the call goes on. passed says that it goes on
// because its Asks found that it needs no question (askPassed).
func (r *Registry) ask(ctx context.Context, c Command, uctx Context, args Args, o invokeOptions) (res Result, asked, passed bool, err error) {
	page := !uctx.Agent && uctx.Origin == OriginPage
	if c.Asks == nil || o.allowed || !uctx.Agent && !page || page && o.confirmed {
		return Result{}, false, false, nil
	}
	r.mu.RLock()
	queue := r.queue
	r.mu.RUnlock()
	if !c.AsksUnsandboxed && queue != nil && !queue.Sandboxed(uctx.CallerThreadID) && !c.consentOfAgent(ctx, uctx, args) {
		return Result{}, false, false, nil
	}
	a, err := c.Asks(ctx, uctx, args)
	if err != nil || a == nil {
		return Result{}, err != nil, err == nil, err
	}
	if page || o.dry { // a dry call (wouldAsk) says what would be asked, and queues nothing
		if c.SpeaksForUser {
			return Result{}, true, false, c.question(ctx, uctx, args) // the user's own question
		}
		return Result{}, true, false, pageQuestion(c, a)
	}
	if uctx.CallerThreadID == "" || queue == nil {
		return Result{}, true, false, connect.NewError(connect.CodePermissionDenied,
			fmt.Errorf("%s needs the user's yes, and only a thread can ask for it", c.Name))
	}
	// A read keeps its own action: the same terminal's read is the same request whichever way
	// the thread came to it.
	a.Thread, a.Action, a.Reason = uctx.CallerThreadID, cmp.Or(a.Action, c.Name), reasonOf(args)
	if a.Run != nil {
		a.Note += " The thread gets its output when it ends."
	}
	q, err := queue.Ask(ctx, *a)
	if err != nil {
		return Result{}, true, false, askError(err)
	}
	return askedResult(q), true, false, nil
}

// CarryOut is how the queue carries out a call that the user allowed in a thread's request:
// as that thread, with the user's yes. What the question bound is sealed here, when it runs,
// and not when it is asked, because the seal is new with each daemon: a request kept over a
// restart still carries out, "allow in this thread" remembers the same call after one, and the
// request that the thread reads holds nothing that opens another call.
func (r *Registry) CarryOut(ctx context.Context, thread string, call request.Call) (Result, error) {
	call = earlierCall(call)
	if c, ok := r.Get(call.Command); ok {
		r.sealCall(c, &call)
	}
	return r.Invoke(ctx, Context{ActiveThreadID: thread}.ByAgent(thread), call.Command, call.Args, Allowed())
}

// Recheck is the question of call, which the user has just allowed for thread, as it would be
// put again (Command.AskedAgain): what it was asked about has changed since, so that the yes does
// not cover it. Nil when the yes covers it, and when the call cannot be checked: carrying it out
// then says what is wrong. The queue checks before it carries a yes out, so that the answer can
// say that the question was put again (request.Options.Recheck).
func (r *Registry) Recheck(ctx context.Context, thread string, call request.Call) (*request.Ask, error) {
	call = earlierCall(call)
	c, ok := r.Get(call.Command)
	if !ok || c.AskedAgain == nil || c.Asks == nil {
		return nil, nil
	}
	r.sealCall(c, &call)
	args, eff, err := r.prepare(ctx, c, Context{ActiveThreadID: thread}.ByAgent(thread), call.Args, true)
	if err != nil || !c.AskedAgain(args) {
		return nil, nil //nolint:nilerr // carrying it out says what is wrong
	}
	return c.Asks(ctx, eff, args)
}

// askedResult tells a thread that q waits, and what to do meanwhile.
func askedResult(q request.Request) Result {
	then := "go on with something else, or end your turn: you are woken with the result."
	switch {
	case q.Run != nil:
		then = "go on with something else, or end your turn: you are woken with its exit code and output when it ends."
		if q.File != "" {
			then += " Once it runs, all that it prints goes to " + q.File + " as it prints, for your own tools to search."
		}
	case q.Read != nil:
		then = "go on with something else, or end your turn: you are woken with the text if the user allows it."
	}
	out := AskedResult{RequestID: q.ID, State: pageapi.RequestPending}
	msg := "This waits for the user's yes (request " + q.ID + "); nothing has been done yet. Do not ask again, wait or poll: " + then
	if q.State != request.Pending {
		out.State = pageapi.RequestRunning
		msg = "The user has allowed this for this thread before, so it runs now (request " + q.ID + "). Do not wait or poll: " + then
	}
	return Result{Message: msg, JSON: out}
}

// askError is the queue's refusal for the caller.
func askError(err error) error {
	switch {
	case errors.Is(err, request.ErrTooMany):
		return connect.NewError(connect.CodeResourceExhausted, err)
	case errors.Is(err, request.ErrClosed):
		return connect.NewError(connect.CodeUnavailable, err)
	}
	return err
}

// pageQuestion is a as the app's own dialog asks it of a page's user. What the call would look
// up again is bound to what the dialog shows.
func pageQuestion(c Command, a *request.Ask) error {
	msg := a.Note
	if box := cmp.Or(a.Command, a.Text); box != "" {
		msg = strings.TrimSpace(box + "\n\n" + a.Note)
	}
	ce := &ConfirmError{Command: c.Name, Title: a.Title, Message: msg, Label: a.Allow}
	if a.Call != nil {
		ce.Bind = a.Call.Args
	}
	return ce
}

// reasonOf is what the thread says the call is for, as one line that cannot pass for anything
// else on the card, and as a sentence of its own: the card's other lines are sentences, and a
// thread's "to read the JSON" under the title reads as one ("To read the JSON.").
func reasonOf(a Args) string {
	s := asSentence(strings.Join(strings.Fields(strings.Map(func(r rune) rune {
		if hidden(r) {
			return -1
		}
		return r
	}, a.String(reasonArg.Name))), " "))
	if r := []rune(s); len(r) > maxReason {
		return string(r[:maxReason-1]) + "…"
	}
	return s
}

// asSentence starts s with a capital and ends it with a stop. A word that is capitalized within
// ("iOS") keeps its first letter.
func asSentence(s string) string {
	r := []rune(s)
	if len(r) == 0 {
		return s
	}
	if unicode.IsLower(r[0]) && (len(r) == 1 || !unicode.IsUpper(r[1])) {
		r[0] = unicode.ToUpper(r[0])
	}
	if !strings.ContainsRune(".!?…", r[len(r)-1]) {
		r = append(r, '.')
	}
	return string(r)
}

// hidden reports whether r shows as nothing, or changes how what is around it shows: what the
// user reads on the card would not be what runs.
func hidden(r rune) bool {
	return unicode.Is(unicode.Cf, r) || unicode.Is(unicode.Cc, r) && r != '\n' && r != '\t' || r == '\u2028' || r == '\u2029'
}

// shown is arg's value v when the user can read all of it, for a call that asks.
func shown(arg, v string) error {
	for _, r := range v {
		if hidden(r) {
			return InvalidArg(arg, "it has a character that the user would not see (%U): write it so that they can read all of it", r)
		}
	}
	return nil
}

// unworkable is how an Asks refuses a call whose question it cannot work out: what, which the
// call acts on, could not be read, so neither can what a yes would carry out. Nothing runs. A
// refusal that says what is wrong with the call itself (an argument, a thing that is not there)
// is kept as it is.
func unworkable(what string, err error) error {
	if saysWhatIsWrong(err) {
		return err
	}
	return connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("what this would ask the user cannot be worked out, so nothing was done: %s: %w", what, err))
}

// saysWhatIsWrong reports a lookup's error that refuses the call by itself, whatever it would
// have asked: an argument, a thing that is not there, a state that does not allow it. Any other
// failure leaves the question unknown.
func saysWhatIsWrong(err error) bool {
	switch connect.CodeOf(err) {
	case connect.CodeInvalidArgument, connect.CodeNotFound, connect.CodeAlreadyExists, connect.CodeFailedPrecondition:
		return true
	}
	return errors.Is(err, ErrInvalidArgs)
}

// passedKey marks the context of a call whose Asks found that it needs no question.
type passedKey struct{}

// askPassed reports a call that goes on unasked because its Asks found that it needs no
// question: the caller is one that would have been asked. Where the ask and the run each read
// what the call acts on, a run that finds more than the ask did holds to what it saw, as a yes
// holds to its card: what was not asked about is not done (heldOffers).
func askPassed(ctx context.Context) bool {
	passed, _ := ctx.Value(passedKey{}).(bool)
	return passed
}

// askedOffersArg holds an update to what its question named: the offer of each one that the
// user was asked about, by name, as JSON. An update on offer that it does not name, or names
// at another offer, refuses the call, and nothing is updated.
var askedOffersArg = ArgSpec{Name: "asked-offers", Type: String, Internal: ForQuestion,
	Description: "The updates the user was asked about: one on offer that it does not name refuses the call"}

// heldOffers is what an update is held to: the offers that its question named, none when its
// question found nothing to ask (askPassed), and nil for a call that is not held, the user's own.
func heldOffers(ctx context.Context, a Args) (map[string]string, error) {
	if v := a.String(askedOffersArg.Name); v != "" {
		held := map[string]string{}
		if err := json.Unmarshal([]byte(v), &held); err != nil {
			return nil, InvalidArg(askedOffersArg.Name, "%v", err)
		}
		return held, nil
	}
	if askPassed(ctx) {
		return map[string]string{}, nil
	}
	return nil, nil
}

// offersArg is offers as askedOffersArg carries them.
func offersArg(offers map[string]string) string {
	b, _ := json.Marshal(offers) // a map of strings always encodes
	return string(b)
}

// andList is "a", "a and b", "a, b and c"; "" for none.
func andList(parts []string) string {
	switch len(parts) {
	case 0:
		return ""
	case 1:
		return parts[0]
	}
	return strings.Join(parts[:len(parts)-1], ", ") + " and " + parts[len(parts)-1]
}

// shownArgs is the first of names whose value the user could not read all of (shown).
func shownArgs(a Args, names ...string) error {
	for _, name := range names {
		if err := shown(name, a.String(name)); err != nil {
			return err
		}
	}
	return nil
}

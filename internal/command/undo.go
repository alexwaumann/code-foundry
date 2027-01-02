package command

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Undo is how a command's change is taken back, declared on the command beside Confirm and
// Asks. The registry records it for each call whose caller it can name (principal), in the
// store's own transaction (undo.Record), and puts it in the answer (Result.Undo). A call that
// fails after some of its writes keeps the undo of those, in undo.list. undo.run takes it back,
// part by part, with calls of verbs.
type Undo struct {
	Class undo.Class
	// Action is the button's words; "" for "Undo".
	Action string
	// For is how long it lives: 0 for ten minutes (undo.For), below 0 as long as what it puts back.
	For time.Duration
	// Prepare runs before the question: what the change is called, for the toast, the palette
	// and undo.list. A failure lets the call go on without an undo, asked, with a warning.
	Prepare func(ctx context.Context, c Context, a Args) (UndoPlan, error)
	// Stands is how the thing of the part p stands now, beside the change: undo.run puts back
	// only a part that stands as the change left it, and the store's sweep finishes only that.
	Stands func(ctx context.Context, p undo.Part) (undo.Where, string)
	// Back is the call that puts the part p back, run as the caller of undo.run with the verb's
	// When, questions and Asks. The verb sees the part (UndoingIn), and hands it to its store,
	// which puts it back only while it still stands as the change left it, under its own lock.
	Back func(ctx context.Context, p undo.Part) (UndoCall, error)
	// Finish does to the thing of p what the change would have done at once, once the undo ends
	// unused; nil when it holds nothing back.
	Finish func(ctx context.Context, p undo.Part)
	// AskedUnlessToast: the command's question (Confirm, as ConfirmIf narrows it) goes for a call
	// whose undo puts everything back and whose caller shows the toast with it (ShowsToast). It
	// stays everywhere else: the terminal, a thread, a page's or a plugin's own call. Only an
	// exact undo may let it go, and only for a call whose plan loses nothing (UndoPlan.Loses).
	AskedUnlessToast bool
}

// UndoPlan is what Prepare says of a call's change.
type UndoPlan struct {
	// Label is what the change did, as the user reads it: "Removed beta from “login”".
	Label string
	// Loses is what taking it back does not put back; "" for nothing. A call whose plan says
	// something is lost does not get everything back, so its undo is compensating, whatever the
	// command's class (planClass), and its question stays (Undo.AskedUnlessToast asks an exact undo).
	Loses string
}

// UndoCall is a call of a verb that puts one part of a change back.
type UndoCall struct {
	Command string
	Args    map[string]string
}

// ShowsToast reports whether the answer reaches a window that draws its toast, with the Undo in
// it: the window's own controls, and a page's act that the window relays just after the user's
// click in it (AfterClick). Only there does a question go for an undo (Undo.AskedUnlessToast).
func (c Context) ShowsToast() bool { return !c.Agent && (c.FromWindow() || c.AfterClick) }

// principal is whose the undo of c's call is, who may use it with the user: the user for the
// user's own call (ByUser, or a page's act after their click), a thread, a search or a plugin for
// its own; "" for a caller that the call does not name, which gets no undo.
func (c Context) principal() string {
	switch {
	case c.Search != "":
		return undo.SearchPrincipal(c.Search)
	case c.Agent && c.Thread != "":
		return undo.ThreadPrincipal(c.Thread)
	case c.Agent:
		return ""
	case c.ByUser() || c.ShowsToast():
		return undo.User
	case c.Plugin != "" && (c.Origin == OriginPage || c.Origin == OriginPlugin):
		return undo.PluginPrincipal(c.Plugin)
	}
	return ""
}

func (c *Command) validateUndo() error {
	u := c.Undo
	if u == nil {
		return nil
	}
	switch {
	case u.Class != undo.Exact && u.Class != undo.Compensating && u.Class != undo.Retry:
		return fmt.Errorf("Undo.Class %q is none of exact, compensating and retry", u.Class)
	case u.Prepare == nil || u.Stands == nil || u.Back == nil:
		return errors.New("Undo needs Prepare, Stands and Back")
	case u.AskedUnlessToast && (u.Class != undo.Exact || c.Confirm == ""):
		return errors.New("Undo.AskedUnlessToast lets the question go where the undo puts everything back, so it needs an exact undo and a question (Confirm)")
	case c.ReadOnly:
		return errors.New("a read-only command changes nothing to take back")
	case c.Page != nil && !slices.Contains(c.Page.Changes, "undo.list"):
		return errors.New("a page action with an undo changes undo.list: add it to Page.Changes, so that the page's undo.list has the undo when the action resolves")
	}
	return nil
}

// UndoStore is the store of undos that the registry records in (internal/store/undo).
type UndoStore interface {
	Recorder(p undo.Plan) *undo.Recorder
	Get(ctx context.Context, id, by string) (undo.Undo, error)
	List(ctx context.Context, by string) ([]undo.Undo, error)
	Take(ctx context.Context, id, by string) (undo.Undo, error)
	End(ctx context.Context, id string, left []undo.Part) error
}

// SetUndos is where the registry records undos; none records nothing. Call it before the first Invoke.
func (r *Registry) SetUndos(s UndoStore) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.undos = s
}

func (r *Registry) undoStore() UndoStore {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.undos
}

// prepareUndo is ctx for c's call with the recorder of its undo, nil for a call that records
// none: a command without one, a caller that it cannot name, an undo's own way back (undo.run
// makes no undo of its own), or a Prepare that failed, whose warning is then the second result.
func (r *Registry) prepareUndo(ctx context.Context, c Command, eff Context, args Args, o invokeOptions) (context.Context, *undo.Recorder) {
	store := r.undoStore()
	by := eff.principal()
	if c.Undo == nil || store == nil || o.wayBack != nil || o.dry || by == "" {
		return undo.WithRecorder(ctx, nil), nil
	}
	plan, err := c.Undo.Prepare(ctx, eff, args)
	rec := store.Recorder(undo.Plan{Command: c.Name, Principal: by, Class: planClass(c.Undo.Class, plan), Action: c.Undo.Action,
		Label: plan.Label, Loses: plan.Loses, For: c.Undo.For})
	if err != nil {
		r.log.Warn("undo not prepared", "command", c.Name, "err", err)
		rec.Warn("this cannot be undone: " + err.Error())
		return undo.WithRecorder(ctx, nil), rec
	}
	return undo.WithRecorder(ctx, rec), rec
}

// planClass is the class of a call's undo: an exact one whose plan says what taking it back
// does not put back is compensating, and so keeps the command's question (confirmIf).
func planClass(class undo.Class, plan UndoPlan) undo.Class {
	if class == undo.Exact && plan.Loses != "" {
		return undo.Compensating
	}
	return class
}

// withUndo is res with the undo that eff's call recorded, and the warning of one it could not. A
// thread's or a page's own undo shows in its thread too (showChange).
func (r *Registry) withUndo(ctx context.Context, eff Context, rec *undo.Recorder, res Result) Result {
	u, warning := rec.Made(ctx)
	if u != nil {
		pub := PublicUndo(*u)
		res.Undo = &pub
		r.showChange(ctx, eff, *u)
	}
	if warning != "" {
		res.Warnings = append(res.Warnings, warning)
	}
	return res
}

// PublicUndo is u as an answer carries it.
func PublicUndo(u undo.Undo) pageapi.Undo {
	return pageapi.Undo{UndoID: u.ID, Class: pageapi.UndoClass(u.Class), Action: u.Action, Label: u.Label, Loses: u.Loses, ExpiresAt: u.ExpiresAt}
}

// PublicStanding is where what a lasting undo took stands, and why, as undo.list and the events
// stream say it; empty for an undo with an expiry, whose standing nobody computes.
func PublicStanding(u undo.Undo) (pageapi.UndoStands, string) {
	if u.Stands == nil {
		return "", ""
	}
	return publicStands[u.Stands.Where], u.Stands.Why
}

var publicStands = map[undo.Where]pageapi.UndoStands{
	undo.AsLeft: pageapi.UndoAsLeft, undo.AsBefore: pageapi.UndoAsBefore, undo.Moved: pageapi.UndoMoved, undo.Gone: pageapi.UndoGone,
}

// confirmIf is whether this call of c asks its question (Confirm): as ConfirmIf says, and for a
// command whose undo lets it go (Undo.AskedUnlessToast), not where that undo puts everything back
// and the caller shows the toast with it. An undo's way back is let go there too: it takes back
// what the change it undoes put there, as the user's press asked. This is the one place that
// decides it.
func (c *Command) confirmIf(ctx context.Context, eff Context, args Args) bool {
	if c.ConfirmIf != nil && !c.ConfirmIf(ctx, eff, args) {
		return false
	}
	if c.Undo == nil || !c.Undo.AskedUnlessToast || !eff.ShowsToast() {
		return true
	}
	if rec := undo.From(ctx); rec != nil && rec.Class() == undo.Exact {
		rec.Vouch() // it may not go on without the undo now
		return false
	}
	_, back := UndoingIn(ctx)
	return !back
}

type wayBackKey struct{}

// wayBack is a call that puts back the part p of a change (undo.run): it records no undo of its
// own, and its verb hands p to its store (UndoingIn).
func wayBack(p undo.Part) InvokeOption {
	return func(o *invokeOptions) { o.wayBack = &p }
}

// UndoingIn is the part of a change that ctx's call puts back, for a verb whose store puts it
// back only while it still stands as the change left it; ok is false for any other call.
func UndoingIn(ctx context.Context) (p undo.Part, ok bool) {
	v, _ := ctx.Value(wayBackKey{}).(*undo.Part)
	if v == nil {
		return undo.Part{}, false
	}
	return *v, true
}

// errDry ends a dry call (wouldAsk) where the command would run.
var errDry = errors.New("a dry call runs nothing")

// dry is a call that goes as far as the question and runs nothing (wouldAsk).
func dry() InvokeOption { return func(o *invokeOptions) { o.dry = true } }

// wouldAsk is the question that the call would ask uctx, nil when it would ask none: nothing
// runs, and nothing is queued for the user. err is why the call would be refused before its
// question, which then could not be worked out.
func (r *Registry) wouldAsk(ctx context.Context, uctx Context, name string, raw map[string]string, opts ...InvokeOption) (*ConfirmError, error) {
	_, err := r.Invoke(ctx, uctx, name, raw, append(opts, dry())...)
	if ce, ok := errors.AsType[*ConfirmError](err); ok {
		return ce, nil
	}
	if err == nil || errors.Is(err, errDry) {
		return nil, nil
	}
	return nil, err
}

// undoRules are the commands' rules for the undo store's sweep and start (undo.Rules).
type undoRules struct{ r *Registry }

// UndoRules are the rules of the registered commands' undos, by the undo's command.
func (r *Registry) UndoRules() undo.Rules { return undoRules{r} }

func (u undoRules) Stands(ctx context.Context, rec undo.Undo, p undo.Part) (undo.Where, string) {
	c, ok := u.r.Get(rec.Command)
	if !ok || c.Undo == nil {
		return undo.Moved, "this version has no " + rec.Command
	}
	return c.Undo.Stands(ctx, p)
}

func (u undoRules) Finish(ctx context.Context, rec undo.Undo, p undo.Part) {
	if c, ok := u.r.Get(rec.Command); ok && c.Undo != nil && c.Undo.Finish != nil {
		c.Undo.Finish(ctx, p)
	}
}

package command

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/windowdialog"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// `ask` opens the app's own dialog for an action, with what the call gives filled in, and what it
// leaves out is asked there (docs/PLUGIN-VIEWS.md, section 7). The daemon names the window in front
// (internal/windowdialog), which shows the dialog and answers in one of two ways: it runs the
// command itself with the dialog's id (dialogArg, windowArg), whose result is the answer, or it
// says what the dialog made or that the user closed it (dialog.answered). The caller waits for
// that as long as the user takes, except the window itself and a thread, which nobody makes wait
// for the user. A caller that goes first closes the dialog (ViewDialogClose).

// AppDialog is a command's dialog in the app, which `ask` opens (Command.Dialog).
type AppDialog struct {
	// View is the ShowView name that opens it. Its params are what the call gives (Params), and
	// for a caller that waits the dialog's "id" and the "window" that shows it.
	View string
	// Name is the dialog as the user knows it, in the errors: "the Add Project dialog".
	Name string
	// Shows is the read that shows what came of the dialog once its work outlasts the call.
	Shows string
	// Params is what the call gives as the dialog takes it, in the context the call runs in. Nil:
	// each argument given, as it came. Its error is the call's.
	Params func(ctx context.Context, uctx Context, a Args) (map[string]string, error)
	// Threads: a thread's call opens it too, without waiting, in a window that shows the thread.
	Threads bool
	// Resolve is the answer for what the window says the dialog made (dialog.answered --value),
	// for a dialog that does more than one run of its command (project.add's adds and clones).
	// Nil: the dialog ends with a run of its command, which is the answer. params are those that
	// opened the dialog, the daemon's own: the value is the window's.
	Resolve func(ctx context.Context, params map[string]string, value string) (Result, error)
	// Guarded: what the user picks there is a thread that the page that asks could not name
	// itself, so the page has to be the one that asked, the same, at the user's answer
	// (DialogCaller.Still): one that changed closes the dialog, and nothing runs. An answer that
	// comes after the dialog ended is refused, a restart's too.
	Guarded bool
	// Pick: the dialog is the command's picker, which `pick` opens in place of `ask`: the user
	// picks one thing there, which opens nothing, and the window names it (dialog.answered done),
	// which Resolve turns into the answer from the daemon's own records.
	Pick bool
	// Closed is the answer when the user closes the dialog, for one whose close is an answer and
	// no error (picker.show's, a dialog result): how they closed it, which the window says with
	// declined (a word of userCancels), close when it says none. Nil: a close is the caller's
	// Declined error.
	Closed func(reason pageapi.DialogCancelReason) Result
	// Nothing is the answer when the window finds nothing to ask by the time it would show the
	// dialog (dialog.answered nothing), from the params that opened it: what Params answers with
	// NothingToAsk when the daemon finds so first. Nil: the dialog always has something to ask.
	Nothing func(params map[string]string) Result
}

// NothingToAsk is what a dialog's Params returns when there is nothing to ask the user, with the
// call's answer: ok, as a run with nothing to do answers, and no dialog opens (worktree.cleanup
// with no worktree that would go). It is no failure of the call, as fs.SkipDir is none of a walk:
// a caller tells "nothing to do" from "the window could not show it" by the result, not the code.
func NothingToAsk(res Result) error { return &nothingToAsk{res: res} }

type nothingToAsk struct{ res Result }

func (n *nothingToAsk) Error() string { return "nothing to ask: " + n.res.Message }

// DialogCaller is the page that a call with ask comes from, as the window's page act puts it in
// the call's context (WithDialogCaller): who it is, whether it is still there, and for a Guarded
// dialog whether it is the same.
type DialogCaller struct {
	// Name is who asks, as the dialog says it: a plugin's name, or a page's.
	Name string
	// Page is an HTML page's file name, which the app names when the page goes: "" for a plugin.
	Page string
	// Gone ends when the page is no longer there to hear the answer: its dialog closes then.
	Gone <-chan struct{}
	// Still checks again, as the user answers, that the page is the one that asked: its trust,
	// its document or mounted version and its thread. It reads them then.
	Still func() error
	// Plugin is the plugin that asks, by its id, from its backend or one of its pages: "" for
	// another caller. A plugin has one question open at a time (dialog.show).
	Plugin string
	// Backend: the plugin's backend asks, not one of its pages, which only a click lets ask. A
	// question it asks just after the user closed its last is refused (closedQuiet).
	Backend bool
	// ForUser is, for a backend's call while one of its commands runs for the user, closed when
	// the last such run ends; nil when none runs. A pick answers the user, so only such a call
	// shows one, and it closes with the run (picker.show).
	ForUser <-chan struct{}
	// Document is a trusted HTML page's document, which has one question open at a time as a
	// plugin has (owner): "" for any other caller.
	Document string
	// Window is the window that sent a page's act, where the page is on screen: "" for any other
	// caller.
	Window string
	// OverOwnDialog: the window says that the page's own dialog is on top in Window as the page
	// asks (InvokeCommandRequest.over_page_dialog). Its question is then a child of that dialog,
	// which waits for it: it opens over it at once, outside the line (dialog.show). Only the
	// window's page act sets it, never what the page sends.
	OverOwnDialog bool
}

// owner is who has one question open at a time: the plugin, from its backend or any of its pages,
// or a trusted page's document; else the name it asks under.
func (c DialogCaller) owner() string {
	switch {
	case c.Plugin != "":
		return "plugin:" + c.Plugin
	case c.Document != "":
		return "page:" + c.Document
	}
	return c.Name
}

// asker is how the errors of a question name who asks.
func (c DialogCaller) asker() string { return cmp.Or(c.Name, c.Page, "the plugin") }

// said is what the app tells the user when the caller's dialog closes because the caller went
// (or changed), while the user had it open: "" for a caller with no name, the user's own
// terminal, whose end is the user's own act.
func (c DialogCaller) said(changed bool) string {
	switch {
	case c.Page != "" && changed:
		return c.Page + " changed, so its question closed."
	case c.Page != "":
		return c.Page + " closed, so its question closed."
	case c.Name != "":
		return c.Name + " stopped, so its question closed."
	}
	return ""
}

// away is what the app tells the user when dlg closed because its window was away too long.
func (c DialogCaller) away(dlg *AppDialog) string {
	if who := cmp.Or(c.Page, c.Name); who != "" {
		return "The question from " + who + " closed while this window was away."
	}
	name := []rune(dlg.Name)
	if len(name) > 0 {
		name[0] = unicode.ToUpper(name[0])
	}
	return string(name) + " closed while this window was away."
}

type dialogCallerKey struct{}

// WithDialogCaller is ctx for a call whose dialog the page c asks for.
func WithDialogCaller(ctx context.Context, c DialogCaller) context.Context {
	return context.WithValue(ctx, dialogCallerKey{}, c)
}

// NamedDialogCaller is ctx with name as who asks, keeping what WithDialogCaller put there.
func NamedDialogCaller(ctx context.Context, name string) context.Context {
	c := dialogCallerOf(ctx)
	c.Name = name
	return WithDialogCaller(ctx, c)
}

// PluginDialogCaller is ctx for a call of the plugin id, shown as name where it is "" so far, from
// its backend or not. Its backend's question closes when stopped does; a page's goes with the page
// (WithDialogCaller).
func PluginDialogCaller(ctx context.Context, id, name string, stopped <-chan struct{}, backend bool) context.Context {
	c := dialogCallerOf(ctx)
	c.Plugin, c.Name, c.Backend = id, cmp.Or(c.Name, name), backend
	if c.Gone == nil {
		c.Gone = stopped
	}
	return WithDialogCaller(ctx, c)
}

// ForUserRun is ctx for a backend's call while one of its commands runs for the user, until done
// closes (DialogCaller.ForUser).
func ForUserRun(ctx context.Context, done <-chan struct{}) context.Context {
	c := dialogCallerOf(ctx)
	c.ForUser = done
	return WithDialogCaller(ctx, c)
}

func dialogCallerOf(ctx context.Context) DialogCaller {
	c, _ := ctx.Value(dialogCallerKey{}).(DialogCaller)
	return c
}

// AppDialogs are what `ask` needs of the daemon (Registry.SetDialogs). The zero value shows no
// dialog: a call with ask is told that no window can show it.
type AppDialogs struct {
	Emitter Emitter
	// Viewed reports whether a window shows a thread now: from a thread that no window shows, the
	// dialog does not open (a model must not pop it over what the user is doing). Nil: not checked.
	Viewed func(threadID string) bool
	// Waits are the dialogs that a caller waits for, one per window.
	Waits *windowdialog.Dialogs[DialogAnswer]
	// AckWait is how long a thread's ask waits for the window to say that it showed the dialog.
	// Zero: threadAckWait.
	AckWait time.Duration
	// Work is how long a caller waits for the work that the user started in a dialog before it
	// hears that the work goes on (pageapi.Running). Zero: the command's own (dialogWork).
	Work time.Duration
	// Questions are the plugins' questions (dialog.show), which dialog.answered answers too.
	// Nil: a plugin's question is unavailable.
	Questions *Questions
}

// DialogAnswer is how a dialog ended, in its window's answer: the result of the run of its
// command, or the value that its Resolve takes; with a decline, why the window could not show it,
// when it was not the user who closed it (couldNotShow), or the refusal of its last run that the
// user saw before they closed it (LastRefusal). Busy: the window shows that dialog already, for the
// user, and leaves it as it is. Shown: the window opened it for a thread, which does not wait for
// the user (dialogAck).
type DialogAnswer struct {
	Result *Result
	Value  string
	Busy   bool
	Shown  bool
	// Refused: the user answered a Guarded dialog after its page went or changed, so nothing ran.
	Refused error
	// LastRefusal: the refusal of the dialog's last run that the user saw before they closed it.
	LastRefusal string
	// Reason: how the user closed a dialog whose close is an answer (AppDialog.Closed).
	Reason pageapi.DialogCancelReason
	// Gone: what the dialog asked about went, or was done by another run, while it showed, in
	// the window's words: it closed with nothing left to ask (goneError).
	Gone string
	// Nothing: the window found nothing to ask by the time it would show the dialog, so it did not
	// (AppDialog.Nothing).
	Nothing bool
}

// DialogWords are the errors of the windows' dialogs for `ask` (windowdialog.Words): the
// commands say them again with the dialog's name (dialogError).
var DialogWords = windowdialog.Words{
	NoWindow: "no app window is open to show the dialog",
	Busy:     "the window in front shows a dialog for a caller already",
	Gone:     "the window closed before the dialog was answered",
	Running:  "what the user started in the dialog was still running",
	NotAsked: "no dialog of the app waits for that answer",
}

// dialogAck is the ShowView param of a thread's ask: the window answers at once that it showed the
// dialog (shown) or that it shows it already (busy), and nobody waits for the user there.
const dialogAck = "ack"

// threadAckWait is how long a thread's ask waits for the window to say that it showed the dialog:
// the window answers as the ShowView arrives, so this is only for a window that cannot.
const threadAckWait = 10 * time.Second

// ViewDialogClose is the ShowView that closes the dialog "id" in the "window": its caller went
// before the user started anything there. "said", when it is set, is what the window tells the
// user then, if it showed the dialog: "Release Notes stopped, so its question closed." A page's
// question that ends so is closed the same way (api.Page.WithWindows).
const ViewDialogClose = "dialog.close"

// dialogArg and windowArg are on the window's own run of a command from its dialog: the dialog's
// id and the window that shows it (the ShowView's), so that its result answers the caller.
var (
	dialogArg = ArgSpec{Name: "dialog", Type: String, Internal: ForWindow, Description: "The app's dialog that runs it: the ShowView's id"}
	windowArg = ArgSpec{Name: "window", Type: String, Internal: ForWindow, Description: "The window that shows that dialog: its events stream's client id"}
)

// Ask opens the command's dialog in the app (Command.Dialog) with what the call gives, and
// answers with what the user did there.
func Ask() InvokeOption { return func(o *invokeOptions) { o.ask = true } }

// Pick has the user pick in the command's picker (AppDialog.Pick), and answers with what they
// picked, opening nothing.
func Pick() InvokeOption { return func(o *invokeOptions) { o.pick = true } }

// SetDialogs gives `ask` the windows that show the dialogs.
func (r *Registry) SetDialogs(d AppDialogs) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.dialogs = d
}

func (r *Registry) appDialogs() AppDialogs {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.dialogs
}

// mayAsk refuses a call with ask that the command or the caller does not take, before anything is
// read for it.
func mayAsk(c Command, uctx Context, o invokeOptions) error {
	switch {
	case c.Dialog == nil:
		return InvalidArg("ask", "%s has no dialog in the app: give its arguments", c.Name)
	case c.Dialog.Pick:
		return InvalidArg("ask", "%s has the user pick, which pick asks for: pass pick", c.Name)
	case o.yes != "" || o.confirmed:
		return InvalidArg("ask", "ask opens the dialog, where the user answers: leave out yes")
	case uctx.FromWindow(), uctx.ByUser():
		return nil
	case uctx.Agent:
		if c.Dialog.Threads {
			return nil
		}
		return Failed(pageapi.Errorf(pageapi.Unavailable,
			"a thread does not open %s, which is the user's to start: give its arguments, or tell the user what to do in the app", c.Dialog.Name))
	case uctx.Origin == OriginPage || uctx.Origin == OriginPlugin:
		if uctx.AfterClick {
			return nil
		}
		return Failed(pageapi.Errorf(pageapi.Gesture,
			"ask opens %s, which a page or a plugin's view does only from the user's click or key press: start it in the handler, before slow awaits. A plugin's backend gives the arguments", c.Dialog.Name))
	}
	return Failed(pageapi.Errorf(pageapi.Unavailable, "ask opens %s, which only the app, the user's own terminal, a plugin's view and a trusted page do", c.Dialog.Name))
}

// mayPick refuses a call with pick that the command or the caller does not take, before anything
// is read for it. Only who waits for the user's pick may ask for one: not the window, which opens
// the picker itself, and not a thread, which reads the lists.
func mayPick(c Command, uctx Context, o invokeOptions) error {
	switch {
	case c.Dialog == nil || !c.Dialog.Pick:
		return InvalidArg("pick", "%s has no picker in the app: thread.goto, file.goto and pr.goto have one", c.Name)
	case o.ask:
		return InvalidArg("pick", "pick answers with what the user picks, and ask opens a dialog: pass one")
	case o.yes != "" || o.confirmed:
		return InvalidArg("pick", "pick has the user pick: leave out yes")
	case uctx.FromWindow():
		return InvalidArg("pick", "the window opens %s itself: leave out pick", c.Dialog.Name)
	case uctx.ByUser():
		return nil
	case uctx.Agent:
		return Failed(pageapi.Errorf(pageapi.Unavailable, "a thread does not have the user pick in %s: read the list it would show, or ask the user", c.Dialog.Name))
	case uctx.Origin == OriginPage || uctx.Origin == OriginPlugin:
		if uctx.AfterClick {
			return nil
		}
		return Failed(pageapi.Errorf(pageapi.Gesture,
			"pick opens %s, which a page or a plugin's view does only from the user's click or key press: start it in the handler, before slow awaits", c.Dialog.Name))
	}
	return Failed(pageapi.Errorf(pageapi.Unavailable, "pick opens %s, which only the user's own terminal, a plugin's view and a trusted page do", c.Dialog.Name))
}

// openDialog is a call with ask: the window and a thread open the dialog and go on, anybody else
// waits for the user's answer there.
func (r *Registry) openDialog(ctx context.Context, c Command, uctx Context, args Args) (Result, error) {
	d, dlg := r.appDialogs(), c.Dialog
	params, err := dialogParams(ctx, c, uctx, args)
	if n := (*nothingToAsk)(nil); errors.As(err, &n) {
		return n.res, nil
	}
	if err != nil {
		return Result{}, err
	}
	switch {
	case uctx.FromWindow():
		// The window's own palette or key: the window that acts shows it, and nobody waits.
		if d.Emitter == nil {
			return Result{}, dialogError(dlg, windowdialog.ErrNoWindow)
		}
		return EmitTo(d.Emitter, showViewIntent(dlg.View, params)).CLIResult(uctx), nil
	case uctx.Agent:
		if d.Emitter == nil || d.Emitter.Windows() == 0 || d.Viewed != nil && !d.Viewed(uctx.CallerThreadID) {
			return Result{}, Failed(pageapi.Errorf(pageapi.Unavailable,
				"no app window shows this thread to open %s in: give its arguments, or tell the user what to do in the app", dlg.Name))
		}
		return r.ackDialog(ctx, c, params)
	}
	return r.waitDialog(ctx, c, uctx, params)
}

// ackDialog is a thread's ask: the window in front shows c's dialog and says so at once, and the
// user's answer there goes to nobody. A dialog that the user has open already stays as it is.
func (r *Registry) ackDialog(ctx context.Context, c Command, params map[string]string) (Result, error) {
	d, dlg := r.appDialogs(), c.Dialog
	if d.Waits == nil {
		return Result{}, dialogError(dlg, windowdialog.ErrNoWindow)
	}
	wait := cmp.Or(d.AckWait, threadAckWait)
	ctx, cancel := context.WithTimeout(ctx, wait)
	defer cancel()
	var shown string
	params[dialogAck] = "true"
	ans, err := d.Waits.AskFor(ctx, c.Name, 0, func(id, window string) {
		shown = id
		params["id"], params["window"] = id, window
		d.Emitter.Emit(showViewIntent(dlg.View, params))
	})
	switch {
	case ctx.Err() != nil:
		// The daemon forgets the id, and closes nothing: a slow window may show the dialog by
		// now, with the user typing in it. Its late answer is refused quietly, and its save is an
		// ordinary run (fromDialog).
		if shown != "" {
			d.Waits.Close(shown)
		}
		return Result{}, Failed(pageapi.Errorf(pageapi.Unavailable,
			"the app did not answer within %v whether it showed %s: it may still open there", wait, dlg.Name))
	case err != nil:
		return Result{}, dialogError(dlg, err)
	case ans.Value.Busy:
		return Result{}, busyError(dlg)
	case ans.Value.Shown:
		return Result{Message: "opened " + dlg.Name + " in the app; " + dlg.Shows + " shows what the user does there"}, nil
	case ans.Value.Gone != "":
		return Result{}, goneError(ans.Value.Gone)
	case ans.Value.Nothing:
		return dlg.Nothing(params), nil
	}
	// Nobody waits for the user here: a decline is the window that could not show it.
	return Result{}, couldNotShow(dlg, ans.Value.Value)
}

// goneError is the window's answer that what the dialog asked about went while it showed, or was
// done by another run (the worktree was removed elsewhere, the pull request merged by an earlier
// try): the dialog showed and closed, with nothing left to ask. Cancelled, which pages keep quiet
// about, in the window's words alone: not couldNotShow, since it did show, and not the user's no.
func goneError(why string) error {
	return Failed(pageapi.Errorf(pageapi.Cancelled, "%s", why))
}

// couldNotShow is the window's answer that it could not show dlg, for the reason it gives: no
// act of the user's, which a decline without one is.
func couldNotShow(dlg *AppDialog, why string) error {
	if why == "" {
		return Failed(pageapi.Errorf(pageapi.Unavailable, "the app's window could not show %s", dlg.Name))
	}
	return Failed(pageapi.Errorf(pageapi.Unavailable, "the app's window could not show %s: %s", dlg.Name, why))
}

// busyError is the window's answer that the user has dlg open already, which it leaves as it is.
func busyError(dlg *AppDialog) error {
	if dlg.Pick {
		// A picker is busy while the user has the palette open for anything of theirs.
		return Failed(pageapi.Errorf(pageapi.TooMany, "the user has the palette open, which the app leaves as it is: pick again once they are done with it"))
	}
	return Failed(pageapi.Errorf(pageapi.TooMany, "the user has %s open already, which the app leaves as it is: ask again once they are done with it", dlg.Name))
}

// waitDialog has the window in front show c's dialog and waits for the user there, as long as
// they take. A caller that goes first closes it.
func (r *Registry) waitDialog(ctx context.Context, c Command, uctx Context, params map[string]string) (Result, error) {
	d, dlg := r.appDialogs(), c.Dialog
	if d.Waits == nil || d.Emitter == nil {
		return Result{}, dialogError(dlg, windowdialog.ErrNoWindow)
	}
	caller := dialogCallerOf(ctx)
	if dlg.Guarded && caller.Name != "" {
		params["caller"] = caller.Name
	}
	// The page that goes ends the wait, and its dialog closes below.
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	if caller.Gone != nil {
		go func() {
			select {
			case <-caller.Gone:
				stop()
			case <-ctx.Done():
			}
		}()
	}
	var shown, in string
	ans, err := d.Waits.AskFor(ctx, c.Name, cmp.Or(d.Work, dialogWork(c)), func(id, window string) {
		shown, in = id, window
		params["id"], params["window"] = id, window
		r.shown.Store(id, dlg)
		if dlg.Guarded && caller.Still != nil {
			r.guards.Store(id, caller)
		}
		d.Emitter.Emit(showViewIntent(dlg.View, params))
	})
	if shown != "" {
		defer r.guards.Delete(shown)
		defer r.shown.Delete(shown)
	}
	if ctx.Err() != nil && shown != "" {
		// The caller went or gave up before the user answered: the dialog closes, unless the user
		// started its work there, which goes on. The window says why when the page or the plugin
		// that asked went (Gone); not when the window gave the call up itself, as when the user
		// closed the page's tab, nor for the user's own terminal.
		gone := caller.Gone != nil && chanClosed(caller.Gone)
		closed := d.Waits.Close(shown)
		if closed {
			said := ""
			if gone {
				said = caller.said(false)
			}
			d.Emitter.Emit(showViewIntent(ViewDialogClose, map[string]string{"id": shown, "window": in, "said": said}))
		}
		if gone {
			if !closed {
				return Result{}, Failed(pageapi.Errorf(pageapi.Running,
					"the page that asked for %s has gone, and what the user started there goes on: %s shows it once it is done", dlg.Name, dlg.Shows))
			}
			return Result{}, pageGone(dlg, errors.New("it went"))
		}
		return Result{}, err
	}
	if errors.Is(err, windowdialog.ErrGone) && shown != "" {
		// The window was away for longer than a moment: should it come back still, the dialog
		// closes there with a word of why, rather than staying up with an answer that goes nowhere.
		d.Emitter.Emit(showViewIntent(ViewDialogClose, map[string]string{"id": shown, "window": in, "said": caller.away(dlg)}))
	}
	switch {
	case err != nil:
		return Result{}, dialogError(dlg, err)
	case ans.Value.Gone != "":
		return Result{}, goneError(ans.Value.Gone)
	case ans.Value.Nothing:
		return dlg.Nothing(params), nil
	case ans.Cancelled && ans.Value.LastRefusal != "":
		// The caller hears what the user saw last: still the user's no, with its reason.
		return Result{}, Failed(pageapi.Errorf(pageapi.Declined, "the user closed %s after its last try was refused: %s", dlg.Name, ans.Value.LastRefusal))
	case ans.Cancelled && dlg.Closed != nil && ans.Value.Value == "" && ans.Value.LastRefusal == "":
		return dlg.Closed(cmp.Or(ans.Value.Reason, pageapi.CancelledByClose)), nil
	case ans.Cancelled && ans.Value.Value != "":
		return Result{}, couldNotShow(dlg, ans.Value.Value)
	case ans.Cancelled:
		return Result{}, Failed(pageapi.Errorf(pageapi.Declined, "the user closed %s", dlg.Name))
	case ans.Value.Busy:
		return Result{}, busyError(dlg)
	case ans.Value.Refused != nil:
		return Result{}, ans.Value.Refused
	case ans.Value.Result != nil:
		return *ans.Value.Result, nil
	case dlg.Resolve != nil && ans.Value.Value != "":
		return dlg.Resolve(ctx, params, ans.Value.Value)
	}
	return Result{}, couldNotShow(dlg, "")
}

// dialogWork is how long the caller of c's dialog waits for the work that the user starts there,
// before it hears that the work goes on: what a page's call of c takes.
func dialogWork(c Command) time.Duration {
	if c.Page != nil && c.Page.Takes > 0 {
		return c.Page.Takes
	}
	return pageapi.CallTime
}

// pageGone is the refusal of an answer to a Guarded dialog whose page went or changed, or that
// the daemon no longer waits for: the same words for each, since the window cannot tell them apart.
func pageGone(dlg *AppDialog, why error) error {
	if dlg.Pick {
		return Failed(pageapi.Errorf(pageapi.Unavailable, "the page that asked for %s has gone or changed before the user picked, so it was told nothing: %w", dlg.Name, why))
	}
	return Failed(pageapi.Errorf(pageapi.Unavailable, "the page that asked for %s has gone or changed before the user answered, so nothing ran: %w", dlg.Name, why))
}

func chanClosed(c <-chan struct{}) bool {
	select {
	case <-c:
		return true
	default:
		return false
	}
}

// dialogError is err of the dialogs in the words of dlg.
func dialogError(dlg *AppDialog, err error) error {
	switch {
	case errors.Is(err, windowdialog.ErrNoWindow):
		return Failed(pageapi.Errorf(pageapi.Unavailable, "no app window is open to show %s: open the app (app.open), or give the arguments", dlg.Name))
	case errors.Is(err, windowdialog.ErrBusy):
		return Failed(pageapi.Errorf(pageapi.TooMany, "the window in front shows %s for a caller already, which the user answers first", dlg.Name))
	case errors.Is(err, windowdialog.ErrGone):
		return Failed(pageapi.Errorf(pageapi.Unavailable, "the window closed before the user answered %s", dlg.Name))
	case errors.Is(err, windowdialog.ErrRunning):
		return Failed(pageapi.Errorf(pageapi.Running, "what the user started in %s is still running, and goes on: %s shows it once it is done",
			dlg.Name, dlg.Shows))
	}
	return err
}

// dialogParams is what the call gives, as c's dialog takes it.
func dialogParams(ctx context.Context, c Command, uctx Context, args Args) (map[string]string, error) {
	if c.Dialog.Params != nil {
		params, err := c.Dialog.Params(ctx, uctx, args)
		if params == nil {
			params = map[string]string{}
		}
		return params, err
	}
	params := map[string]string{}
	for _, a := range c.Args {
		if a.Internal == Public && args.Given(a.Name) {
			params[a.Name] = args.String(a.Name)
		}
	}
	return params, nil
}

// notInDialog refuses the arguments of names that the call gives and dlg has no field for: a call
// with ask would lose them without a word.
func notInDialog(a Args, dlg *AppDialog, names ...string) error {
	for _, name := range names {
		if a.Given(name) {
			return InvalidArg(name, "%s does not ask for %s: give it without ask", dlg.Name, name)
		}
	}
	return nil
}

// givenParams is params with the arguments of names that the call gives, as they came.
func givenParams(args Args, params map[string]string, names ...string) map[string]string {
	for _, name := range names {
		if args.Given(name) {
			params[name] = args.String(name)
		}
	}
	return params
}

// fromDialog is the window's run of c from the dialog that a caller waits for, which answers
// that caller once it ran: ok false for any other run. Only the window's own credential gives
// those arguments (ForWindow). An id that is open for another command or in another window is
// refused. An id that the daemon does not know, because it restarted or pruned the window's
// dialogs on a reconnect, is an ordinary run: nobody waits for it, and refusing it would lose what
// the user typed, since every retry would fail the same way. A Guarded dialog's is refused all
// the same: its page may have gone.
func (r *Registry) fromDialog(c Command, args Args) (id, window string, ok bool, err error) {
	if c.Dialog == nil || c.Dialog.Resolve != nil || !args.Given(dialogArg.Name) && !args.Given(windowArg.Name) {
		return "", "", false, nil
	}
	id, window = args.String(dialogArg.Name), args.String(windowArg.Name)
	waits := r.appDialogs().Waits
	if waits == nil {
		return "", "", false, nil
	}
	of, in, open := waits.Of(id)
	if !open && c.Dialog.Guarded {
		return "", "", false, pageGone(c.Dialog, errors.New("nothing waits for the answer"))
	}
	if !open {
		return "", "", false, nil
	}
	if of != c.Name || in != window {
		return "", "", false, InvalidArg(dialogArg.Name, "no dialog of %s is open in that window", c.Name)
	}
	return id, window, true, nil
}

// runFromDialog runs c for its dialog, which then answers its caller with the result. A run that
// fails leaves the dialog open, with the error in place, and the caller waiting. A Guarded
// dialog's page is checked first, as it is for its own actions: one that went or changed while
// the dialog was up closes it, and nothing runs.
func (r *Registry) runFromDialog(ctx context.Context, c Command, eff Context, args Args, id, window string) (Result, error) {
	waits := r.appDialogs().Waits
	if err := r.stillThere(c.Dialog, id, window); err != nil {
		return Result{}, err
	}
	_ = waits.Started(id, window, true)
	res, err := c.Run(ctx, eff, args)
	if err == nil {
		err = r.checkJSON(c, res)
	}
	if err != nil {
		_ = waits.Started(id, window, false)
		return res, err
	}
	answered := res
	// A caller that went no longer hears it: what the dialog did is done all the same.
	_ = waits.Answered(id, window, windowdialog.Answer[DialogAnswer]{Value: DialogAnswer{Result: &answered}})
	return res, nil
}

// stillThere checks the page that waits for the Guarded dialog id at the user's answer: a run of
// its command, or what the user made or picked there. One that went or changed ends the dialog
// with the refusal, which its caller hears too, and the dialog closes with a word to the user.
func (r *Registry) stillThere(dlg *AppDialog, id, window string) error {
	g, ok := r.guards.Load(id)
	if !ok {
		return nil
	}
	caller := g.(DialogCaller)
	err := caller.Still()
	if err == nil {
		return nil
	}
	err = pageGone(dlg, err)
	_ = r.appDialogs().Waits.Answered(id, window, windowdialog.Answer[DialogAnswer]{Value: DialogAnswer{Refused: err}})
	r.appDialogs().Emitter.Emit(showViewIntent(ViewDialogClose, map[string]string{"id": id, "window": window, "said": caller.said(true)}))
	return err
}

// RegisterDialogAnswers registers dialog.answered, the window's answer to a dialog that ask opened.
func RegisterDialogAnswers(r *Registry) error { return r.Register(r.dialogAnswered()) }

// dialogAnswered is dialog.answered: the window's answer to a dialog that a caller waits for,
// other than a run of its command. The dialog's command says what a value is (AppDialog.Resolve).
func (r *Registry) dialogAnswered() Command {
	return Command{
		Internal:     ForWindow,
		Name:         "dialog.answered",
		NoIndex:      true,
		NoPalette:    true,
		NoKeybinding: true,
		Title:        "Answer the App's Dialog",
		Description: "The window's answer to the dialog that a call with ask had it show, or to a plugin's question (dialog.show), which is done with the id of the button that the user pressed, or declined: " +
			"the user closed it (declined; with a value, " +
			"the window could not show it, for the reason that the value gives; refused: after the refusal of its last run, which the value gives), " +
			"started the work that it asks for or saw it stop (started, stopped), or the dialog made what the value names (done). " +
			"gone: what the dialog asked about went, or was done by another run, while it showed, so it closed with nothing left to ask, for the reason that the value gives. " +
			"nothing: the window found nothing to ask by the time it would show the dialog, which the caller hears as the command's answer with nothing done. " +
			"busy: the window shows that dialog already and leaves it; shown: it opened it for a thread's ask, which does not wait.",
		Category: "Window",
		JSON:     NoJSON,
		Args: []ArgSpec{
			{Name: "dialog", Type: String, Required: true, Description: "The dialog's id, the ShowView's"},
			{Name: "window", Type: String, Required: true, Description: "The window that answers: its events stream's client id"},
			{Name: "answer", Type: Enum, Enum: []string{"done", "declined", "refused", "gone", "nothing", "started", "stopped", "busy", "shown"}, Required: true, Description: "What became of the dialog"},
			{Name: "value", Type: String, Description: "With done: what the dialog made, as its command takes it; with declined: why the window could not show the dialog, or for a question (dialog.show) or a pick (picker.show) how the user closed it (cancel, close, escape, outside); with refused: the refusal the user saw; with gone: what went, which the caller hears"},
		},
		Run: func(_ context.Context, _ Context, a Args) (Result, error) {
			id, window := a.String("dialog"), a.String("window")
			if q := r.appDialogs().Questions; q != nil {
				if ok, err := q.answered(id, window, a.String("answer"), a.String("value")); ok {
					return Result{}, err
				}
			}
			waits := r.appDialogs().Waits
			if waits == nil {
				return Result{}, connect.NewError(connect.CodeFailedPrecondition, DialogWords.Err(windowdialog.ErrNotAsked))
			}
			of, in, open := waits.Of(id)
			if !open || in != window {
				return Result{}, connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("%w: its caller stopped waiting", DialogWords.Err(windowdialog.ErrNotAsked)))
			}
			var ans windowdialog.Answer[DialogAnswer]
			switch a.String("answer") {
			case "started", "stopped":
				return Result{}, waits.Started(id, window, a.String("answer") == "started")
			case "declined":
				ans.Cancelled = true
				ans.Value.Value = strings.TrimSpace(a.String("value"))
				// For a dialog whose close is an answer, the value is how the user closed it.
				if d, _ := r.shown.Load(id); closesWithAnswer(d) && slices.Contains(userCancels, pageapi.DialogCancelReason(ans.Value.Value)) {
					ans.Value.Reason, ans.Value.Value = pageapi.DialogCancelReason(ans.Value.Value), ""
				}
			case "refused":
				if strings.TrimSpace(a.String("value")) == "" {
					return Result{}, InvalidArg("value", "refused names the refusal the user saw")
				}
				ans.Cancelled = true
				ans.Value.LastRefusal = strings.TrimSpace(a.String("value"))
			case "gone":
				if strings.TrimSpace(a.String("value")) == "" {
					return Result{}, InvalidArg("value", "gone names what went, which the caller hears")
				}
				ans.Value.Gone = strings.TrimSpace(a.String("value"))
			case "nothing":
				// By the command, not r.shown: a thread's ask (ackDialog) keeps no dialog there.
				if c, ok := r.Get(of); !ok || c.Dialog == nil || c.Dialog.Nothing == nil {
					return Result{}, InvalidArg("answer", "the dialog of %s always has something to ask", of)
				}
				ans.Value.Nothing = true
			case "busy":
				ans.Value.Busy = true
			case "shown":
				ans.Value.Shown = true
			default:
				dlg, _ := r.shown.Load(id)
				if d, _ := dlg.(*AppDialog); d == nil || d.Resolve == nil {
					return Result{}, InvalidArg("answer", "the dialog of %s answers with its own run of %s", of, of)
				}
				if strings.TrimSpace(a.String("value")) == "" {
					return Result{}, InvalidArg("value", "done names what the dialog made")
				}
				if err := r.stillThere(dlg.(*AppDialog), id, window); err != nil {
					return Result{}, err
				}
				ans.Value.Value = a.String("value")
			}
			// A caller that went no longer hears it: nothing more to do.
			_ = waits.Answered(id, window, ans)
			return Result{}, nil
		},
	}
}

// closesWithAnswer is whether a shown dialog's close is an answer (AppDialog.Closed).
func closesWithAnswer(shown any) bool {
	d, _ := shown.(*AppDialog)
	return d != nil && d.Closed != nil
}

// withDialogArgs is c with the arguments of a run from its dialog, for a command whose dialog
// ends with one (AppDialog.Resolve nil).
func withDialogArgs(c Command) Command {
	if c.Dialog == nil {
		return c
	}
	if c.Dialog.Resolve == nil {
		c.Args = append(append([]ArgSpec(nil), c.Args...), dialogArg, windowArg)
	}
	return c
}

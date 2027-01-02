package api

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"sync"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/page"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A page's act (CommandService.Invoke with a page and a gesture) is one way for both kinds of
// page. The window says which page it shows (windowPage) and that the user just clicked or typed
// in it; the daemon runs the action or the navigation, as that page may, or keeps it as a
// question (pageAsks) and answers the window with that. The user's yes is the window's next call
// (answerPage), which runs what they were asked about and nothing else.
//
// An HTML page acts while it is trusted and the same, for the thread that the window names when
// that thread is one of its owners and live, and else for none. A thread is not checked for being
// sandboxed here: the command's own questions are (command.Registry.ask), and a call for no
// thread is judged as a sandboxed one's. A plugin's page acts in its instance's context, in its
// mount.

// pageWindow is the window that sends a page's act, as it says it.
type pageWindow struct {
	// id is the window, which shows the act's question (InvokeCommandRequest.window).
	id string
	// overOwnDialog: the page's own dialog is on top there as it asks (InvokeCommandRequest.over_page_dialog).
	overOwnDialog bool
}

// caller is c with the window where the page is on screen, and what that window says of it.
func (w pageWindow) caller(c command.DialogCaller) command.DialogCaller {
	c.Window, c.OverOwnDialog = w.id, w.overOwnDialog
	return c
}

// actPage is the page's act of the operation called name. thread is the one that an HTML page acts
// for, as the window names it. view is an HTML page's view that Open holds, "" for none. session is
// the page's watches that the reply settles (InvokeCommandRequest.settle), "" for none. window is
// the one that sends it, which shows its question.
func (h *Page) actPage(ctx context.Context, doc *page.ArtifactDocument, mounted *plugin.FrontendCall, view, name, args, thread string, up plugin.Upfront, session string, window pageWindow) (*v1.InvokeCommandResponse, error) {
	if op, ok := pageapi.Lookup(name); ok && op.Kind == pageapi.Read {
		// What the page reads needs no gesture, and takes nothing from one: it is the page's read.
		data, err := h.readPage(ctx, doc, mounted, view, name, args, nil)
		if err != nil {
			return nil, err
		}
		return &v1.InvokeCommandResponse{ResultJson: data}, nil
	}
	if mounted != nil {
		return h.actPlugin(ctx, *mounted, name, args, up, session, window)
	}
	return h.actHTML(ctx, *doc, view, name, args, thread, up, session, window)
}

// withoutGesture refuses an HTML page's plugin command that comes with no click or key press:
// after the page's trust, so that an untrusted page hears that first.
func (h *Page) withoutGesture(ctx context.Context, doc page.ArtifactDocument, name string) error {
	if h.actions.actor == nil {
		return connect.NewError(connect.CodeUnimplemented, nil)
	}
	_, release, err := h.store.BeginArtifactUse(ctx, doc)
	if err != nil {
		return pageError(err)
	}
	release()
	return pageCallError(h.actions.actor.WithoutGesture(name))
}

// htmlAct is the act of an HTML page, which lasts while the page is trusted (active).
type htmlAct struct {
	doc               page.ArtifactDocument
	active            context.Context
	name, args, named string
	up                plugin.Upfront
	// thread is the one it acts for: named, if it was one of the page's owners and live.
	thread string
	// gone end when the page is no longer there: its trust, and the view that its window holds.
	gone []context.Context
	// window is the one that sends it.
	window pageWindow
}

// dialogCaller is the page of act for the app's dialog that its call with ask opens: it goes
// with its trust or its view, and is the same at the user's answer while it is trusted, the
// same document, and acts for the same thread, read then.
func (h *Page) dialogCaller(act htmlAct) command.DialogCaller {
	return act.window.caller(command.DialogCaller{Page: filepath.Base(act.doc.Path), Document: cmp.Or(act.doc.DocumentID, act.doc.Path), Gone: firstDone(act.gone), Still: func() error {
		if err := h.store.CheckArtifactUse(act.active, act.doc); err != nil {
			return err
		}
		if h.actingThread(act.active, act.doc, act.named) != act.thread {
			return errors.New("the thread that it acts for changed")
		}
		return nil
	}})
}

// firstDone ends with the first of ctxs to end.
func firstDone(ctxs []context.Context) <-chan struct{} {
	done := make(chan struct{})
	var once sync.Once
	for _, c := range ctxs {
		context.AfterFunc(c, func() { once.Do(func() { close(done) }) })
	}
	return done
}

func (h *Page) actHTML(ctx context.Context, doc page.ArtifactDocument, view, name, args, named string, up plugin.Upfront, session string, window pageWindow) (*v1.InvokeCommandResponse, error) {
	if !plugin.ArtifactAction(name) && !plugin.PluginCommand(name) {
		return nil, pageCallError(fmt.Errorf("%w: %q is no action that a page has", plugin.ErrInvalidArgument, name))
	}
	if h.actions.actor == nil {
		return nil, connect.NewError(connect.CodeUnimplemented, nil)
	}
	// The trust is held while the question waits, past this call: its end ends the question.
	active, release, err := h.store.BeginArtifactUse(context.WithoutCancel(ctx), doc)
	if err != nil {
		return nil, pageError(err)
	}
	act := htmlAct{doc: doc, active: active, name: name, args: args, named: named, up: up, thread: h.actingThread(active, doc, named), window: window}
	action, err := h.htmlAction(act)
	if err != nil {
		release()
		return nil, err
	}
	// One call of the same at a time, and 8 of a document, as for the page's other actions.
	finish, err := h.actions.begin(cmp.Or(doc.DocumentID, doc.Path), action.Key())
	if err != nil {
		release()
		return nil, err
	}
	end := func() { finish(); release() }
	gone := []context.Context{active}
	if held, ok := h.store.HeldArtifact(doc, view); ok {
		gone = append(gone, held)
	}
	act.gone = gone
	step, err := h.htmlStep(ctx, act, action)
	if err != nil {
		end()
		return nil, err
	}
	// A page in a frame that holds no view (it read no file.stat) has no stream whose end the
	// daemon sees: its question ends with its trust, an edit of a self-contained page, or the
	// window that shows it.
	file := filepath.Base(doc.Path)
	from := askFrom{by: pageAsker{page: htmlAsker(doc), who: htmlWho(doc)}, window: window.id, gone: gone, name: file, said: func() string {
		if errors.Is(context.Cause(active), page.ErrRefused) {
			return file + " is no longer trusted, so its question closed."
		}
		return file + " closed, so its question closed."
	}}
	return h.settle(ctx, session, from, step, end, false)
}

// actingThread is the thread that the page doc acts for: named, while it is one of the page's
// owners and live, and else none.
func (h *Page) actingThread(ctx context.Context, doc page.ArtifactDocument, named string) string {
	if named == "" || h.actions.live == nil || !h.actions.live(ctx, named) {
		return ""
	}
	access, err := h.store.Access(ctx, doc.Path)
	if err != nil {
		return ""
	}
	for _, o := range access.Owners {
		if o.Thread == named {
			return named
		}
	}
	return ""
}

func (h *Page) htmlAction(act htmlAct) (*plugin.PageAction, error) {
	action, err := h.actions.actor.PageAct(act.name, act.args, fmt.Sprintf("Page %q", filepath.Base(act.doc.Path)), act.thread, act.up)
	if err != nil {
		return nil, pageCallError(err)
	}
	return action, nil
}

// htmlStep runs action for act, while the page is trusted and the caller waits.
func (h *Page) htmlStep(ctx context.Context, act htmlAct, action *plugin.PageAction) (pageStep, error) {
	run, stop := context.WithCancelCause(act.active)
	defer stop(context.Canceled)
	run = command.WithDialogCaller(run, h.dialogCaller(act))
	defer context.AfterFunc(ctx, func() { stop(context.Cause(ctx)) })()
	began := time.Now()
	res, err := action.Run(run)
	if cause := context.Cause(act.active); err != nil && cause != nil {
		return pageStep{}, pageError(cause) // the end of the page's trust stopped it
	}
	if err != nil {
		return pageStep{}, pageCallError(err)
	}
	if q := res.Question; q != nil {
		if err := h.store.CheckArtifactUse(act.active, act.doc); err != nil {
			return pageStep{}, pageError(err)
		}
		return pageStep{question: q, no: func() {}, yes: func(ctx context.Context) (pageStep, error) {
			if err := h.store.CheckArtifactUse(act.active, act.doc); err != nil {
				return pageStep{}, pageError(err)
			}
			// The yes was for the page acting as act.thread. If that thread is no longer one of
			// its live owners, or became one, the call is another one: it runs as it would now,
			// and asks what it asks now.
			if now := h.actingThread(act.active, act.doc, act.named); now != act.thread {
				again := act
				again.thread = now
				action, err := h.htmlAction(again)
				if err != nil {
					return pageStep{}, err
				}
				return h.htmlStep(ctx, again, action)
			}
			return h.htmlStep(ctx, act, q.Yes)
		}}, nil
	}
	if h.store.CheckArtifactUse(act.active, act.doc) != nil {
		// It is done, and the user is told so. The page that asked is not there any more, or not
		// trusted, and what it would have got is for no other.
		res.Data = nil
	}
	return pageStep{result: res, ran: &actRun{name: act.name, began: began}}, nil
}

func (h *Page) actPlugin(ctx context.Context, mounted plugin.FrontendCall, name, args string, up plugin.Upfront, session string, window pageWindow) (*v1.InvokeCommandResponse, error) {
	if err := h.needPlugins(); err != nil {
		return nil, err
	}
	open, err := h.plugins.surfaces.MountedPage(mounted)
	if err != nil {
		return nil, pageCallError(err)
	}
	call := mounted
	call.Command, call.ArgsJSON, call.Interactive, call.Yes, call.Ask, call.Pick, call.Reask = name, args, true, up.Yes, up.Ask, up.Pick, true
	// The app's dialog that a call with ask opens goes with the mount, and checks it again at the
	// user's answer: the same plugin, enabled, on the same page.
	ctx = command.WithDialogCaller(ctx, window.caller(command.DialogCaller{Gone: open.Done(), Still: func() error {
		_, err := h.plugins.surfaces.MountedPage(mounted)
		return err
	}}))
	step, err := h.pluginStep(ctx, call)
	if err != nil {
		return nil, err
	}
	// One open question for each mount: two windows on two pull requests of one view ask apart.
	who := pluginWho(mounted)
	from := askFrom{by: pageAsker{page: who, who: who, pressed: true}, window: window.id, gone: []context.Context{open}}
	if q := step.question; q != nil {
		caller := q.Caller
		from.name = caller
		from.said = func() string { return caller + " stopped, so its question closed." }
	}
	return h.settle(ctx, session, from, step, func() {}, false)
}

// pluginStep runs call, the act of a plugin's page or the yes to its question, in its mount. The
// bound yes waits in the mounted page (plugin.frontendActions), which ends with it.
func (h *Page) pluginStep(ctx context.Context, call plugin.FrontendCall) (pageStep, error) {
	began := time.Now()
	res, err := h.plugins.surfaces.CallFrontend(ctx, call)
	if err != nil {
		return pageStep{}, pageCallError(err)
	}
	q := res.Confirmation
	if q == nil {
		return pageStep{result: plugin.ActionResult{Message: res.Message, Data: res.JSON, ExitCode: res.ExitCode, LayoutRevision: res.LayoutRevision, LayoutTab: res.LayoutTab, Undo: res.Undo}, ran: &actRun{name: call.Command, began: began}}, nil
	}
	answer := call
	answer.ConfirmationID = q.ID
	return pageStep{question: q,
		yes: func(ctx context.Context) (pageStep, error) {
			yes := answer
			yes.Approved = true
			return h.pluginStep(ctx, yes)
		},
		no: func() {
			// The mounted page lets go of the bound yes: it is told the no as the window told it.
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			_, _ = h.plugins.surfaces.CallFrontend(ctx, answer)
		},
	}, nil
}

// settle answers the window with what step did, or puts its question by the page before the
// user. What it did comes with the number that the watches of session must reach first
// (actSettled).
func (h *Page) settle(ctx context.Context, session string, from askFrom, step pageStep, end func(), afterYes bool) (*v1.InvokeCommandResponse, error) {
	if step.question == nil {
		end()
		r := step.result
		// The tab is the window's, which gives the page its data alone.
		return &v1.InvokeCommandResponse{Message: r.Message, ResultJson: string(r.Data), ExitCode: int32(r.ExitCode), Settled: h.actSettled(ctx, session, from.by.who, step.ran),
			LayoutRevision: r.LayoutRevision, LayoutTab: r.LayoutTab, UndoJson: undoJSON(r.Undo)}, nil
	}
	id, err := h.asks.open(from, afterYes, step, end)
	if err != nil {
		step.no()
		end()
		return nil, err
	}
	return &v1.InvokeCommandResponse{Asked: pageQuestion(step.question, id)}, nil
}

// answerPage is the user's answer to the page's question, as the window gives it: a yes runs
// what they were asked about and answers what that answers, or asks again when what it was about
// has changed since.
func (h *Page) answerPage(ctx context.Context, doc *page.ArtifactDocument, mounted *plugin.FrontendCall, answer *v1.PageAnswer, session string) (*v1.InvokeCommandResponse, error) {
	who := htmlWho(ptrOr(doc))
	if mounted != nil {
		who = pluginWho(*mounted)
	}
	a, err := h.asks.take(answer.GetRequestId(), who, answer.GetAllow())
	if err != nil {
		return nil, err
	}
	if !answer.GetAllow() {
		a.declined()
		return &v1.InvokeCommandResponse{}, nil
	}
	step, err := a.yes(ctx)
	if err != nil {
		a.end()
		return nil, err
	}
	return h.settle(ctx, session, a.askFrom, step, a.end, true)
}

func pageQuestion(q *plugin.FrontendConfirmation, id string) *v1.PageQuestion {
	return &v1.PageQuestion{Id: id, Caller: q.Caller, Title: q.Title, Message: q.Message, Detail: q.Detail, Label: q.Label, Tone: q.Tone}
}

// htmlAsker is whose count an HTML page's questions are in: its path, whichever document or tab.
func htmlAsker(doc page.ArtifactDocument) string { return "html\x00" + doc.Path }

// htmlWho is the HTML page that may answer its question: the same document.
func htmlWho(doc page.ArtifactDocument) string {
	return "html\x00" + doc.Path + "\x00" + doc.ArtifactID + "\x00" + doc.DocumentID
}

// pluginWho is the plugin's page that may answer its question: the same mount.
func pluginWho(call plugin.FrontendCall) string {
	return "plugin\x00" + call.Instance + "\x00" + call.Binding
}

func ptrOr[T any](p *T) T {
	var zero T
	if p == nil {
		return zero
	}
	return *p
}

var errPageAnswer = connect.NewError(connect.CodeInvalidArgument, errors.New("an answer names the page and its question, and nothing else"))

package command

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/windowdialog"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// dialog.show is a question to the user from a plugin or a trusted page: a title, a text in
// Markdown and its buttons, which the app draws in its own dialog (docs/PLUGIN-VIEWS.md, section 7,
// "A question"). The answer is resolved with the button the user pressed, or cancelled with how
// they closed it. Unlike `ask`, a question waits for the user wherever they are: with no window
// open it waits for one, and it never comes over another dialog, which the window waits out. The
// daemon keeps the questions in one queue and hands out one at a time, the oldest first, to the
// window in front (internal/windowdialog); the next goes out once that one is answered, taken back,
// or its window went, when it is first in the queue again. A page's question while its own dialog
// is on top is that dialog's child, which waits for it: it opens over it at once, outside the queue,
// in the window where the page is (DialogCaller.OverOwnDialog). A button grants nothing: what the
// caller does after a yes still asks what its actions ask. Closing a question means no: a page needs
// the user's next click to ask again (PageGesture in the window), and a plugin's backend is refused
// for a minute (closedQuiet), so that a plugin that asks after every answer leaves the user the time
// to turn it off.

// ViewDialogShow is the ShowView that shows a question in the "window": its "id", "title",
// "subtitle", "text", "notice" (JSON), "buttons" (JSON, as dialog.show takes them), "cancelLabel",
// "position", "dismissOnOutsideClick" and "dismissOnEscape" ("false" when off), and "child" ("true"
// over the asking page's own dialog). ViewDialogClose takes it back.
const ViewDialogShow = "dialog.show"

// The longest title, subtitle, text, notice, button label and Cancel label of a question, in
// characters, and its most buttons.
const (
	maxQuestionTitle    = 80
	maxQuestionSubtitle = 120
	maxQuestionText     = 2000
	maxQuestionNotice   = 300
	maxQuestionLabel    = 40
	maxQuestionButtons  = 3
)

// closedQuiet is how long after the user closed a backend's question its plugin's backend may not
// ask another: a plugin that asks again at once gets one question a minute at worst, and one that
// asks about something new tomorrow is not held up. The user's run of one of its commands ends it
// early (Questions.UserRan).
const closedQuiet = time.Minute

// QuestionWords are the errors of the windows' questions (windowdialog.Words).
var QuestionWords = windowdialog.Words{
	NoWindow: "no app window is open to show the question",
	Busy:     "the window in front shows a question already",
	Gone:     "the window closed before the question was answered",
	Running:  "the question was still open",
	NotAsked: "no question waits for that answer",
}

var buttonID = regexp.MustCompile(`^[A-Za-z0-9._-]{1,64}$`)

// userCancels are the ways a window says that the user closed a question: the others of
// pageapi.DialogCancelReason are the app's, not the user's.
var userCancels = []pageapi.DialogCancelReason{pageapi.CancelledByCancel, pageapi.CancelledByClose, pageapi.CancelledByEscape, pageapi.CancelledOutside}

// questionReply is a window's answer to a question: the button the user pressed, or how they
// closed it.
type questionReply struct {
	button string
	reason pageapi.DialogCancelReason
}

// Questions are the questions that wait for the user (dialog.show), and the windows that show
// them. The zero value asks nothing: NewQuestions.
type Questions struct {
	windows windowdialog.Windows
	waits   *windowdialog.Dialogs[questionReply]
	// children are the questions over a page's own dialog (DialogCaller.OverOwnDialog), one per
	// window, apart from waits: the question out in that window waits behind that dialog.
	children *windowdialog.Dialogs[questionReply]

	mu sync.Mutex
	// queue is oldest first: the one out, if any, is the first.
	queue []*question
	// over are the children, which are never in the queue.
	over []*question
	// wake is closed and replaced when the queue or the windows change.
	wake chan struct{}
	// closed is when the user last closed a question of each plugin's backend, by its owner (closedQuiet).
	closed map[string]time.Time
	now    func() time.Time
}

type question struct {
	// owner has one question open at a time (DialogCaller.owner).
	owner   string
	params  map[string]string
	buttons []pageapi.DialogButton
	// id is the windowdialog id while the question is out, else "".
	id string
}

// NewQuestions are the questions shown in windows, the one in front first. Call Changed when the
// windows change (api.Clients.OnChange), so that a question that waits for one goes out.
func NewQuestions(windows windowdialog.Windows) *Questions {
	return &Questions{
		windows: windows, waits: windowdialog.New[questionReply](windows, QuestionWords), children: windowdialog.New[questionReply](windows, QuestionWords),
		wake: make(chan struct{}), closed: map[string]time.Time{}, now: time.Now,
	}
}

// UserRan is the user's run of one of plugin's commands: its backend may ask again at once, even
// just after the user closed its last question.
func (q *Questions) UserRan(plugin string) {
	q.mu.Lock()
	defer q.mu.Unlock()
	delete(q.closed, DialogCaller{Plugin: plugin}.owner())
}

// Changed is a change of the windows: a window that went ends the question it held, which goes
// back to the front of the queue, and a window that came takes the first one.
func (q *Questions) Changed() {
	q.waits.Prune()
	q.children.Prune()
	q.mu.Lock()
	defer q.mu.Unlock()
	q.wakeLocked()
}

func (q *Questions) wakeLocked() {
	close(q.wake)
	q.wake = make(chan struct{})
}

// ask queues the question of caller and waits for its answer: the button, or how the user closed
// it. An owner has one question open at a time. emitter tells the windows.
func (q *Questions) ask(ctx context.Context, emitter Emitter, params map[string]string, buttons []pageapi.DialogButton, caller DialogCaller) (questionReply, error) {
	owner := caller.owner()
	mine := &question{owner: owner, params: params, buttons: buttons}
	// Only a page has a dialog of its own, in the window that sent its act.
	child := caller.OverOwnDialog && !caller.Backend && caller.Window != ""
	q.mu.Lock()
	// A refused question does not move the minute on: the plugin asks again after it, as it would have.
	if at, ok := q.closed[owner]; ok && caller.Backend && q.now().Sub(at) < closedQuiet {
		q.mu.Unlock()
		return questionReply{}, Failed(pageapi.Errorf(pageapi.Unavailable, "the user closed %s's last question a moment ago: a closed question means no, so do not ask it again", caller.asker()))
	}
	for _, other := range slices.Concat(q.queue, q.over) {
		if other.owner == owner {
			q.mu.Unlock()
			return questionReply{}, Failed(pageapi.Errorf(pageapi.TooMany, "%s has a question open already: ask the next one once the user has answered it", caller.asker()))
		}
	}
	if child {
		q.over = append(q.over, mine)
	} else {
		q.queue = append(q.queue, mine)
	}
	q.mu.Unlock()
	defer q.leave(mine)
	// The page or the plugin that goes takes its question back, as a caller that stops waiting does.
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
	if child {
		return q.askOver(ctx, emitter, mine, caller)
	}
	for {
		if err := q.turn(ctx, mine); err != nil {
			return questionReply{}, err
		}
		var window string
		ans, err := q.waits.AskFor(ctx, ViewDialogShow, 0, func(id, w string) {
			window = w
			q.show(emitter, mine, id, w, false)
		})
		id := q.out(mine)
		switch {
		case ctx.Err() != nil:
			return questionReply{}, q.takeBack(ctx, emitter, q.waits, id, window, caller)
		case errors.Is(err, windowdialog.ErrGone), errors.Is(err, windowdialog.ErrNoWindow):
			// Its window went, or went as it was to show it: should it come back, the question is
			// no longer there. The question is first in the queue still, and goes out again.
			if id != "" {
				emitter.Emit(showViewIntent(ViewDialogClose, map[string]string{"id": id, "window": window}))
			}
			continue
		case err != nil:
			return questionReply{}, err
		}
		return q.replied(ans, caller), nil
	}
}

// askOver is a child's turn: it opens at once over the page's own dialog, in the window where the
// page is, and ends with that window, since the dialog that it answers went with it.
func (q *Questions) askOver(ctx context.Context, emitter Emitter, mine *question, caller DialogCaller) (questionReply, error) {
	var window string
	ans, err := q.children.AskIn(ctx, caller.Window, ViewDialogShow, 0, func(id, w string) {
		window = w
		q.show(emitter, mine, id, w, true)
	})
	id := q.out(mine)
	switch {
	case ctx.Err() != nil:
		return questionReply{}, q.takeBack(ctx, emitter, q.children, id, window, caller)
	case errors.Is(err, windowdialog.ErrGone), errors.Is(err, windowdialog.ErrNoWindow):
		if id != "" {
			emitter.Emit(showViewIntent(ViewDialogClose, map[string]string{"id": id, "window": window}))
		}
		return questionReply{}, Failed(pageapi.Errorf(pageapi.Unavailable, "the window where %s asked closed before the question was answered", caller.asker()))
	case errors.Is(err, windowdialog.ErrBusy):
		return questionReply{}, Failed(pageapi.Errorf(pageapi.TooMany, "a question is open over that dialog already: ask the next one once the user has answered it"))
	case err != nil:
		return questionReply{}, err
	}
	return q.replied(ans, caller), nil
}

// show tells the windows that mine is out as id in window: over the page's own dialog for a child.
func (q *Questions) show(emitter Emitter, mine *question, id, window string, child bool) {
	q.mu.Lock()
	mine.id = id
	q.mu.Unlock()
	p := make(map[string]string, len(mine.params)+3)
	for k, v := range mine.params {
		p[k] = v
	}
	p["id"], p["window"] = id, window
	if child {
		p["child"] = "true"
	}
	emitter.Emit(showViewIntent(ViewDialogShow, p))
}

// takeBack is a question whose caller stopped waiting, or went: it closes in its window, with a
// word of why when the page or the plugin went, which the window says only when the user saw it.
func (q *Questions) takeBack(ctx context.Context, emitter Emitter, waits *windowdialog.Dialogs[questionReply], id, window string, caller DialogCaller) error {
	if id != "" && waits.Close(id) {
		said := ""
		if caller.Gone != nil && chanClosed(caller.Gone) {
			said = caller.said(false)
		}
		emitter.Emit(showViewIntent(ViewDialogClose, map[string]string{"id": id, "window": window, "said": said}))
	}
	return context.Cause(ctx)
}

// replied is the window's answer: a backend whose question the user closed asks no other for a
// while (closedQuiet).
func (q *Questions) replied(ans windowdialog.Answer[questionReply], caller DialogCaller) questionReply {
	if ans.Cancelled && caller.Backend {
		q.mu.Lock()
		q.closed[caller.owner()] = q.now()
		q.mu.Unlock()
	}
	return ans.Value
}

// turn waits until mine is first in the queue and a window is open.
func (q *Questions) turn(ctx context.Context, mine *question) error {
	for {
		q.mu.Lock()
		first := len(q.queue) > 0 && q.queue[0] == mine
		wake := q.wake
		q.mu.Unlock()
		if first && len(q.windows.Front()) > 0 {
			return nil
		}
		select {
		case <-wake:
		case <-ctx.Done():
			return context.Cause(ctx)
		}
	}
}

// out is the id mine had while it was out, which it no longer has.
func (q *Questions) out(mine *question) string {
	q.mu.Lock()
	defer q.mu.Unlock()
	id := mine.id
	mine.id = ""
	return id
}

// leave takes mine out of the queue, or out of the children: the next goes out.
func (q *Questions) leave(mine *question) {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.queue = slices.DeleteFunc(q.queue, func(other *question) bool { return other == mine })
	q.over = slices.DeleteFunc(q.over, func(other *question) bool { return other == mine })
	q.wakeLocked()
}

// answered is the window's answer to the question id: the button that the user pressed ("done"
// with its id), or that they closed it ("declined" with how: pageapi.DialogCancelReason, cancel
// when the window says none). ok is false for an id that is no question's.
func (q *Questions) answered(id, window, answer, value string) (ok bool, err error) {
	q.mu.Lock()
	var mine *question
	waits := q.waits
	for _, other := range q.queue {
		if other.id == id && id != "" {
			mine = other
		}
	}
	for _, other := range q.over {
		if other.id == id && id != "" {
			mine, waits = other, q.children
		}
	}
	q.mu.Unlock()
	if mine == nil {
		return false, nil
	}
	if _, in, open := waits.Of(id); !open || in != window {
		return true, connect.NewError(connect.CodeFailedPrecondition, QuestionWords.Err(windowdialog.ErrNotAsked))
	}
	var ans windowdialog.Answer[questionReply]
	switch answer {
	case "done":
		if !slices.ContainsFunc(mine.buttons, func(b pageapi.DialogButton) bool { return b.ID == value }) {
			return true, InvalidArg("value", "the question has no button %q", value)
		}
		ans.Value.button = value
	case "declined":
		// A window from before the reasons says none: the user's Cancel, as it was then.
		reason := pageapi.DialogCancelReason(cmp.Or(value, string(pageapi.CancelledByCancel)))
		if !slices.Contains(userCancels, reason) {
			return true, InvalidArg("value", "a question is declined with how the user closed it: %v", userCancels)
		}
		ans.Cancelled, ans.Value.reason = true, reason
	default:
		return true, InvalidArg("answer", "a question is answered with done and its button's id, or declined and how the user closed it")
	}
	return true, waits.Answered(id, window, ans)
}

// questionArgs are what a question shows as dialog.show gives it, each checked as the user is to
// read it: the params that the window gets, and the buttons.
func questionArgs(a Args) (map[string]string, []pageapi.DialogButton, error) {
	title, subtitle, text, cancel := strings.TrimSpace(a.String("title")), strings.TrimSpace(a.String("subtitle")), strings.TrimSpace(a.String("text")), strings.TrimSpace(a.String("cancel-label"))
	switch {
	case title == "":
		return nil, nil, InvalidArg("title", "a question has a title")
	case a.Given("cancel-label") && cancel == "":
		return nil, nil, InvalidArg("cancel-label", "Cancel's label says what closing keeps: leave it out for Cancel")
	case utf8.RuneCountInString(text) > maxQuestionText:
		return nil, nil, InvalidArg("text", "a question's text has at most %d characters", maxQuestionText)
	}
	if err := errors.Join(
		questionLine("title", title, maxQuestionTitle, "the text says the rest"),
		questionLine("subtitle", subtitle, maxQuestionSubtitle, "the text says the rest"),
		questionLine("cancel-label", cancel, maxQuestionLabel, "a button's label is short"),
		shown("text", text),
	); err != nil {
		return nil, nil, err
	}
	params := map[string]string{"title": title, "text": text}
	if subtitle != "" {
		params["subtitle"] = subtitle
	}
	if cancel != "" {
		params["cancelLabel"] = cancel
	}
	if a.Given("notice-tone") || a.Given("notice-text") {
		notice, err := questionNotice(pageapi.Tone(a.String("notice-tone")), a.String("notice-text"))
		if err != nil {
			return nil, nil, err
		}
		params["notice"] = notice
	}
	if a.String("position") == string(pageapi.DialogCenter) {
		params["position"] = "center"
	}
	if !a.Bool("dismiss-on-outside-click") {
		params["dismissOnOutsideClick"] = "false"
	}
	if !a.Bool("dismiss-on-escape") {
		params["dismissOnEscape"] = "false"
	}
	buttons, encoded, err := questionButtons(a.String("buttons"))
	if err != nil {
		return nil, nil, err
	}
	params["buttons"] = encoded
	return params, buttons, nil
}

// questionLine refuses v of the argument arg unless it is one line of at most most characters, each
// one the user would see: "" passes. why says where the rest goes.
func questionLine(arg, v string, most int, why string) error {
	switch {
	case strings.ContainsAny(v, "\n\r"):
		return InvalidArg(arg, "%s is one line: %s", arg, why)
	case utf8.RuneCountInString(v) > most:
		return InvalidArg(arg, "%s has at most %d characters: %s", arg, most, why)
	}
	return shown(arg, v)
}

// questionNotice is a question's notice as the window gets it, JSON, once checked: it has a tone
// and a text, or is not there.
func questionNotice(tone pageapi.Tone, text string) (string, error) {
	n := pageapi.DialogNotice{Tone: tone, Text: strings.TrimSpace(text)}
	switch {
	case n.Tone == "":
		return "", InvalidArg("notice-tone", "a notice has a tone, %v, with its text", n.Tone.Values())
	case n.Text == "":
		return "", InvalidArg("notice-text", "a notice has a text, with its tone")
	}
	if err := questionLine("notice-text", n.Text, maxQuestionNotice, "the question's text says the rest"); err != nil {
		return "", err
	}
	encoded, err := json.Marshal(n)
	if err != nil {
		return "", fmt.Errorf("encode notice: %w", err)
	}
	return string(encoded), nil
}

// questionButtons are a question's buttons once checked, and as the window gets them, JSON.
func questionButtons(raw string) ([]pageapi.DialogButton, string, error) {
	var buttons []pageapi.DialogButton
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&buttons); err != nil {
		return nil, "", InvalidArg("buttons", "a JSON list of {id, label, destructive}: %v", err)
	}
	if dec.More() {
		return nil, "", InvalidArg("buttons", "one JSON list of {id, label, destructive}, with nothing after it")
	}
	if len(buttons) == 0 || len(buttons) > maxQuestionButtons {
		return nil, "", InvalidArg("buttons", "a question has 1 to %d buttons; Cancel, which closes it, is the app's own", maxQuestionButtons)
	}
	seen := map[string]bool{}
	for i, b := range buttons {
		b.Label = strings.TrimSpace(b.Label)
		buttons[i] = b
		switch {
		case !buttonID.MatchString(b.ID):
			return nil, "", InvalidArg("buttons", "a button's id is 1 to 64 letters, digits, dots, dashes or underscores: %q is not", b.ID)
		case seen[b.ID]:
			return nil, "", InvalidArg("buttons", "two buttons have the id %q", b.ID)
		case b.Label == "" || strings.ContainsAny(b.Label, "\n\r"):
			return nil, "", InvalidArg("buttons", "button %q has a label of one line", b.ID)
		case utf8.RuneCountInString(b.Label) > maxQuestionLabel:
			return nil, "", InvalidArg("buttons", "button %q's label has at most %d characters", b.ID, maxQuestionLabel)
		}
		if err := shown("buttons", b.Label); err != nil {
			return nil, "", err
		}
		seen[b.ID] = true
	}
	encoded, err := json.Marshal(buttons)
	if err != nil {
		return nil, "", fmt.Errorf("encode buttons: %w", err)
	}
	return buttons, string(encoded), nil
}

// mayQuestion refuses a question from a caller that does not ask the user this way: a thread,
// which asks in its conversation, and a page's without the user's click or key press in it.
func mayQuestion(uctx Context, caller DialogCaller) error {
	switch {
	case uctx.Agent:
		return Failed(pageapi.Errorf(pageapi.Unavailable,
			"a thread asks the user in its conversation: dialog.show is for a plugin's backend and pages, and a trusted page"))
	case uctx.Origin == OriginPlugin:
		return nil
	case uctx.Origin == OriginPage && caller.Document != "" && uctx.AfterClick:
		return nil
	case uctx.Origin == OriginPage && caller.Document != "":
		return Failed(pageapi.Errorf(pageapi.Gesture,
			"a page asks the user only from their click or key press in it: start it in the handler, before slow awaits"))
	}
	return Failed(pageapi.Errorf(pageapi.Unavailable,
		"dialog.show is a question from a plugin's backend or pages, or a trusted page on screen"))
}

// RegisterDialogShow registers dialog.show, a question to the user, which the windows show
// (AppDialogs.Questions).
func RegisterDialogShow(r *Registry) error {
	return r.Register(Command{
		Name: "dialog.show",
		// A page calls pageapi.DialogShow, declared by hand: its notice is an object.
		JSON:         reflect.TypeFor[pageapi.QuestionResult](),
		NoIndex:      true,
		NoPalette:    true,
		NoKeybinding: true,
		Title:        "Ask the User a Question",
		Description: "Ask the user a question in the app's own dialog: a title, a line under it, a text in Markdown, a notice above the buttons, Cancel and the buttons given. " +
			"The answer is resolved with the button that the user pressed, or cancelled with how they closed the dialog, which is no error. " +
			"It waits for the user as long as they take: with no window open, for a window, and behind another dialog, until that one is closed; " +
			"a page's question while its own dialog is on top opens over that dialog at once. One question is open at a time for a plugin, and for a page; a call that ends takes its question back. " +
			"Cancelled means no: a page asks again only after the user's next click in it, and a backend not within a minute unless the user runs one of its commands. " +
			"For a plugin's backend and its pages, and a trusted page, from the user's click in it. A button grants nothing: an action run after it asks what it asks.",
		Category: "Plugins",
		Args: []ArgSpec{
			{Name: "title", Type: String, Required: true, Description: fmt.Sprintf("The question, one line of at most %d characters", maxQuestionTitle)},
			{Name: "subtitle", Type: String, Description: fmt.Sprintf("A muted line under the title, at most %d characters", maxQuestionSubtitle)},
			{Name: "text", Type: String, Description: fmt.Sprintf("What it is about, in Markdown, at most %d characters: no images, and a link opens only on the user's click", maxQuestionText)},
			{Name: "notice-tone", Type: Enum, Enum: pageapi.Tone("").Values(), Description: "The colour of the notice, a line above the buttons, with --notice-text: an error is read out at once"},
			{Name: "notice-text", Type: String, Description: fmt.Sprintf("What the notice says, with --notice-tone: one line of at most %d characters", maxQuestionNotice)},
			{Name: "buttons", Type: Object, Shape: reflect.TypeFor[[]pageapi.DialogButton](), Required: true, Description: fmt.Sprintf(`1 to %d buttons, left to right, the last the main one: [{"id":"save","label":"Save"}]; "destructive": true draws one in the error colour. Cancel, which closes the dialog, is the app's own`, maxQuestionButtons)},
			{Name: "cancel-label", Type: String, Description: fmt.Sprintf("What Cancel says, when that does not say what closing keeps: one line of at most %d characters", maxQuestionLabel)},
			{Name: "position", Type: Enum, Enum: pageapi.DialogPosition("").Values(), Default: string(pageapi.DialogUpper), Description: "Where the dialog is: upper, near the top; center, in the middle, for a question about what lies under it"},
			{Name: "dismiss-on-outside-click", Type: Bool, Default: "true", Description: "A click outside closes it (false: only Cancel and Escape do)"},
			{Name: "dismiss-on-escape", Type: Bool, Default: "true", Description: "Escape closes it (false: only Cancel and a click outside do)"},
		},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			caller := dialogCallerOf(ctx)
			if err := mayQuestion(uctx, caller); err != nil {
				return Result{}, err
			}
			d := r.appDialogs()
			if d.Questions == nil || d.Emitter == nil {
				return Result{}, Failed(pageapi.Errorf(pageapi.Unavailable, "no window of the app shows a question here"))
			}
			params, buttons, err := questionArgs(a)
			if err != nil {
				return Result{}, err
			}
			reply, err := d.Questions.ask(ctx, d.Emitter, params, buttons, caller)
			if err != nil {
				return Result{}, err
			}
			if reply.button == "" {
				return Result{Message: "the user closed the question (" + string(reply.reason) + ")", JSON: pageapi.QuestionResult{Status: pageapi.DialogCancelled, Reason: reply.reason}}, nil
			}
			return Result{Message: "the user pressed " + reply.button, JSON: pageapi.QuestionResult{Status: pageapi.DialogResolved, Data: &pageapi.QuestionChoice{Button: reply.button}}}, nil
		},
	})
}

package command

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/windowdialog"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// dialog.show is a plugin's question to the user: a title, a text in Markdown and its buttons, which
// the app draws in its own dialog (docs/PLUGIN-VIEWS.md, section 7, "A question"). The answer is the
// id of the button the user pressed, or that they closed it. Unlike `ask`, a question waits for the
// user wherever they are: with no window open it waits for one, and it never comes over another
// dialog, which the window waits out. The daemon keeps the questions in one queue and hands out one
// at a time, the oldest first, to the window in front (internal/windowdialog); the next goes out once
// that one is answered, taken back, or its window went, when it is first in the queue again. A
// button grants nothing: what a plugin does after a yes still asks what its actions ask. Closing a
// question means no: a plugin's page needs the user's next click to ask again (PageGesture in the
// window), and its backend is refused for a minute (closedQuiet), so that a plugin that asks after
// every answer leaves the user the time to turn it off.

// ViewDialogShow is the ShowView that shows a question in the "window": its "id", "title", "text"
// and "buttons" (JSON, as dialog.show takes them). ViewDialogClose takes it back.
const ViewDialogShow = "dialog.show"

// The longest title, text and button label of a question, in characters, and its most buttons.
const (
	maxQuestionTitle   = 80
	maxQuestionText    = 2000
	maxQuestionLabel   = 40
	maxQuestionButtons = 3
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
	NotAsked: "no question of a plugin waits for that answer",
}

var buttonID = regexp.MustCompile(`^[A-Za-z0-9._-]{1,64}$`)

// Questions are the plugins' questions that wait for the user (dialog.show), and the window that
// shows the one out. The zero value asks nothing: NewQuestions.
type Questions struct {
	windows windowdialog.Windows
	waits   *windowdialog.Dialogs[string]

	mu sync.Mutex
	// queue is oldest first: the one out, if any, is the first.
	queue []*question
	// wake is closed and replaced when the queue or the windows change.
	wake chan struct{}
	// closed is when the user last closed a question of each plugin's backend (closedQuiet).
	closed map[string]time.Time
	now    func() time.Time
}

type question struct {
	plugin  string
	params  map[string]string
	buttons []pageapi.DialogButton
	// id is the windowdialog id while the question is out, else "".
	id string
}

// NewQuestions are the questions shown in windows, the one in front first. Call Changed when the
// windows change (api.Clients.OnChange), so that a question that waits for one goes out.
func NewQuestions(windows windowdialog.Windows) *Questions {
	return &Questions{windows: windows, waits: windowdialog.New[string](windows, QuestionWords), wake: make(chan struct{}), closed: map[string]time.Time{}, now: time.Now}
}

// UserRan is the user's run of one of plugin's commands: its backend may ask again at once, even
// just after the user closed its last question.
func (q *Questions) UserRan(plugin string) {
	q.mu.Lock()
	defer q.mu.Unlock()
	delete(q.closed, plugin)
}

// Changed is a change of the windows: a window that went ends the question it held, which goes
// back to the front of the queue, and a window that came takes the first one.
func (q *Questions) Changed() {
	q.waits.Prune()
	q.mu.Lock()
	defer q.mu.Unlock()
	q.wakeLocked()
}

func (q *Questions) wakeLocked() {
	close(q.wake)
	q.wake = make(chan struct{})
}

// ask queues the question of plugin and waits for its answer: the button's id, or "" when the user
// closed it. A plugin has one question open at a time. emitter tells the windows.
func (q *Questions) ask(ctx context.Context, emitter Emitter, plugin string, params map[string]string, buttons []pageapi.DialogButton, caller DialogCaller) (string, error) {
	mine := &question{plugin: plugin, params: params, buttons: buttons}
	q.mu.Lock()
	// A refused question does not move the minute on: the plugin asks again after it, as it would have.
	if at, ok := q.closed[plugin]; ok && caller.Backend && q.now().Sub(at) < closedQuiet {
		q.mu.Unlock()
		return "", Failed(pageapi.Errorf(pageapi.Unavailable, "the user closed %s's last question a moment ago: a closed question means no, so do not ask it again", cmp.Or(caller.Name, "the plugin")))
	}
	for _, other := range q.queue {
		if other.plugin == plugin {
			q.mu.Unlock()
			return "", Failed(pageapi.Errorf(pageapi.TooMany, "%s has a question open already: ask the next one once the user has answered it", cmp.Or(caller.Name, "the plugin")))
		}
	}
	q.queue = append(q.queue, mine)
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
	for {
		if err := q.turn(ctx, mine); err != nil {
			return "", err
		}
		var window string
		ans, err := q.waits.AskFor(ctx, ViewDialogShow, 0, func(id, w string) {
			window = w
			q.mu.Lock()
			mine.id = id
			q.mu.Unlock()
			p := make(map[string]string, len(params)+2)
			for k, v := range params {
				p[k] = v
			}
			p["id"], p["window"] = id, w
			emitter.Emit(showViewIntent(ViewDialogShow, p))
		})
		id := q.out(mine)
		switch {
		case ctx.Err() != nil:
			if id != "" && q.waits.Close(id) {
				// Said only when the page or the plugin went, and the window says it only when the
				// user saw the question.
				said := ""
				if caller.Gone != nil && chanClosed(caller.Gone) {
					said = caller.said(false)
				}
				emitter.Emit(showViewIntent(ViewDialogClose, map[string]string{"id": id, "window": window, "said": said}))
			}
			return "", context.Cause(ctx)
		case errors.Is(err, windowdialog.ErrGone), errors.Is(err, windowdialog.ErrNoWindow):
			// Its window went, or went as it was to show it: should it come back, the question is
			// no longer there. The question is first in the queue still, and goes out again.
			if id != "" {
				emitter.Emit(showViewIntent(ViewDialogClose, map[string]string{"id": id, "window": window}))
			}
			continue
		case err != nil:
			return "", err
		case ans.Cancelled:
			if caller.Backend {
				q.mu.Lock()
				q.closed[plugin] = q.now()
				q.mu.Unlock()
			}
			return "", nil
		}
		return ans.Value, nil
	}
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

// leave takes mine out of the queue: the next goes out.
func (q *Questions) leave(mine *question) {
	q.mu.Lock()
	defer q.mu.Unlock()
	for i, other := range q.queue {
		if other == mine {
			q.queue = append(q.queue[:i:i], q.queue[i+1:]...)
			break
		}
	}
	q.wakeLocked()
}

// answered is the window's answer to the question id: the button that the user pressed ("done"
// with its id) or that they closed it ("declined"). ok is false for an id that is no question's.
func (q *Questions) answered(id, window, answer, value string) (ok bool, err error) {
	q.mu.Lock()
	var mine *question
	for _, other := range q.queue {
		if other.id == id && id != "" {
			mine = other
		}
	}
	q.mu.Unlock()
	if mine == nil {
		return false, nil
	}
	if _, in, open := q.waits.Of(id); !open || in != window {
		return true, connect.NewError(connect.CodeFailedPrecondition, QuestionWords.Err(windowdialog.ErrNotAsked))
	}
	var ans windowdialog.Answer[string]
	switch answer {
	case "done":
		known := false
		for _, b := range mine.buttons {
			known = known || b.ID == value
		}
		if !known {
			return true, InvalidArg("value", "the question has no button %q", value)
		}
		ans.Value = value
	case "declined":
		ans.Cancelled = true
	default:
		return true, InvalidArg("answer", "a question is answered with done and its button's id, or declined")
	}
	return true, q.waits.Answered(id, window, ans)
}

// questionArgs are the title, text and buttons of a question as dialog.show gives them, each checked
// as the user is to read it.
func questionArgs(a Args) (map[string]string, []pageapi.DialogButton, error) {
	title, text := strings.TrimSpace(a.String("title")), strings.TrimSpace(a.String("text"))
	switch {
	case title == "":
		return nil, nil, InvalidArg("title", "a question has a title")
	case strings.ContainsAny(title, "\n\r"):
		return nil, nil, InvalidArg("title", "a title is one line: the text says the rest")
	case utf8.RuneCountInString(title) > maxQuestionTitle:
		return nil, nil, InvalidArg("title", "a title has at most %d characters: the text says the rest", maxQuestionTitle)
	case utf8.RuneCountInString(text) > maxQuestionText:
		return nil, nil, InvalidArg("text", "a question's text has at most %d characters", maxQuestionText)
	}
	if err := errors.Join(shown("title", title), shown("text", text)); err != nil {
		return nil, nil, err
	}
	var buttons []pageapi.DialogButton
	dec := json.NewDecoder(strings.NewReader(a.String("buttons")))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&buttons); err != nil {
		return nil, nil, InvalidArg("buttons", "a JSON list of {id, label, destructive}: %v", err)
	}
	if dec.More() {
		return nil, nil, InvalidArg("buttons", "one JSON list of {id, label, destructive}, with nothing after it")
	}
	if len(buttons) == 0 || len(buttons) > maxQuestionButtons {
		return nil, nil, InvalidArg("buttons", "a question has 1 to %d buttons; Cancel, which closes it, is the app's own", maxQuestionButtons)
	}
	seen := map[string]bool{}
	for i, b := range buttons {
		b.Label = strings.TrimSpace(b.Label)
		buttons[i] = b
		switch {
		case !buttonID.MatchString(b.ID):
			return nil, nil, InvalidArg("buttons", "a button's id is 1 to 64 letters, digits, dots, dashes or underscores: %q is not", b.ID)
		case seen[b.ID]:
			return nil, nil, InvalidArg("buttons", "two buttons have the id %q", b.ID)
		case b.Label == "" || strings.ContainsAny(b.Label, "\n\r"):
			return nil, nil, InvalidArg("buttons", "button %q has a label of one line", b.ID)
		case utf8.RuneCountInString(b.Label) > maxQuestionLabel:
			return nil, nil, InvalidArg("buttons", "button %q's label has at most %d characters", b.ID, maxQuestionLabel)
		}
		if err := shown("buttons", b.Label); err != nil {
			return nil, nil, err
		}
		seen[b.ID] = true
	}
	encoded, err := json.Marshal(buttons)
	if err != nil {
		return nil, nil, fmt.Errorf("encode buttons: %w", err)
	}
	return map[string]string{"title": title, "text": text, "buttons": string(encoded)}, buttons, nil
}

// RegisterDialogShow registers dialog.show, a plugin's question to the user, which the windows
// show (AppDialogs.Questions).
func RegisterDialogShow(r *Registry) error {
	return r.Register(Command{
		Name:         "dialog.show",
		Page:         &PageAction{WaitsForUser: true, PluginsOnly: true},
		JSON:         reflect.TypeFor[pageapi.DialogShowResult](),
		NoIndex:      true,
		NoPalette:    true,
		NoKeybinding: true,
		Title:        "Ask the User a Question",
		Description: "Ask the user a question in the app's own dialog: a title, a text in Markdown, Cancel and the buttons given. The answer is the button that the user pressed, " +
			"or closed when they closed the dialog. It waits for the user as long as they take: with no window open, for a window, and behind another dialog, " +
			"until that one is closed. A plugin has one question open at a time; a call that ends takes its question back. " +
			"Closed means no: a page asks again only after the user's next click in it, and a backend not within a minute unless the user runs one of its commands. " +
			"For a plugin's backend and its own pages. A button grants nothing: an action run after it asks what it asks.",
		Category: "Plugins",
		Args: []ArgSpec{
			{Name: "title", Type: String, Required: true, Description: fmt.Sprintf("The question, one line of at most %d characters", maxQuestionTitle)},
			{Name: "text", Type: String, Description: fmt.Sprintf("What it is about, in Markdown, at most %d characters: no images, and a link opens only on the user's click", maxQuestionText)},
			{Name: "buttons", Type: Object, Shape: reflect.TypeFor[[]pageapi.DialogButton](), Required: true, Description: fmt.Sprintf(`1 to %d buttons, left to right, the last the main one: [{"id":"save","label":"Save"}]; "destructive": true draws one in the error colour. Cancel, which closes the dialog, is the app's own`, maxQuestionButtons)},
		},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			if uctx.Agent || uctx.Origin != OriginPlugin {
				return Result{}, Failed(pageapi.Errorf(pageapi.Unavailable,
					"dialog.show is a plugin's question: its backend and its own pages ask it. A thread asks the user in its conversation"))
			}
			d := r.appDialogs()
			if d.Questions == nil || d.Emitter == nil {
				return Result{}, Failed(pageapi.Errorf(pageapi.Unavailable, "no window of the app shows a plugin's questions here"))
			}
			params, buttons, err := questionArgs(a)
			if err != nil {
				return Result{}, err
			}
			caller := dialogCallerOf(ctx)
			button, err := d.Questions.ask(ctx, d.Emitter, cmp.Or(caller.Plugin, caller.Name), params, buttons, caller)
			if err != nil {
				return Result{}, err
			}
			if button == "" {
				return Result{Message: "the user closed the question", JSON: pageapi.DialogShowResult{Closed: true}}, nil
			}
			return Result{Message: "the user pressed " + button, JSON: pageapi.DialogShowResult{Button: button}}, nil
		},
	})
}

package command

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A toast's button with the caller's own words (notification.post --toast --action): its call
// waits for the user's press, or for the toast to go without one, and says which. The window
// shows it as a link "answer:<id>" worded with the action, and tells the daemon with
// notification.toast.answer: pressed, or closed when its toast went (its timer, its ×). The press
// goes back only to the call that posted it.

const (
	// maxToastAction is the most characters of a toast's button: a word or two ("Undo", "Reopen").
	maxToastAction = 24
	// toastActionWait is the longest that a post waits for the press. A toast with a button goes
	// after 8 s, but not while the pointer or the keyboard is on it, and a window that goes says
	// nothing.
	toastActionWait = time.Minute
	// toastPressed and toastClosed are what the call says (pageapi.NotificationPosted.Action).
	toastPressed = "pressed"
	toastClosed  = "closed"
	// viewToastClose is the ShowView that takes the toast down in every window: it was pressed in
	// one, or its caller went, whose button means nothing any more.
	viewToastClose = "notification.toast.close"
)

// toastAnswers are the toasts whose post waits for its button, by their id.
type toastAnswers struct {
	mu      sync.Mutex
	waiting map[string]chan string
}

func (t *toastAnswers) add() (string, chan string) {
	var b [8]byte
	_, _ = rand.Read(b[:])
	id := "toast-" + hex.EncodeToString(b[:])
	// Each window that shows it answers once.
	ch := make(chan string, 16)
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.waiting == nil {
		t.waiting = map[string]chan string{}
	}
	t.waiting[id] = ch
	return id, ch
}

func (t *toastAnswers) drop(id string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	delete(t.waiting, id)
}

// answer passes a window's answer to the post that waits for it: false when none does.
func (t *toastAnswers) answer(id, answer string) bool {
	t.mu.Lock()
	ch, ok := t.waiting[id]
	t.mu.Unlock()
	if !ok {
		return false
	}
	select {
	case ch <- answer:
	default:
	}
	return true
}

// toastAction is --action, checked: "" for none.
func toastAction(a Args) (string, error) {
	if !a.Has("action") {
		return "", nil
	}
	label := strings.TrimSpace(a.String("action"))
	switch {
	case label == "" || strings.ContainsAny(label, "\r\n"):
		return "", InvalidArg("action", "the button's words: one line, such as Undo")
	case utf8.RuneCountInString(label) > maxToastAction:
		return "", InvalidArg("action", "the button's words take at most %d characters", maxToastAction)
	case a.String("thread") != "":
		return "", InvalidArg("action", "a toast has one button: the thread's Open, or the action")
	}
	return label, nil
}

// waitToastAction emits n, whose button is worded label, and waits until a window says that it
// was pressed, until every window that showed it says that it went, or until the caller goes or
// toastActionWait passes. A toast that nobody saw, or whose caller went, is closed.
func (t *toastAnswers) waitToastAction(ctx context.Context, e Emitter, n *v1.UiIntent_Notify, label string) (pageapi.NotificationPosted, string) {
	id, ch := t.add()
	defer t.drop(id)
	n.Link, n.LinkLabel = "answer:"+id, label
	res := EmitTo(e, &v1.UiIntent{Intent: &v1.UiIntent_Notify_{Notify: n}})
	posted := pageapi.NotificationPosted{Windows: &res.Windows}
	closed := func(close bool) (pageapi.NotificationPosted, string) {
		if close {
			EmitTo(e, showViewIntent(viewToastClose, map[string]string{"toast": id}))
		}
		answer := toastClosed
		posted.Action = &answer
		if res.Windows == 0 {
			return posted, res.Message()
		}
		return posted, "the toast went without a press of " + label
	}
	if res.Windows == 0 {
		return closed(false)
	}
	timer := time.NewTimer(toastActionWait)
	defer timer.Stop()
	for went := 0; ; {
		select {
		case answer := <-ch:
			if answer == toastPressed {
				// The other windows' toasts go with it: it was answered.
				EmitTo(e, showViewIntent(viewToastClose, map[string]string{"toast": id}))
				posted.Action = &answer
				return posted, fmt.Sprintf("the user pressed %s", label)
			}
			if went++; went >= res.Windows {
				return closed(false)
			}
		case <-dialogCallerOf(ctx).Gone:
			return closed(true)
		case <-ctx.Done():
			return closed(true)
		case <-timer.C:
			return closed(true)
		}
	}
}

// notificationToastAnswer is the window's notification.toast.answer: the user pressed the
// button of a toast whose post waits for it, or the toast went without a press.
func notificationToastAnswer(t *toastAnswers) Command {
	return Command{
		Internal:     ForWindow,
		Name:         "notification.toast.answer",
		NoPalette:    true,
		NoIndex:      true,
		NoKeybinding: true,
		Title:        "Notifications: Answer Toast",
		Description:  "Say that a toast's button was pressed, or that the toast went without a press, to the post that waits for it.",
		Category:     "Notifications",
		JSON:         NoJSON,
		Args: []ArgSpec{
			{Name: "toast", Type: String, Required: true, Description: "The toast, as its link names it"},
			{Name: "answer", Type: Enum, Enum: []string{toastPressed, toastClosed}, Required: true, Description: "What became of it"},
		},
		Run: func(_ context.Context, _ Context, a Args) (Result, error) {
			id := a.String("toast")
			// An answer after the post stopped waiting changes nothing: another window's, or late.
			if !t.answer(id, a.String("answer")) {
				return Result{Message: fmt.Sprintf("nobody waits for %s any more", id)}, nil
			}
			return Result{Message: fmt.Sprintf("told the post of %s: %s", id, a.String("answer"))}, nil
		},
	}
}

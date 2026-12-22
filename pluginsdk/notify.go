package pluginsdk

import (
	"context"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// Notifications: a plugin posts a notification to the bell
// in the app's top bar, and withdraws it by its key when what it reported is over. The
// host keeps one notification per plugin and key:
//
//   - the same key with the same content is dropped (no new card, no toast);
//   - the same key with changed content updates the card in place (no new toast);
//   - a key the user dismissed stays dismissed while its content is unchanged, and
//     comes back only when the content changes;
//   - no key: the host derives one from the title, body and thread.
//
// The host raises the arrival toast itself: a plugin never toasts for a notification.
//
// An event a thread may be waiting for is reported once, with the notification attached
// to the wake fire (WakeFire.Notification): the host delivers the wake, then raises a normal
// notification only when no subscribed thread got the wake; a time-sensitive one is
// raised either way.

// Notification levels (pageapi.NotificationLevel). There is no success level.
const (
	// NotifyInfo is something to know, and the level of a notification without one.
	NotifyInfo pageapi.NotificationLevel = "info"
	// NotifyWarning is something that may need the user.
	NotifyWarning pageapi.NotificationLevel = "warning"
	// NotifyError is something that failed.
	NotifyError pageapi.NotificationLevel = "error"
)

// ActionKind is what a notification's button does.
type ActionKind string

func (ActionKind) Values() []string {
	return []string{string(ActionCommand), string(ActionSend), string(ActionStart), string(ActionOpen)}
}

// The values of ActionKind.
const (
	// ActionCommand runs one of this plugin's manifest commands with Args, as the palette
	// would (its confirm, if any, asks the user first, unless Confirm answers).
	ActionCommand ActionKind = "command"
	// ActionSend sends Text to the thread Thread.
	ActionSend ActionKind = "send"
	// ActionStart starts a thread with Prompt, in Project or without a project.
	ActionStart ActionKind = "start"
	// ActionOpen opens URL (http or https) in the browser.
	ActionOpen ActionKind = "open"
)

// Notification limits (characters), as the host enforces them.
const (
	// MaxNotificationKey is the most characters of Notification.Key.
	MaxNotificationKey = 200
	// MaxNotificationTitle is the most characters of Notification.Title.
	MaxNotificationTitle = 120
	// MaxNotificationBody is the most characters of Notification.Body.
	MaxNotificationBody = 1000
	// MaxNotificationActions is how many buttons a notification may have.
	MaxNotificationActions = 3
	// MaxActionLabel is the most characters of NotificationAction.Label.
	MaxActionLabel = 32
)

// Notification is notification/post's params, and the notification attached to a wake
// fire (WakeFire.Notification).
type Notification struct {
	// Key identifies it among this plugin's notifications (at most 200 characters, not
	// starting with "auto:"); "" lets the host derive one from title,
	// body and thread.
	Key string `json:"key,omitempty"`
	// Level is NotifyInfo when it is left out.
	Level pageapi.NotificationLevel `json:"level,omitempty"`
	// TimeSensitive sorts it first, tints it, bounces the Dock icon and counts it in the
	// Dock badge. Separate from Level: keep it for what cannot wait.
	TimeSensitive bool `json:"timeSensitive,omitempty"`
	// Title is required: one short line (at most 120 characters).
	Title string `json:"title"`
	// Body is optional detail (at most 1000 characters).
	Body string `json:"body,omitempty"`
	// Thread is the id of the thread it is about (it must exist); the card links to it.
	Thread string `json:"thread,omitempty"`
	// ShowAt keeps it out of the bell until then (the host holds the timer).
	ShowAt time.Time `json:"showAt,omitzero"`
	// Actions are at most three buttons, the primary first. Dismiss and Snooze are the
	// host's, on every card: never add them.
	Actions []NotificationAction `json:"actions,omitempty"`
}

// NotificationAction is a button on a notification. Only the fields of its Kind are set.
type NotificationAction struct {
	// Label is the button's text (at most 32 characters).
	Label string `json:"label"`
	// Kind says what the button does, and so which of the fields below are set.
	Kind ActionKind `json:"kind"`
	// ActionCommand: one of this plugin's manifest command names, and its args (names
	// the command declares).
	Command string `json:"command,omitempty"`
	// Args are the command's, by name.
	Args map[string]string `json:"args,omitempty"`
	// Confirm says what happens to the command's own question: ConfirmAsk, the default, asks
	// the user, and ConfirmYes answers it, so the button runs the command at once.
	Confirm Confirm `json:"confirm,omitempty"`
	// ActionSend: the thread's id and the text.
	Thread string `json:"thread,omitempty"`
	// Text is the message that it sends.
	Text string `json:"text,omitempty"`
	// ActionStart: the first prompt, and the project's id (left out for a thread without
	// one).
	Prompt string `json:"prompt,omitempty"`
	// Project is the id of the project that the new thread is in.
	Project string `json:"project,omitempty"`
	// ActionOpen: the URL.
	URL string `json:"url,omitempty"`
	// Resolves says whether pressing it closes the notification. Nil takes the kind's
	// default: true for command, send and start, false for open.
	Resolves *bool `json:"resolves,omitempty"`
}

// CommandAction is an ActionCommand button running command with args.
func CommandAction(label, command string, args map[string]string) NotificationAction {
	return NotificationAction{Label: label, Kind: ActionCommand, Command: command, Args: args}
}

// SendAction is an ActionSend button sending text to a thread.
func SendAction(label, threadID, text string) NotificationAction {
	return NotificationAction{Label: label, Kind: ActionSend, Thread: threadID, Text: text}
}

// StartAction is an ActionStart button starting a thread with prompt in project ("" for
// none).
func StartAction(label, prompt, projectID string) NotificationAction {
	return NotificationAction{Label: label, Kind: ActionStart, Prompt: prompt, Project: projectID}
}

// OpenAction is an ActionOpen button opening url.
func OpenAction(label, url string) NotificationAction {
	return NotificationAction{Label: label, Kind: ActionOpen, URL: url}
}

// NotifyOutcome is what a post did.
type NotifyOutcome string

func (NotifyOutcome) Values() []string {
	return []string{string(NotifyPosted), string(NotifyScheduled), string(NotifyUpdated), string(NotifyUnchanged), string(NotifyRouted)}
}

// The values of NotifyOutcome.
const (
	// NotifyPosted: it arrived in the bell (the host toasts it).
	NotifyPosted NotifyOutcome = "posted"
	// NotifyScheduled: it waits for its ShowAt.
	NotifyScheduled NotifyOutcome = "scheduled"
	// NotifyUpdated: the key's notification took the new content in place, no toast.
	NotifyUpdated NotifyOutcome = "updated"
	// NotifyUnchanged: the key has this content already (Status says whether it is
	// shown, snoozed, scheduled, or the user dismissed or resolved it): nothing changed.
	NotifyUnchanged NotifyOutcome = "unchanged"
	// NotifyRouted: the notification was attached to a wake fire that a subscribed
	// thread got, so it was not raised (a normal one only; WakeFireResult).
	NotifyRouted NotifyOutcome = "routed"
)

// NotifyResult is what a post did.
type NotifyResult struct {
	// ID is the notification's id ("n-…"); empty when Outcome is NotifyRouted.
	ID string `json:"id,omitempty"`
	// Key is the notification's key (the derived one when the post gave none).
	Key string `json:"key,omitempty"`
	// Outcome is what the post did.
	Outcome NotifyOutcome `json:"outcome"`
	// Status is the notification as the bell has it after the post. Left out when routed.
	Status pageapi.NotificationStatus `json:"status,omitempty"`
}

// NotificationWithdraw is notification/withdraw's params.
type NotificationWithdraw struct {
	// Key is the notification's (Notification.Key).
	Key string `json:"key"`
}

// NotificationWithdrawResult is notification/withdraw's answer: whether an active
// notification went (false when the key has none, or the user already closed it).
type NotificationWithdrawResult struct {
	// Withdrawn: a notification went.
	Withdrawn bool `json:"withdrawn"`
}

// Notify posts a notification to the bell and says what the
// host did with it (the key rules above). For an event a thread may be waiting on, use
// FireWake with a Notification instead.
func (h *Host) Notify(ctx context.Context, n Notification) (NotifyResult, error) {
	var res NotifyResult
	err := h.conn.Call(ctx, hostkit.MethodNotificationPost, n, &res)
	return res, err
}

// WithdrawNotification withdraws the plugin's notification with a key (what it reported is
// over) and says whether an active one went. A key with none is not an error.
func (h *Host) WithdrawNotification(ctx context.Context, p NotificationWithdraw) (NotificationWithdrawResult, error) {
	var res NotificationWithdrawResult
	err := h.conn.Call(ctx, hostkit.MethodNotificationWithdraw, p, &res)
	return res, err
}

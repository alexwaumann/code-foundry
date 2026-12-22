package pluginsdk

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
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
// to the wake fire (FireWakeNotify): the host delivers the wake, then raises a normal
// notification only when no subscribed thread got the wake; a time-sensitive one is
// raised either way.

const (
	// MethodNotificationPost (plugin → host request): Notification → NotifyResult.
	MethodNotificationPost = "notification/post"
	// MethodNotificationWithdraw (plugin → host request): NotificationWithdraw →
	// NotificationWithdrawResult.
	MethodNotificationWithdraw = "notification/withdraw"
)

// Notification levels (pageapi.NotificationLevel). There is no success level.
const (
	NotifyInfo    pageapi.NotificationLevel = "info"
	NotifyWarning pageapi.NotificationLevel = "warning"
	NotifyError   pageapi.NotificationLevel = "error"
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
	MaxNotificationKey     = 200
	MaxNotificationTitle   = 120
	MaxNotificationBody    = 1000
	MaxNotificationActions = 3
	MaxActionLabel         = 32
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
	Label string     `json:"label"`
	Kind  ActionKind `json:"kind"`
	// ActionCommand: one of this plugin's manifest command names, and its args (names
	// the command declares).
	Command string            `json:"command,omitempty"`
	Args    map[string]string `json:"args,omitempty"`
	// Confirm says what happens to the command's own question: ConfirmAsk, the default, asks
	// the user, and ConfirmYes answers it, so the button runs the command at once.
	Confirm Confirm `json:"confirm,omitempty"`
	// ActionSend: the thread's id and the text.
	Thread string `json:"thread,omitempty"`
	Text   string `json:"text,omitempty"`
	// ActionStart: the first prompt, and the project's id (left out for a thread without
	// one).
	Prompt  string `json:"prompt,omitempty"`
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
	Key     string        `json:"key,omitempty"`
	Outcome NotifyOutcome `json:"outcome"`
	// Status is the notification as the bell has it after the post. Left out when routed.
	Status pageapi.NotificationStatus `json:"status,omitempty"`
}

// NotificationWithdraw is notification/withdraw's params.
type NotificationWithdraw struct {
	Key string `json:"key"`
}

// NotificationWithdrawResult is notification/withdraw's answer: whether an active
// notification went (false when the key has none, or the user already closed it).
type NotificationWithdrawResult struct {
	Withdrawn bool `json:"withdrawn"`
}

// Notify posts a notification to the bell and says what the
// host did with it (the key rules above). For an event a thread may be waiting on, use
// FireWakeNotify instead.
func (h *Host) Notify(ctx context.Context, n Notification) (NotifyResult, error) {
	var res NotifyResult
	err := h.conn.Call(ctx, MethodNotificationPost, n, &res)
	return res, err
}

// WithdrawNotification withdraws the plugin's notification with key (what it reported is
// over) and reports whether an active one went. A key with none is not an error.
func (h *Host) WithdrawNotification(ctx context.Context, key string) (bool, error) {
	var res NotificationWithdrawResult
	err := h.conn.Call(ctx, MethodNotificationWithdraw, NotificationWithdraw{Key: key}, &res)
	return res.Withdrawn, err
}

// FireWakeNotify fires a wake source as FireWake does, with a notification attached:
// the host delivers the wake, then raises the notification only when no subscribed thread got the wake, unless it is time-sensitive, which is
// raised either way. The result's Notification says which happened (NotifyRouted when a
// thread took it). Report an event this way, once: a separate Notify for an event that
// also wakes a thread puts it in front of the user twice.
func (h *Host) FireWakeNotify(ctx context.Context, source string, match map[string]string, title string, payload any, n Notification) (WakeFireResult, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return WakeFireResult{}, fmt.Errorf("pluginsdk: encode wake payload: %w", err)
	}
	if len(raw) > MaxWakePayload {
		return WakeFireResult{}, fmt.Errorf("pluginsdk: wake payload of %d bytes (at most %d)", len(raw), MaxWakePayload)
	}
	var res WakeFireResult
	err = h.conn.Call(ctx, MethodWakeFire, WakeFire{Source: source, Match: match, Title: title, Payload: raw, Notification: &n}, &res)
	return res, err
}

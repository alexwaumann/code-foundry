package pageapi

import "time"

// The bell.
var (
	// NotificationList is notification.list.
	NotificationList = watch[NotificationListArgs, Notifications]("notification.list", AnyPage, "The bell's notifications: those it shows, and those that are snoozed or wait for their time. With notification, that one alone, whatever its state: a closed one is kept for 30 days.")
)

// NotificationListArgs are notification.list's.
type NotificationListArgs struct {
	Notification string `json:"notification,omitempty" doc:"A notification's id: items has that one alone. One that does not exist is the error not-found."`
	Closed       int32  `json:"closed,omitempty" min:"0" doc:"How many of the closed ones to give as well, at most 500. None if left out."`
	After        string `json:"after,omitempty" doc:"next of the page of closed ones before, with closed. The first page if left out."`
}

// Notifications is notification.list's result.
type Notifications struct {
	Items         []Notification       `json:"items" doc:"Those shown first: the time-sensitive ones, then the newest. Then those that come later, the next one first."`
	Unseen        int32                `json:"unseen" doc:"How many are shown that the user has not seen."`
	TimeSensitive int32                `json:"timeSensitive" doc:"How many of those shown are time-sensitive."`
	Closed        *ClosedNotifications `json:"closed,omitempty" doc:"The dismissed, withdrawn and resolved ones that the app keeps, a page of them. Left out unless closed is given."`
}

// ClosedNotifications are a page of the closed notifications, the latest change first.
type ClosedNotifications struct {
	Items []Notification `json:"items"`
	More  bool           `json:"more" doc:"More come after these."`
	Total int32          `json:"total" doc:"How many closed ones the app keeps."`
	Next  string         `json:"next,omitempty" doc:"Give it as after for the page that follows. Left out on the last page."`
}

// NotificationLevel is how bad it is.
type NotificationLevel string

func (NotificationLevel) Values() []string {
	return []string{"info", "warning", "error"}
}

// NotificationState is where a notification is.
type NotificationState string

func (NotificationState) Values() []string {
	return []string{"shown", "snoozed", "scheduled", "dismissed", "withdrawn", "resolved"}
}

// Notification is one in the bell.
type Notification struct {
	ID            string               `json:"id"`
	Source        string               `json:"source" doc:"The plugin that posted it, or command."`
	Key           string               `json:"key" doc:"The source's own name for it. There is one notification for each."`
	Level         NotificationLevel    `json:"level"`
	TimeSensitive bool                 `json:"timeSensitive,omitempty"`
	Title         string               `json:"title"`
	Body          string               `json:"body,omitempty"`
	ThreadID      string               `json:"threadId,omitempty" doc:"The thread it is about."`
	Actions       []NotificationAction `json:"actions" doc:"Its buttons, the main one first."`
	State         NotificationState    `json:"state" doc:"Dismissed, withdrawn and resolved ones are closed."`
	Seen          bool                 `json:"seen,omitempty" doc:"The user saw it since it last arrived."`
	ShowAt        time.Time            `json:"showAt,omitzero" doc:"When its source wanted it shown, if not at once."`
	CreatedAt     time.Time            `json:"createdAt,omitzero"`
	UpdatedAt     time.Time            `json:"updatedAt,omitzero"`
	ArrivedAt     time.Time            `json:"arrivedAt,omitzero" doc:"When it was last shown anew. Left out before that."`
	SnoozedUntil  time.Time            `json:"snoozedUntil,omitzero"`
}

// NotificationActionKind is what a notification's button does.
type NotificationActionKind string

// The values of NotificationActionKind.
const (
	NotificationRunsCommand   NotificationActionKind = "command"
	NotificationSendsText     NotificationActionKind = "send"
	NotificationStartsThread  NotificationActionKind = "start"
	NotificationOpensALink    NotificationActionKind = "open"
	NotificationDoesSomething NotificationActionKind = "other"
)

func (NotificationActionKind) Values() []string {
	return []string{string(NotificationRunsCommand), string(NotificationSendsText), string(NotificationStartsThread), string(NotificationOpensALink), string(NotificationDoesSomething)}
}

// NotificationAction is a button of a notification.
type NotificationAction struct {
	Label     string                 `json:"label"`
	Resolves  bool                   `json:"resolves,omitempty" doc:"Pressing it closes the notification."`
	Kind      NotificationActionKind `json:"kind" doc:"command runs a command of the source plugin, send gives a thread a message, start begins a thread, open opens a link."`
	Command   string                 `json:"command,omitempty"`
	Args      []NameValue            `json:"args" doc:"The command's arguments, by name."`
	ThreadID  string                 `json:"threadId,omitempty" doc:"The thread that gets the text."`
	Text      string                 `json:"text,omitempty"`
	Prompt    string                 `json:"prompt,omitempty" doc:"What the new thread begins with."`
	ProjectID string                 `json:"projectId,omitempty" doc:"The new thread's project, if it has one."`
	URL       string                 `json:"url,omitempty"`
}

// NotificationPostOutcome is what a post did: posted, scheduled (it waits for its show-at), updated (its
// key was posted before) or unchanged.
type NotificationPostOutcome string

// Values are notification.Outcome's.
func (NotificationPostOutcome) Values() []string {
	return []string{"posted", "scheduled", "updated", "unchanged"}
}

// NotificationPosted is notification.post's result: the notification and what the post did.
type NotificationPosted struct {
	Outcome      NotificationPostOutcome `json:"outcome,omitempty" doc:"What the post did. Left out when nothing was posted."`
	Notification *Notification           `json:"notification,omitempty" doc:"Left out when nothing was posted."`
	Reason       string                  `json:"reason,omitempty" doc:"Why nothing was posted: on-screen, a post about a thread that is on screen where the user looks."`
	Windows      *int                    `json:"windows,omitempty" doc:"With toast: the app windows that showed it. 0: nobody saw it."`
	Action       *string                 `json:"action,omitempty" doc:"With action: pressed when the user pressed the toast's button, closed when it went without a press or nobody saw it."`
}

// NotificationsDismissed is notification.dismiss's result.
type NotificationsDismissed struct {
	Dismissed     int            `json:"dismissed" doc:"How many were shown before."`
	Notifications []Notification `json:"notifications" doc:"Those named, as they are now. Empty with all."`
}

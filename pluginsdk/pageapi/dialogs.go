package pageapi

// A question to the user, dialog.show: how it looks, the buttons it has, and how it ended. Like
// any result, the answer gives the caller no right to anything: what it does after a yes still
// asks what it asks.

var (
	// DialogShow is dialog.show. It is declared here, not from its command (Command.Page): its
	// notice is an object, which reaches the command as --notice-tone and --notice-text.
	DialogShow = action[DialogShowArgs, *QuestionResult]("dialog.show", AnyPage, changes(), "Asks the user a question in the app's own dialog: a title, a line under it, a text in Markdown, a notice above the buttons, Cancel and the buttons given. It is resolved with the button that the user pressed, or cancelled with how they closed the dialog, which is no error; no window, another question of the caller's open or a refusal is an error. It waits for the user as long as they take: with no window open, for a window, and behind another dialog until that one closes. A page's question while its own dialog is on top opens over that dialog at once. A plugin has one question open at a time, and so has a page; a call that ends takes its question back. Cancelled means no: a page asks again only after the user's next click in it, and a backend not within a minute unless the user runs one of its commands. For a plugin's backend and pages, and a page that the user trusts, from their click in it. A button grants nothing: an action run after it asks what it asks.", waitsForUser)
)

// DialogShowArgs are dialog.show's: the question, which the app draws in its own dialog. Each
// text is checked as the title is: what the user would not see is refused.
type DialogShowArgs struct {
	Title                 string         `json:"title" doc:"The question: one line of at most 80 characters."`
	Subtitle              string         `json:"subtitle,omitempty" doc:"A muted line under the title: one line of at most 120 characters."`
	Text                  string         `json:"text,omitempty" doc:"What it is about, in Markdown, at most 2000 characters: no images, and a link opens only on the user's click."`
	Notice                *DialogNotice  `json:"notice,omitempty" doc:"A line above the buttons, in the colour of its tone. An error is read out at once."`
	Buttons               []DialogButton `json:"buttons" doc:"1 to 3 buttons, left to right, the last the main one. Cancel, which closes the dialog, is the app's own."`
	CancelLabel           string         `json:"cancelLabel,omitempty" doc:"What Cancel says, when Cancel does not say what closing keeps: one line of at most 40 characters."`
	Position              DialogPosition `json:"position,omitempty" doc:"Where the dialog is: upper, near the top, if left out; center, in the middle, for a question about what lies under it."`
	DismissOnOutsideClick *bool          `json:"dismissOnOutsideClick,omitempty" doc:"A click outside closes it, unless false. Cancel always does."`
	DismissOnEscape       *bool          `json:"dismissOnEscape,omitempty" doc:"Escape closes it, unless false. Cancel always does."`
}

// DialogPosition is where a dialog is in the window.
type DialogPosition string

// Where a dialog is.
const (
	// DialogUpper: near the top, centred sideways, where the eye is. The usual.
	DialogUpper DialogPosition = "upper"
	// DialogCenter: in the middle both ways, for a question about what lies under it.
	DialogCenter DialogPosition = "center"
)

// Values are where a dialog can be.
func (DialogPosition) Values() []string { return []string{"upper", "center"} }

// DialogButton is one of a question's buttons, left to right as they are given: the last is the
// main one.
type DialogButton struct {
	ID          string `json:"id" doc:"What the answer says when the user presses it: 1 to 64 letters, digits, dots, dashes or underscores, each id once."`
	Label       string `json:"label" doc:"What the button says: one line of at most 40 characters."`
	Destructive bool   `json:"destructive,omitempty" doc:"The button does what cannot be undone, and is drawn in the error colour."`
}

// Tone is how a message reads: in the theme's text colour of its name, and, for a screen reader,
// an error at once and the others when it is free. A dialog's notice has one, and so has a
// notification.
type Tone string

// The tones of a message.
const (
	ToneInfo    Tone = "info"
	ToneSuccess Tone = "success"
	ToneWarning Tone = "warning"
	ToneError   Tone = "error"
)

// Values are the tones of a message.
func (Tone) Values() []string { return []string{"info", "success", "warning", "error"} }

// DialogNotice is a line above a dialog's buttons, in the colour of its tone: what the user should
// know before they answer. No icon, no box.
type DialogNotice struct {
	Tone Tone   `json:"tone" doc:"Its colour: info, success, warning or error."`
	Text string `json:"text" doc:"What it says: one line of at most 300 characters."`
}

// DialogStatus is how a dialog ended: with what the user chose, or without it.
type DialogStatus string

// How a dialog ended.
const (
	// DialogResolved: the user chose, and the result's data says what.
	DialogResolved DialogStatus = "resolved"
	// DialogCancelled: the user closed it without choosing, and the result's reason says how.
	DialogCancelled DialogStatus = "cancelled"
)

// Values are how a dialog can end.
func (DialogStatus) Values() []string { return []string{"resolved", "cancelled"} }

// DialogCancelReason is how a dialog was closed without an answer. What is not the user's (no
// window, another question open, a refusal) is never one: the call fails instead.
type DialogCancelReason string

// How a dialog was closed without an answer.
const (
	// CancelledByCancel: the user pressed Cancel.
	CancelledByCancel DialogCancelReason = "cancel"
	// CancelledByClose: the user pressed the dialog's ×, or another button that closes it.
	CancelledByClose DialogCancelReason = "close"
	// CancelledByEscape: the user pressed Escape.
	CancelledByEscape DialogCancelReason = "escape"
	// CancelledOutside: the user clicked outside the dialog.
	CancelledOutside DialogCancelReason = "outside"
	// CancelledOwnerGone: what opened it went, such as its page.
	CancelledOwnerGone DialogCancelReason = "owner-gone"
	// CancelledAborted: the caller took it back.
	CancelledAborted DialogCancelReason = "aborted"
)

// Values are how a dialog can be closed without an answer.
func (DialogCancelReason) Values() []string {
	return []string{"cancel", "close", "escape", "outside", "owner-gone", "aborted"}
}

// QuestionChoice is what the user chose in a question: the button they pressed.
type QuestionChoice struct {
	Button string `json:"button" doc:"The id of the button that the user pressed."`
}

// QuestionResult is dialog.show's result: resolved with the button that the user pressed, or
// cancelled with how they closed the question, which is no error.
type QuestionResult struct {
	Status DialogStatus       `json:"status" doc:"resolved: the user pressed a button, which data names; cancelled: they closed the question, as reason says."`
	Data   *QuestionChoice    `json:"data,omitempty" doc:"With resolved: the button that the user pressed."`
	Reason DialogCancelReason `json:"reason,omitempty" doc:"With cancelled: how the user closed it."`
}

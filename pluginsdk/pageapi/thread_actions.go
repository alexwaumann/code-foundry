package pageapi

// What the actions on threads give back.

// ThreadCreated is thread.new's result.
type ThreadCreated struct {
	Thread ThreadSummary `json:"thread"`
	Reused bool          `json:"reused" doc:"The thread was made earlier with the same key, and nothing new started."`
}

// WaitEnd is why a wait for a thread ended without an error.
type WaitEnd string

const (
	// WaitReached: what the wait was for came true.
	WaitReached WaitEnd = "reached"
	// WaitAsked: a thread that the caller created asked it something first.
	WaitAsked WaitEnd = "asked"
)

// Values are the ways a wait ends.
func (WaitEnd) Values() []string { return []string{string(WaitReached), string(WaitAsked)} }

// ThreadWaited is thread.wait's result.
type ThreadWaited struct {
	Thread      ThreadSummary    `json:"thread" doc:"The thread as it was when the wait ended."`
	Ended       WaitEnd          `json:"ended" doc:"Why the wait ended. When a worker asked, what it was for has not come true: answer, then wait again."`
	Asked       *AskedByWorker   `json:"asked,omitempty" doc:"The question that ended the wait."`
	Pending     []PendingRequest `json:"pending" doc:"What the thread waits for you to answer with thread.respond, as pending of thread.list gives it, the oldest first."`
	LastMessage string           `json:"lastMessage,omitempty" doc:"What the thread said last, when it is idle. It is cut at 16 Ki characters."`
}

// AskedByWorker is a thread.ask of a thread that the caller created.
type AskedByWorker struct {
	ThreadID   string `json:"threadId" doc:"The thread that asked. It goes on working."`
	ThreadName string `json:"threadName,omitempty"`
	Question   string `json:"question"`
	Assuming   string `json:"assuming" doc:"What it goes on assuming until it is told otherwise."`
}

// ThreadSent is thread.send's result: the message and, with wait, how the wait ended in the
// same fields as thread.wait's.
type ThreadSent struct {
	Item *TranscriptItem `json:"item,omitempty" doc:"The message, as thread.read gives it with item. Left out only when the daemon restarted during the wait."`
	*ThreadWaited
}

// ThreadResponded is thread.respond's result.
type ThreadResponded struct {
	Item    TranscriptItem   `json:"item" doc:"The request with its answer, as thread.read gives it with item."`
	Pending []PendingRequest `json:"pending" doc:"What the thread still waits for you to answer, as pending of thread.list gives it, the oldest first."`
}

// ThreadRestarted is thread.restart's result.
type ThreadRestarted struct {
	Thread    ThreadSummary `json:"thread"`
	Restarted bool          `json:"restarted" doc:"Claude was running and was restarted. false: it was not running, and nothing changed."`
	Setup     bool          `json:"setup" doc:"The thread's setup had failed or was canceled, and runs again in the background instead: from the step that failed, or from the start after a cancel."`
}

// PassedUp is thread.pass-up's result.
type PassedUp struct {
	Thread     ThreadSummary  `json:"thread" doc:"The worker whose request went up."`
	Question   string         `json:"question" doc:"Its first question's text."`
	Item       TranscriptItem `json:"item" doc:"The request on the lead that the user answers."`
	Permission bool           `json:"permission" doc:"It was the worker's permission prompt."`
	ThreadAsk  bool           `json:"threadAsk" doc:"It was the worker's thread ask, and the worker goes on working."`
}

// ThreadInterrupted is thread.interrupt's result.
type ThreadInterrupted struct {
	Stopped       string   `json:"stopped" doc:"turn: Claude's turn was interrupted. setup: the thread's setup was canceled, and what it made removed."`
	KeptWorktrees []string `json:"keptWorktrees" doc:"Worktrees the canceled setup made that stayed for the work in them."`
}

// SpaceMoveResult is thread.space.move's result: the threads moved and those that failed
// (ThreadBatch), and the layout's revision after the last move.
type SpaceMoveResult struct {
	ThreadBatch
	Revision int  `json:"revision" doc:"The layout's revision after the last move."`
	Changed  bool `json:"changed" doc:"A move changed the layout."`
}

// Subscribed is thread.subscribe's result.
type Subscribed struct {
	Subscription ThreadSubscription `json:"subscription" doc:"For a one-shot that fired at once, as it was when it fired: it is no longer listed."`
	Fired        bool               `json:"fired" doc:"The target already met the condition, and the wake went at once."`
	Existed      bool               `json:"existed" doc:"The same subscription was there: it is given, with repeat as asked, and nothing fired."`
	Warnings     []string           `json:"warnings" doc:"Why it may not fire, a line each."`
}

// UnsubscribeResult is thread.unsubscribe's result: the subscriptions removed and the ids
// whose removal failed, with why.
type UnsubscribeResult struct {
	Removed []ThreadSubscription  `json:"removed"`
	Failed  []SubscriptionFailure `json:"failed" doc:"Only when several ids were given: those that could not be removed."`
	// With all, the thread is in removed's subscriptions.
	StoppedShells []BackgroundShell `json:"stoppedShells" doc:"With shells: the background shells it is stopping."`
}

// SubscriptionFailure is one id thread.unsubscribe could not remove.
type SubscriptionFailure struct {
	ID    string `json:"id"`
	Error string `json:"error"`
}

// VisualResult is thread.visual.add's result.
type VisualResult struct {
	ThreadID string `json:"threadId"`
	ItemID   string `json:"itemId" doc:"The visual's item in the thread's conversation."`
}

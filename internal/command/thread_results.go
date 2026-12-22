package command

import (
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The --json of the thread commands that answer with more than the thread's record.

// ThreadCreated is thread.new's --json.
type ThreadCreated struct {
	Thread pageapi.ThreadSummary `json:"thread"`
	Reused bool                  `json:"reused" doc:"The thread was made earlier with the same key, and nothing new started."`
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

// ThreadWaited is thread.wait's --json.
type ThreadWaited struct {
	Thread      pageapi.ThreadSummary    `json:"thread" doc:"The thread as it was when the wait ended."`
	Ended       WaitEnd                  `json:"ended" doc:"Why the wait ended. When a worker asked, what it was for has not come true: answer, then wait again."`
	Asked       *AskedByWorker           `json:"asked,omitempty" doc:"The question that ended the wait."`
	Pending     []pageapi.PendingRequest `json:"pending" doc:"What the thread waits for you to answer with thread.respond, as thread.pending gives it, the oldest first."`
	LastMessage string                   `json:"lastMessage,omitempty" doc:"What the thread said last, when it is idle. It is cut at 16 Ki characters."`
}

// AskedByWorker is a thread.ask of a thread that the caller created.
type AskedByWorker struct {
	ThreadID   string `json:"threadId" doc:"The thread that asked. It goes on working."`
	ThreadName string `json:"threadName,omitempty"`
	Question   string `json:"question"`
	Assuming   string `json:"assuming" doc:"What it goes on assuming until it is told otherwise."`
}

// ThreadSent is thread.send's --json: the message and, with wait, how the wait ended in the
// same fields as thread.wait's.
type ThreadSent struct {
	Item *pageapi.TranscriptItem `json:"item,omitempty" doc:"The message, as thread.item gives it. Left out only when the daemon restarted during the wait."`
	*ThreadWaited
}

// ThreadResponded is thread.respond's --json.
type ThreadResponded struct {
	Item    pageapi.TranscriptItem   `json:"item" doc:"The request with its answer, as thread.item gives it."`
	Pending []pageapi.PendingRequest `json:"pending" doc:"What the thread still waits for you to answer, as thread.pending gives it, the oldest first."`
}

// ThreadItemList is thread.items' --json.
type ThreadItemList struct {
	Items []pageapi.TranscriptItem `json:"items" doc:"The whole conversation, oldest first."`
}

// ThreadRestarted is thread.restart's --json.
type ThreadRestarted struct {
	Thread    pageapi.ThreadSummary `json:"thread"`
	Restarted bool                  `json:"restarted" doc:"Claude was running and was restarted. false: it was not running, and nothing changed."`
}

// ThreadReseeded is thread.reseed's --json.
type ThreadReseeded struct {
	Thread  pageapi.ThreadSummary `json:"thread"`
	Stopped bool                  `json:"stopped" doc:"Claude was running and stopped at once for the reseed."`
}

// PullRequestLinked is thread.pr.link's --json.
type PullRequestLinked struct {
	Thread      pageapi.ThreadSummary     `json:"thread"`
	Linked      bool                      `json:"linked" doc:"The link is new. false: the thread had it already."`
	PullRequest pageapi.LinkedPullRequest `json:"pullRequest" doc:"The link as the thread has it."`
}

// PassedUp is thread.pass-up's --json.
type PassedUp struct {
	Thread     pageapi.ThreadSummary  `json:"thread" doc:"The worker whose request went up."`
	Question   string                 `json:"question" doc:"Its first question's text."`
	Item       pageapi.TranscriptItem `json:"item" doc:"The request on the lead that the user answers."`
	Permission bool                   `json:"permission" doc:"It was the worker's permission prompt."`
	ThreadAsk  bool                   `json:"threadAsk" doc:"It was the worker's thread ask, and the worker goes on working."`
}

// SetupCanceled is thread.setup.cancel's --json.
type SetupCanceled struct {
	Thread        pageapi.ThreadSummary `json:"thread"`
	KeptWorktrees []string              `json:"keptWorktrees" doc:"Worktrees the setup made that stayed for the work in them."`
}

// SetupDiscarded is thread.setup.discard's --json: what the thread was sent, to send again.
type SetupDiscarded struct {
	DraftJSON     string         `json:"draftJson,omitempty" doc:"The composer's draft the thread was created from, as it came."`
	Error         string         `json:"error,omitempty" doc:"Why the setup failed. Left out after a cancel."`
	First         *SetupMessage  `json:"first,omitempty" doc:"The first message. Left out for a thread created without one."`
	Queued        []SetupMessage `json:"queued" doc:"The messages sent behind it, in order."`
	KeptWorktrees []string       `json:"keptWorktrees" doc:"Worktrees the setup made that stayed for the work in them."`
}

// SetupMessage is a message sent to a thread before its setup ended.
type SetupMessage struct {
	Text         string   `json:"text"`
	ComposerText string   `json:"composerText,omitempty" doc:"The text as the composer had it, with its tags. Left out when it is text."`
	Attachments  []string `json:"attachments" doc:"The paths of its attachments."`
}

// SnoozeCleared is thread.snooze.clear's --json.
type SnoozeCleared struct {
	Thread  pageapi.ThreadSummary `json:"thread"`
	Cleared bool                  `json:"cleared" doc:"The thread was woken from a snooze, and is idle now. false: there was nothing to clear."`
}

// StoppedWaiting is thread.stop-waiting's --json.
type StoppedWaiting struct {
	Thread        pageapi.ThreadSummary        `json:"thread"`
	Removed       []pageapi.ThreadSubscription `json:"removed" doc:"The subscriptions it removed, and any wake held for the thread."`
	StoppedShells []pageapi.BackgroundShell    `json:"stoppedShells" doc:"The shells it is stopping."`
}

// McpReconnected is thread.mcp-reconnect's --json.
type McpReconnected struct {
	Status pageapi.ThreadMCPStatus `json:"status" doc:"The servers as checked after the attempt."`
	Error  string                  `json:"error,omitempty" doc:"Claude's answer when the attempt failed, and the server still fails."`
}

package command

import (
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The --json of the thread commands that answer with more than the thread's record.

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

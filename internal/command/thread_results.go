package command

import (
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The --json of the thread commands that answer with more than the thread's record.

// PullRequestLinked is thread.pr.link's --json.
type PullRequestLinked struct {
	Thread      pageapi.ThreadSummary     `json:"thread"`
	Linked      bool                      `json:"linked" doc:"The link is new. false: the thread had it already, or it was taken off."`
	Removed     bool                      `json:"removed,omitempty" doc:"With linked=false: the thread had the link, and no longer has it. It stays off either way."`
	PullRequest pageapi.LinkedPullRequest `json:"pullRequest" doc:"The link as the thread has it; taken off, the pull request."`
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

// McpReconnected is mcp.reconnect's --json.
type McpReconnected struct {
	Status pageapi.ThreadMCPStatus `json:"status" doc:"The servers as checked after the attempt."`
	Error  string                  `json:"error,omitempty" doc:"Claude's answer when the attempt failed, and the server still fails."`
}

package pageapi

import "time"

// The user's searches of their threads: those that an agent makes for a question, and the plain
// ones whose result they opened.
var (
	// SearchGet is search.get.
	SearchGet = watch[SearchArgs, SearchEntry]("search.get", AnyPage, "One search: what the agent does, what it has found and its answer. A watch of one that runs follows it step by step, at most ten times a second. It is not-found once the user removes it.")
	// SearchRecent is search.recent.
	SearchRecent = watch[None, SearchHistory]("search.recent", AnyPage, "The user's last 50 searches, newest first, each as search.get has it. One that runs moves with each of its steps: select what you show.")
	// SearchActivity is search.activity.
	SearchActivity = watch[None, SearchActivityState]("search.activity", AnyPage, "Whether the agent searches now, and whether a result waits that the user has not seen. A step or a hit of a search does not move it.")
)

// SearchArgs name one search.
type SearchArgs struct {
	ID string `json:"id" doc:"As search.recent gives it."`
}

// SearchHistory is search.recent's result.
type SearchHistory struct {
	Entries []SearchEntry `json:"entries"`
}

// SearchMode is what sort of search it is.
type SearchMode string

func (SearchMode) Values() []string { return prefixed("SEARCH_MODE_", "AGENT", "FIND") }

// SearchStatus is how an agent's search is.
type SearchStatus string

func (SearchStatus) Values() []string {
	return prefixed("SEARCH_STATUS_", "RUNNING", "DONE", "FAILED", "STOPPED")
}

// SearchEntry is one search. One with the mode SEARCH_MODE_FIND has its id, query, createdAt and
// findHits, and nothing of the rest.
type SearchEntry struct {
	ID               string       `json:"id"`
	Mode             SearchMode   `json:"mode"`
	Query            string       `json:"query" doc:"The question, or the text that was looked for."`
	CreatedAt        time.Time    `json:"createdAt,omitzero"`
	FinishedAt       time.Time    `json:"finishedAt,omitzero"`
	Status           SearchStatus `json:"status,omitempty"`
	Error            string       `json:"error,omitempty" doc:"Why it failed, or how it was cut short."`
	Answer           string       `json:"answer,omitempty" doc:"Markdown, in which [2] stands for the hit with n 2."`
	Hits             []SearchHit  `json:"hits" doc:"The messages that answer the question. One whose thread is gone is left out."`
	Steps            []SearchStep `json:"steps" doc:"What the agent did, in order."`
	Searches         int          `json:"searches" doc:"How many searches are among the steps."`
	ThreadsRead      int          `json:"threadsRead"`
	ClaudeSessionID  string       `json:"claudeSessionId,omitempty"`
	Model            string       `json:"model,omitempty"`
	CostUSD          float64      `json:"costUsd,omitempty"`
	DurationMs       int          `json:"durationMs,omitempty"`
	Unseen           bool         `json:"unseen" doc:"It has ended and the user has not looked at it."`
	PromotedThreadID string       `json:"promotedThreadId,omitempty" doc:"The thread that the user went on in."`
	FindHits         int          `json:"findHits,omitempty" doc:"How much a plain search found."`
}

// SearchSpeaker is whose words a hit is.
type SearchSpeaker string

func (SearchSpeaker) Values() []string {
	return prefixed("SEARCH_SPEAKER_", "USER", "ASSISTANT", "QUESTION")
}

// SearchHit is a message that the agent found.
type SearchHit struct {
	N             int           `json:"n"`
	ThreadID      string        `json:"threadId"`
	ThreadName    string        `json:"threadName,omitempty" doc:"As it was when the search was read. A new name alone does not move a watch."`
	Archived      bool          `json:"archived" doc:"The thread's, in the same way."`
	ItemID        string        `json:"itemId"`
	Ordinal       int           `json:"ordinal" doc:"The message's number in its thread."`
	Speaker       SearchSpeaker `json:"speaker,omitempty"`
	ItemCreatedAt time.Time     `json:"itemCreatedAt,omitzero"`
	Quote         string        `json:"quote"`
	Why           string        `json:"why"`
	Opened        bool          `json:"opened"`
	ReportedAt    time.Time     `json:"reportedAt,omitzero"`
}

// SearchStepKind is what a step does.
type SearchStepKind string

func (SearchStepKind) Values() []string {
	return prefixed("AGENT_SEARCH_STEP_KIND_", "SEARCH", "READ", "OTHER")
}

// SearchStep is one thing the agent did.
type SearchStep struct {
	Index       int            `json:"index"`
	Kind        SearchStepKind `json:"kind"`
	Done        bool           `json:"done"`
	Failed      bool           `json:"failed"`
	Text        string         `json:"text" doc:"The step in words, for the user."`
	Query       string         `json:"query,omitempty"`
	Hits        int            `json:"hits,omitempty"`
	ThreadID    string         `json:"threadId,omitempty"`
	ThreadName  string         `json:"threadName,omitempty"`
	FromOrdinal int            `json:"fromOrdinal,omitempty" doc:"The first message that it read."`
	ToOrdinal   int            `json:"toOrdinal,omitempty"`
}

// SearchActivityState is search.activity's result.
type SearchActivityState struct {
	Running      int          `json:"running" doc:"How many searches run."`
	RunningID    string       `json:"runningId,omitempty" doc:"The newest of them."`
	UnseenID     string       `json:"unseenId,omitempty" doc:"The one that ended last and that the user has not looked at."`
	UnseenStatus SearchStatus `json:"unseenStatus,omitempty"`
	UnseenHits   int          `json:"unseenHits"`
}

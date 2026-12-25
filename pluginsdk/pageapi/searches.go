package pageapi

import "time"

// The user's searches of their threads: those that an agent makes for a question, and the plain
// ones whose result they opened.
var (
	// SearchList is search.list.
	SearchList = watch[SearchListArgs, SearchHistory]("search.list", AnyPage, "The user's last 50 searches, newest first, or one: what the agent does, what it has found and its answer. One that runs moves with each of its steps, at most ten times a second: select what you show. One that the user removes is not-found.")
)

// SearchListArgs are search.list's.
type SearchListArgs struct {
	Search string `json:"search,omitempty" doc:"That search alone, by its id."`
	After  string `json:"after,omitempty" doc:"Go on after a page: its next."`
	Limit  int    `json:"limit,omitempty" min:"1" doc:"At most this many, up to 50. 50 if left out."`
}

// SearchHistory is search.list's result.
type SearchHistory struct {
	Items []SearchEntry `json:"items"`
	More  bool          `json:"more" doc:"Older ones are left out: next goes on with them."`
	Next  string        `json:"next,omitempty" doc:"What after takes for the next page. Left out without more."`
}

// SearchMode is what sort of search it is.
type SearchMode string

func (SearchMode) Values() []string { return []string{"agent", "find"} }

// SearchState is how an agent's search is.
type SearchState string

func (SearchState) Values() []string {
	return []string{"running", "done", "failed", "cancelled"}
}

// SearchEntry is one search. One with the mode find has its id, query, createdAt and
// findHits, and nothing of the rest.
type SearchEntry struct {
	ID               string       `json:"id"`
	Mode             SearchMode   `json:"mode"`
	Query            string       `json:"query" doc:"The question, or the text that was looked for."`
	CreatedAt        time.Time    `json:"createdAt,omitzero"`
	EndedAt          time.Time    `json:"endedAt,omitzero"`
	State            SearchState  `json:"state,omitempty"`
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
	return []string{"user", "assistant", "question"}
}

// SearchHit is a message that the agent found.
type SearchHit struct {
	N          int           `json:"n"`
	ThreadID   string        `json:"threadId"`
	ThreadName string        `json:"threadName,omitempty" doc:"The thread's name now."`
	Archived   bool          `json:"archived" doc:"The thread is archived now."`
	ItemID     string        `json:"itemId"`
	Ordinal    int           `json:"ordinal" doc:"The message's number in its thread."`
	Speaker    SearchSpeaker `json:"speaker,omitempty"`
	CreatedAt  time.Time     `json:"createdAt,omitzero"`
	Quote      string        `json:"quote"`
	Why        string        `json:"why"`
	Opened     bool          `json:"opened"`
	ReportedAt time.Time     `json:"reportedAt,omitzero"`
}

// SearchStepKind is what a step does.
type SearchStepKind string

func (SearchStepKind) Values() []string {
	return []string{"search", "read", "other"}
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

// SearchPromoted is search.promote's result.
type SearchPromoted struct {
	ThreadID string `json:"threadId" doc:"The thread that continues the search."`
}

// SearchesRemoved is search.remove's result.
type SearchesRemoved struct {
	Removed int `json:"removed" doc:"How many searches were forgotten."`
}

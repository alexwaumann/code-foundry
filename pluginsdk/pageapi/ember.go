package pageapi

import "time"

// Ember, the user's resident agent: the board it works from, the requests and the follow-ups
// behind it, and what it remembers. The daemon keeps the board up to date whether or not the app
// shows it, so a watch is right with no window open too. A read turns nothing on: with Ember off
// the board is what it was.
//
// Who may call a resource may read all of them, with one exception: the agent of a thread at the
// command line gets the status and the tasks alone, unless the thread is Ember's own. What the
// user says to Ember is not for the user's other agents.
var (
	// EmberStatus is ember.status.
	EmberStatus = watch[None, EmberState]("ember.status", AnyPage, "Whether Ember is on, how full its chat is, how many tasks it has in each state and what keeping its memory has cost. contextTokens moves at the end of every turn.")
	// EmberBoard is ember.board.
	EmberBoard = watch[EmberBoardArgs, EmberBoardResult]("ember.board", AnyPage, "Ember's open tasks and those closed today, or on the days asked for, each with the thread that works on it, and Ember's timers. While a task's thread works its lastActivityAt moves often: select what you show.")
	// EmberTask is ember.task.
	EmberTask = watch[EmberTaskArgs, EmberTaskSummary]("ember.task", AnyPage, "One of Ember's tasks, as ember.board has it.")
	// EmberRequestList is ember.request.list.
	EmberRequestList = watch[EmberRequestListArgs, EmberRequestListResult]("ember.request.list", AnyPage, "What the user asked Ember for, with the tasks and the messages that belong to each request, the most recently touched first.")
	// EmberRequestMessages is ember.request.messages.
	EmberRequestMessages = watch[EmberSearchArgs, EmberMessagePage]("ember.request.messages", AnyPage, "The messages that the user sent to Ember, newest first, each with the request it belongs to.")
	// EmberFollowUpList is ember.followup.list.
	EmberFollowUpList = watch[EmberFollowUpListArgs, EmberFollowUpListResult]("ember.followup.list", AnyPage, "What Ember is to come back to at a certain time, the soonest first, and the changes to that which wait for the user's yes. Its times are in zone.")
	// EmberRecall is ember.recall.
	EmberRecall = read[EmberRecallArgs, EmberRecallResult]("ember.recall", AnyPage, "A search of everything on record with Ember, newest first: what the user said, what Ember replied, tasks, reports and saved results, also from before its session was renewed.")
	// EmberMemoryList is ember.memory.list.
	EmberMemoryList = watch[None, EmberMemoryListResult]("ember.memory.list", AnyPage, "What Ember remembers about the user and their work.")
	// EmberTaskVersions is ember.task.versions.
	EmberTaskVersions = watch[EmberTaskArgs, EmberVersionListResult]("ember.task.versions", AnyPage, "The results that were saved when a task was completed, newest first. Ember keeps the last 20 of a task.")
	// EmberTaskVersion is ember.task.version.
	EmberTaskVersion = read[EmberVersionArgs, EmberVersionFiles]("ember.task.version", AnyPage, "The files that differ in a saved result, as they were then, also when the checkout is gone.")
	// EmberTaskVersionFile is ember.task.version.file.
	EmberTaskVersionFile = read[EmberVersionFileArgs, EmberVersionFile]("ember.task.version.file", AnyPage, "Both sides of one file of a saved result. A file of the list whose contents were not saved is not-found.")
	// EmberArchiveList is ember.archive.list.
	EmberArchiveList = watch[None, EmberArchiveListResult]("ember.archive.list", AnyPage, "Ember's chats from before it was reset, newest first.")
	// EmberArchiveRead is ember.archive.read.
	EmberArchiveRead = read[EmberArchiveArgs, EmberArchivePage]("ember.archive.read", AnyPage, "One of those chats, 50 messages at a time, the oldest first.")
	// EmberResetReview is ember.reset.review.
	EmberResetReview = read[None, EmberResetSummary]("ember.reset.review", AnyPage, "What resetting Ember would clear, and what has to end before it can. Only the user resets it, in Settings.")
)

// EmberState is ember.status's result.
type EmberState struct {
	Enabled                bool                   `json:"enabled" doc:"The setting ember.enabled."`
	ThreadID               string                 `json:"threadId,omitempty" doc:"The thread that is Ember's chat. Left out until Ember was first on."`
	Dir                    string                 `json:"dir" doc:"Ember's own folder, with its memory. No page reads its files: ember.memory.list has what is in them."`
	ResetID                string                 `json:"resetId,omitempty" doc:"Another one after every reset of Ember, so that what you kept from before can be dropped. Left out if there was none."`
	Epoch                  int                    `json:"epoch" doc:"How many sessions the chat has had. Ember starts a new one when its context is full, and the chat goes on."`
	EpochStartedAt         time.Time              `json:"epochStartedAt,omitzero"`
	ContextTokens          int                    `json:"contextTokens" doc:"How many tokens the session has. 0 until its first turn has ended."`
	EpochContextTokens     int                    `json:"epochContextTokens" doc:"At how many a new session starts, the setting ember.epoch_context_tokens."`
	Consolidating          bool                   `json:"consolidating" doc:"Ember's memory is being rewritten. A new session follows."`
	LastConsolidatedAt     time.Time              `json:"lastConsolidatedAt,omitzero"`
	LastConsolidationError string                 `json:"lastConsolidationError,omitempty" doc:"Why the last one failed. The memory is then as it was."`
	Consolidation          *EmberConsolidationUse `json:"consolidation,omitempty" doc:"What rewriting the memory has used. Left out before the first time."`
	Counts                 EmberTaskCounts        `json:"counts"`
}

// EmberConsolidationUse is what Ember's consolidations used.
type EmberConsolidationUse struct {
	Last  EmberUse `json:"last"`
	Total EmberUse `json:"total"`
}

// EmberUse is the tokens and the cost of one or more calls.
type EmberUse struct {
	At           time.Time `json:"at,omitzero" doc:"When the last of them was."`
	Calls        int       `json:"calls"`
	InputTokens  int       `json:"inputTokens" doc:"With those that were cached."`
	OutputTokens int       `json:"outputTokens"`
	CostUSD      float64   `json:"costUsd"`
}

// EmberTaskCounts counts the tasks in each state.
type EmberTaskCounts struct {
	Todo      int `json:"todo"`
	Doing     int `json:"doing"`
	Blocked   int `json:"blocked"`
	Done      int `json:"done"`
	Cancelled int `json:"cancelled"`
}

// EmberBoardArgs are ember.board's. They choose among the closed tasks: the open ones are always there.
type EmberBoardArgs struct {
	From  string `json:"from,omitempty" doc:"The first day of those closed, as YYYY-MM-DD in the user's time zone. Today if to is left out too."`
	To    string `json:"to,omitempty" doc:"The last day, in the same way."`
	Limit int    `json:"limit,omitempty" min:"1" doc:"At most this many closed tasks, those closed last, up to 200. The pieces of a task do not count. 50 if left out."`
}

// EmberBoardResult is ember.board's result.
type EmberBoardResult struct {
	Items  []EmberTaskSummary `json:"items" doc:"The tasks in the board's order. A task and its pieces are always there together."`
	More   bool               `json:"more" doc:"Closed tasks are left out: ask for them with from, to and limit."`
	Total  int                `json:"total" doc:"All of Ember's tasks."`
	Timers []EmberTimer       `json:"timers" doc:"What wakes Ember at a certain time, the next one first."`
}

// EmberTaskArgs name one task.
type EmberTaskArgs struct {
	ID string `json:"id" doc:"The task's id, as ember.board gives it: t- and 8 hex digits."`
}

// EmberTaskState is how a task stands.
type EmberTaskState string

func (EmberTaskState) Values() []string {
	return []string{"todo", "doing", "blocked", "done", "cancelled"}
}

// EmberUnclosed is why an open task waits for Ember alone.
type EmberUnclosed string

// The values of EmberUnclosed.
const (
	EmberUnclosedReport EmberUnclosed = "report"
	EmberUnclosedPieces EmberUnclosed = "pieces"
)

func (EmberUnclosed) Values() []string {
	return []string{string(EmberUnclosedReport), string(EmberUnclosedPieces)}
}

// EmberTaskSummary is a task of ember.board, and ember.task's result.
type EmberTaskSummary struct {
	ID        string         `json:"id"`
	Title     string         `json:"title"`
	Detail    string         `json:"detail,omitempty"`
	State     EmberTaskState `json:"state"`
	ParentID  string         `json:"parentId,omitempty" doc:"The task that it is a piece of. Such a one has no parent itself."`
	ThreadID  string         `json:"threadId,omitempty" doc:"The thread that works on it."`
	Outcome   string         `json:"outcome,omitempty" doc:"What came of it, or why it stopped."`
	Branch    string         `json:"branch,omitempty" doc:"The branch that was pushed for it."`
	Position  int            `json:"position"`
	CreatedAt time.Time      `json:"createdAt,omitzero"`
	UpdatedAt time.Time      `json:"updatedAt,omitzero"`
	EndedAt   time.Time      `json:"endedAt,omitzero" doc:"When it was done. Left out while it is not."`
	Unclosed  EmberUnclosed  `json:"unclosed,omitempty" doc:"The task is open and waits for nothing but Ember to check and close it. report: its thread has reported and is idle. pieces: all its pieces are closed."`
	Thread    *EmberWorker   `json:"thread,omitempty" doc:"That thread as it is now. Left out without a threadId."`
}

// EmberWorker is the thread that works on a task.
type EmberWorker struct {
	ID                 string             `json:"id"`
	Name               string             `json:"name,omitempty"`
	State              ThreadState        `json:"state,omitempty"`
	Status             ThreadStatus       `json:"status,omitempty"`
	StatusReason       string             `json:"statusReason,omitempty"`
	ReportStatus       ThreadReportStatus `json:"reportStatus,omitempty" doc:"Of its last report. finished: its turn ended without one, and reportSummary is how its last message begins. Left out if there is none since the task was last changed."`
	ReportSummary      string             `json:"reportSummary,omitempty"`
	ReportAt           time.Time          `json:"reportAt,omitzero"`
	CreatedAt          time.Time          `json:"createdAt,omitzero"`
	LastActivityAt     time.Time          `json:"lastActivityAt,omitzero"`
	Archived           bool               `json:"archived"`
	Saved              bool               `json:"saved" doc:"Saved for later."`
	Removed            bool               `json:"removed" doc:"The thread is gone. The task still has its id."`
	Setup              *EmberWorkerSetup  `json:"setup,omitempty" doc:"How making its worktree and starting it went."`
	DescendantsWorking int                `json:"descendantsWorking" doc:"How many of the threads below it work: those it made, those they made, and so on. 0 for a task that is closed, as the other two."`
	DescendantsWaiting int                `json:"descendantsWaiting" doc:"How many of them wait for the user."`
	Descendants        EmberTeam          `json:"descendants" doc:"The threads below it."`
}

// EmberTeam is the threads below the one that works on a task: the first 10 of them, each
// before those it made.
type EmberTeam struct {
	Items []EmberTeamMember `json:"items"`
	More  bool              `json:"more"`
	Total int               `json:"total"`
}

// EmberWorkerSetup is a thread's setup in short.
type EmberWorkerSetup struct {
	Phase ThreadSetupPhase `json:"phase"`
	Error string           `json:"error,omitempty"`
}

// EmberTeamMember is a thread below one that works on a task.
type EmberTeamMember struct {
	ID             string             `json:"id"`
	Name           string             `json:"name,omitempty"`
	State          ThreadState        `json:"state,omitempty"`
	Status         ThreadStatus       `json:"status,omitempty"`
	StatusReason   string             `json:"statusReason,omitempty"`
	ReportStatus   ThreadReportStatus `json:"reportStatus,omitempty"`
	ReportSummary  string             `json:"reportSummary,omitempty"`
	LastActivityAt time.Time          `json:"lastActivityAt,omitzero"`
	Depth          int                `json:"depth" doc:"1 for a thread that the task's own thread made."`
}

// EmberTimer is one of Ember's timers.
type EmberTimer struct {
	ID        string    `json:"id"`
	NextAt    time.Time `json:"nextAt,omitzero"`
	Every     string    `json:"every,omitempty" doc:"How often it repeats, such as 1h30m. Left out for one that fires once."`
	Note      string    `json:"note,omitempty" doc:"Why Ember set it."`
	CreatedAt time.Time `json:"createdAt,omitzero"`
}

// EmberRequestListArgs are ember.request.list's.
type EmberRequestListArgs struct {
	Query string `json:"query,omitempty" doc:"Only those with this text, in any case: in the title or the id, in a message of it, or in a task of it (its id, title, detail, branch or outcome, or its thread's id, name or report)."`
	From  string `json:"from,omitempty" doc:"Only those asked for on this day or later, as YYYY-MM-DD in the user's time zone."`
	To    string `json:"to,omitempty" doc:"Only those asked for on this day or earlier, in the same way."`
	Limit int    `json:"limit,omitempty" min:"1" doc:"At most this many, up to 200. 20 if left out."`
}

// EmberRequestListResult is ember.request.list's result.
type EmberRequestListResult struct {
	Items []EmberRequest `json:"items"`
	More  bool           `json:"more" doc:"More match than limit let in: narrow the search."`
}

// EmberRequest is one thing the user asked for.
type EmberRequest struct {
	ID          string    `json:"id"`
	Title       string    `json:"title"`
	ItemID      string    `json:"itemId" doc:"The message in Ember's chat that it began with."`
	TaskIDs     []string  `json:"taskIds" doc:"Without their pieces, which belong to it too."`
	FollowupIDs []string  `json:"followupIds" doc:"The later messages about it."`
	DecisionIDs []string  `json:"decisionIds" doc:"Those that decided something."`
	CreatedAt   time.Time `json:"createdAt,omitzero"`
	UpdatedAt   time.Time `json:"updatedAt,omitzero" doc:"When something last happened in it, also in a thread that works for it."`
}

// EmberSearchArgs are ember.request.messages's.
type EmberSearchArgs struct {
	Query string `json:"query,omitempty" doc:"Only those with this text, in any case: in what was said, or as an id of a request, a task or a message."`
	From  string `json:"from,omitempty" doc:"The first day, as YYYY-MM-DD in the user's time zone."`
	To    string `json:"to,omitempty" doc:"The last day, in the same way."`
	Limit int    `json:"limit,omitempty" min:"1" doc:"At most this many, up to 200. 20 if left out."`
	After string `json:"after,omitempty" doc:"next of the page before, with the same other arguments: the older ones that match."`
}

// EmberMessagePage is ember.request.messages's result.
type EmberMessagePage struct {
	Items []EmberMessage `json:"items"`
	More  bool           `json:"more" doc:"There are older ones that match."`
	Next  string         `json:"next,omitempty" doc:"Give it as after for them. Left out on the last page."`
}

// EmberMessageKind is what a message is to its request.
type EmberMessageKind string

func (EmberMessageKind) Values() []string { return []string{"origin", "follow-up", "decision"} }

// EmberMessage is a message of the user's to Ember.
type EmberMessage struct {
	ItemID      string           `json:"itemId"`
	At          time.Time        `json:"at,omitzero"`
	Text        string           `json:"text"`
	Attachments []string         `json:"attachments" doc:"The paths of the files that came with it."`
	RequestID   string           `json:"requestId,omitempty"`
	TaskID      string           `json:"taskId,omitempty" doc:"The task that the message is a review of."`
	Kind        EmberMessageKind `json:"kind,omitempty" doc:"origin: the request began with it. Left out for a message of no request."`
}

// EmberFollowUpListArgs are ember.followup.list's. Each one leaves follow-ups out; the proposals
// are always there whole.
type EmberFollowUpListArgs struct {
	ID      string             `json:"id,omitempty" doc:"Only the follow-up with this id."`
	Request string             `json:"request,omitempty" doc:"Only those of the request with this id."`
	State   EmberFollowUpState `json:"state,omitempty" doc:"Only those in this state."`
	Project string             `json:"project,omitempty" doc:"Only those of the project with this display name, in any case."`
	Title   string             `json:"title,omitempty" doc:"Only those whose title has this text, in any case."`
	Exclude []string           `json:"exclude,omitempty" doc:"Not those whose title has one of these texts, in any case."`
	Zone    string             `json:"zone,omitempty" doc:"An IANA time zone, such as America/Chicago: the one that day, from and to are in, and that the times are written in. The user's if left out."`
	Day     string             `json:"day,omitempty" doc:"Only those due on this day: YYYY-MM-DD, today or tomorrow."`
	From    string             `json:"from,omitempty" doc:"Only those due at this time of day or later, as HH:MM."`
	To      string             `json:"to,omitempty" doc:"Only those due before this time of day, as HH:MM."`
	MoveTo  string             `json:"moveTo,omitempty" doc:"A day, as YYYY-MM-DD: changes then moves each follow-up that matches to that day, at the time of day it has. Only scheduled ones match. Give the changes to ember.followup.propose."`
}

// EmberFollowUpListResult is ember.followup.list's result.
type EmberFollowUpListResult struct {
	Zone      string                  `json:"zone" doc:"The time zone that the times are in, and that today and tomorrow are counted in."`
	FollowUps []EmberFollowUp         `json:"followUps"`
	Proposals []EmberFollowUpProposal `json:"proposals" doc:"Changes that Ember has put to the user. They take effect when the user agrees."`
	Changes   []EmberFollowUpChange   `json:"changes" doc:"With moveTo: a move of each of followUps. Empty without it."`
	Error     string                  `json:"error,omitempty" doc:"Why the follow-ups cannot be read or written now."`
}

// EmberFollowUpState is how a follow-up stands.
type EmberFollowUpState string

func (EmberFollowUpState) Values() []string {
	return []string{"scheduled", "running", "attention", "missed", "delivered", "cancelled"}
}

// EmberFollowUp is something Ember does once, at a certain time.
type EmberFollowUp struct {
	ID          string               `json:"id"`
	RequestID   string               `json:"requestId"`
	Title       string               `json:"title"`
	Project     string               `json:"project,omitempty" doc:"The name of the project that it is about."`
	Instruction string               `json:"instruction,omitempty"`
	At          time.Time            `json:"at,omitzero"`
	State       EmberFollowUpState   `json:"state" doc:"attention: it waits for the user to answer question."`
	Revision    int                  `json:"revision" doc:"Goes up with every change of state."`
	Outcome     string               `json:"outcome,omitempty"`
	Question    string               `json:"question,omitempty"`
	Choices     []string             `json:"choices" doc:"The answers that question offers. The user may also write one."`
	CreatedAt   time.Time            `json:"createdAt,omitzero"`
	UpdatedAt   time.Time            `json:"updatedAt,omitzero"`
	Events      []EmberFollowUpEvent `json:"events" doc:"What happened to it, the oldest first."`
}

// EmberFollowUpEventKind is what happened to a follow-up.
type EmberFollowUpEventKind string

func (EmberFollowUpEventKind) Values() []string {
	return append(EmberFollowUpState("").Values(), "moved", "run", "asked", "answered")
}

// EmberFollowUpEvent is something that happened to a follow-up.
type EmberFollowUpEvent struct {
	At     time.Time              `json:"at,omitzero"`
	Kind   EmberFollowUpEventKind `json:"kind" doc:"A state that it came to, or else what was done with it."`
	Text   string                 `json:"text,omitempty"`
	ItemID string                 `json:"itemId,omitempty" doc:"The message in Ember's chat that it came from."`
}

// EmberFollowUpProposal is changes that the user decides on together.
type EmberFollowUpProposal struct {
	ID        string                `json:"id"`
	ItemID    string                `json:"itemId" doc:"The message of the user's that it answers."`
	CreatedAt time.Time             `json:"createdAt,omitzero"`
	Changes   []EmberFollowUpChange `json:"changes"`
}

// EmberFollowUpAction is what a change does.
type EmberFollowUpAction string

func (EmberFollowUpAction) Values() []string { return []string{"create", "move", "cancel"} }

// EmberFollowUpChange is a follow-up to be made, moved or cancelled.
type EmberFollowUpChange struct {
	Action      EmberFollowUpAction `json:"action"`
	ID          string              `json:"id,omitempty" doc:"The follow-up's, if there is one yet."`
	Revision    int                 `json:"revision,omitempty"`
	RequestID   string              `json:"requestId,omitempty"`
	Title       string              `json:"title,omitempty"`
	Project     string              `json:"project,omitempty"`
	Instruction string              `json:"instruction,omitempty"`
	At          time.Time           `json:"at,omitzero"`
	PreviousAt  time.Time           `json:"previousAt,omitzero"`
}

// EmberRecallArgs are ember.recall's.
type EmberRecallArgs struct {
	Query  string `json:"query,omitempty" doc:"Words, in any case. A record matches if it has all of them, in its text or in the titles of its request and task."`
	From   string `json:"from,omitempty" doc:"The first day, as YYYY-MM-DD in the user's time zone."`
	To     string `json:"to,omitempty" doc:"The last day, in the same way."`
	Limit  int    `json:"limit,omitempty" min:"1" doc:"At most this many, up to 200. 20 if left out."`
	Around string `json:"around,omitempty" doc:"In place of a search: the itemId of one record of the chat, for that one with up to two before and two after it, the oldest first."`
	After  string `json:"after,omitempty" doc:"next of the page before, with the same other arguments: the older ones that match. Not with around."`
}

// EmberRecallResult is ember.recall's result.
type EmberRecallResult struct {
	Items   []EmberRecord `json:"items"`
	More    bool          `json:"more" doc:"There are older ones that match."`
	Next    string        `json:"next,omitempty" doc:"Give it as after for them. Left out on the last page."`
	Warning string        `json:"warning,omitempty" doc:"Some records could not be read, and which."`
}

// EmberRecordKind is where a record comes from.
type EmberRecordKind string

func (EmberRecordKind) Values() []string {
	return []string{"user", "origin", "follow-up", "decision", "reply", "answer", "task", "report", "version"}
}

// EmberRecord is one thing on record with Ember.
type EmberRecord struct {
	At           time.Time       `json:"at,omitzero"`
	Kind         EmberRecordKind `json:"kind" doc:"user, origin, follow-up and decision are messages of the user's, reply is Ember's, and answer is what the user chose when asked. report is a thread's about its task, and version is an earlier result of a task."`
	Text         string          `json:"text"`
	ItemID       string          `json:"itemId,omitempty" doc:"The item in Ember's chat."`
	RequestID    string          `json:"requestId,omitempty"`
	RequestTitle string          `json:"requestTitle,omitempty"`
	TaskID       string          `json:"taskId,omitempty"`
	TaskTitle    string          `json:"taskTitle,omitempty"`
	State        EmberTaskState  `json:"state,omitempty" doc:"The task's, for a task."`
	Detail       string          `json:"detail,omitempty" doc:"The task's, for a task."`
	Branch       string          `json:"branch,omitempty"`
	Version      int             `json:"version,omitempty" doc:"For ember.task.version."`
}

// EmberMemoryListResult is ember.memory.list's result.
type EmberMemoryListResult struct {
	Items []EmberMemory `json:"items"`
}

// EmberMemoryKind is what a memory is about.
type EmberMemoryKind string

func (EmberMemoryKind) Values() []string {
	return []string{"personal", "project", "working", "historical"}
}

// EmberMemory is one thing that Ember remembers.
type EmberMemory struct {
	ID      string          `json:"id"`
	Kind    EmberMemoryKind `json:"kind"`
	Text    string          `json:"text"`
	Project string          `json:"project,omitempty"`
	Source  string          `json:"source,omitempty" doc:"Where Ember has it from, in words."`
	Date    string          `json:"date,omitempty" doc:"The day it was saved, as YYYY-MM-DD."`
}

// EmberVersionListResult is ember.task.versions's result.
type EmberVersionListResult struct {
	Items []EmberVersion `json:"items"`
}

// EmberVersion is a saved result of a task.
type EmberVersion struct {
	TaskID    string    `json:"taskId"`
	Version   int       `json:"version" doc:"1 for the first. A number is never used again."`
	UpdatedAt time.Time `json:"updatedAt,omitzero" doc:"The task's when the result was saved."`
	Title     string    `json:"title"`
	Outcome   string    `json:"outcome,omitempty"`
	Branch    string    `json:"branch,omitempty"`
	Warning   string    `json:"warning,omitempty" doc:"Why there are no files, or not all of them."`
}

// EmberVersionArgs are ember.task.version's.
type EmberVersionArgs struct {
	ID      string `json:"id" doc:"The task's id."`
	Version int    `json:"version" min:"1" doc:"As ember.task.versions gives it."`
}

// EmberVersionFiles is ember.task.version's result.
type EmberVersionFiles struct {
	Base         ResolvedSource `json:"base"`
	Head         ResolvedSource `json:"head"`
	Items        []ComparedFile `json:"items" doc:"The files, as git.compare lists them, without revisions to give to git.file: ember.task.version.file has the contents."`
	More         bool           `json:"more" doc:"More files differed than were saved. totals counts them too."`
	Totals       CompareTotals  `json:"totals"`
	SkippedNames int            `json:"skippedNames" doc:"Files whose names are not valid UTF-8."`
	RefusedFiles int            `json:"refusedFiles" doc:"Files that file.read refuses. They are in neither files nor totals."`
	Error        string         `json:"error,omitempty" doc:"Why the files could not be compared when the result was saved."`
}

// EmberVersionFileArgs are ember.task.version.file's.
type EmberVersionFileArgs struct {
	EmberVersionArgs
	Path string `json:"path" doc:"As items of ember.task.version has it."`
}

// EmberVersionFile is ember.task.version.file's result.
type EmberVersionFile struct {
	Base  GitFileVersion `json:"base"`
	Head  GitFileVersion `json:"head"`
	Error string         `json:"error,omitempty" doc:"Why the file could not be read when the result was saved."`
}

// EmberArchiveListResult is ember.archive.list's result.
type EmberArchiveListResult struct {
	Items []EmberArchive `json:"items"`
}

// EmberArchive is a chat from before a reset.
type EmberArchive struct {
	ID       string    `json:"id"`
	At       time.Time `json:"at,omitzero" doc:"When Ember was reset."`
	Messages int       `json:"messages"`
}

// EmberArchiveArgs are ember.archive.read's.
type EmberArchiveArgs struct {
	ID    string `json:"id" doc:"As ember.archive.list gives it."`
	After int    `json:"after,omitempty" min:"0" doc:"next of the page before."`
}

// EmberArchivePage is ember.archive.read's result.
type EmberArchivePage struct {
	Items []EmberArchivedMessage `json:"items"`
	More  bool                   `json:"more" doc:"There are later messages."`
	Next  int                    `json:"next,omitempty" doc:"Give it as after for them. Left out on the last page."`
}

// EmberArchivedMessage is a message of such a chat.
type EmberArchivedMessage struct {
	At   time.Time `json:"at,omitzero"`
	User bool      `json:"user" doc:"The user's. Any other is Ember's."`
	Text string    `json:"text"`
}

// EmberResetSummary is ember.reset.review's result.
type EmberResetSummary struct {
	Enabled   bool                `json:"enabled"`
	ThreadID  string              `json:"threadId,omitempty"`
	Messages  int                 `json:"messages" doc:"These go to an archive. The rest is cleared."`
	Memories  int                 `json:"memories"`
	Requests  int                 `json:"requests"`
	Tasks     int                 `json:"tasks"`
	FollowUps int                 `json:"followUps" doc:"Those that are scheduled."`
	Questions int                 `json:"questions" doc:"Follow-ups that wait for an answer."`
	Timers    int                 `json:"timers"`
	Proposals int                 `json:"proposals"`
	Blockers  []EmberResetBlocker `json:"blockers" doc:"What works for Ember now. With any of these it cannot be reset."`
}

// EmberResetBlocker is something that has to end before a reset.
type EmberResetBlocker struct {
	Title    string `json:"title"`
	Detail   string `json:"detail"`
	ThreadID string `json:"threadId,omitempty"`
}

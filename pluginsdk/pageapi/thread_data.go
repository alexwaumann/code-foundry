package pageapi

import "time"

// What a thread waits for, what was said in it, and the rest that the app knows about threads
// beside the thread itself. An id here is a thread's as thread.list gives it, and any thread's.
var (
	// ThreadPending is thread.pending.
	ThreadPending = watch[ThreadPendingArgs, PendingRequests]("thread.pending", AnyPage, "What threads wait for the user to answer: permissions, questions and plans, of one thread or of all of them, the oldest first. The command thread.respond answers one.")
	// ThreadTranscript is thread.transcript.
	ThreadTranscript = watch[TranscriptArgs, TranscriptPage]("thread.transcript", AnyPage, "The conversation of a thread as the items the app shows, oldest first: its last ones, or those before or after another. Long texts and what tools were given and returned are cut, and thread.item has them whole. While Claude writes, a watch gives the page again at most 10 times a second.")
	// ThreadItem is thread.item.
	ThreadItem = read[ThreadItemArgs, TranscriptItem]("thread.item", AnyPage, "One item of a conversation, with nothing cut. Select the field you need of one that is large.")
	// ThreadAttachment is thread.attachment.
	ThreadAttachment = read[ThreadAttachmentArgs, AttachmentPart]("thread.attachment", AnyPage, "An image or a PDF that was sent to a thread, in parts of 1 MiB.")
	// ThreadAgents is thread.agents.
	ThreadAgents = watch[ThreadIDArgs, ThreadAgentList]("thread.agents", AnyPage, "The subagents a thread has started, those of its subagents among them, the oldest first. While one runs, its activity, contextTokens, toolUses and durationMs change up to once a second.")
	// ThreadUsage is thread.usage.
	ThreadUsage = watch[ThreadUsageArgs, UsageReport]("thread.usage", AnyPage, "The tokens used and what they cost, by model and day: those of one thread, of one of its subagents, or of all the threads there ever were. A watch has at most one value a second.")
	// ThreadSubscriptions is thread.subscriptions.
	ThreadSubscriptions = watch[ThreadSubscriptionsArgs, ThreadSubscriptionList]("thread.subscriptions", AnyPage, "What wakes a thread, or all of them: other threads, action runs, pull requests, events of plugins and timers.")
	// ThreadSnoozeEvents is thread.snooze.events.
	ThreadSnoozeEvents = read[ThreadIDArgs, SnoozeChoices]("thread.snooze.events", AnyPage, "What a thread can be snoozed until, as the app's menu lists it. It may ask GitHub about the thread's pull requests.")
	// ThreadCommands is thread.commands.
	ThreadCommands = watch[ThreadIDArgs, SlashCommandList]("thread.commands", AnyPage, "The slash commands of a thread, as its Claude last gave them. There are none before its first start.")
	// ThreadBuiltinCommands is thread.commands.builtin.
	ThreadBuiltinCommands = read[None, BuiltinCommands]("thread.commands.builtin", AnyPage, "The slash commands that Claude Code has by itself, for a thread that has not started yet.")
	// MCPList is mcp.list.
	MCPList = watch[MCPListArgs, ThreadMCPStatus]("mcp.list", AnyPage, "The MCP servers of a thread and their tools, as they were last checked. How a server is set up is not in it.")
	// ThreadPrompts is thread.prompts.
	ThreadPrompts = read[ThreadPromptsArgs, PromptList]("thread.prompts", AnyPage, "The messages the user sent, the newest first: in one thread, in the threads of projects, or in all of them.")
	// ThreadSearch is thread.search.
	ThreadSearch = read[ThreadSearchArgs, ThreadSearchResult]("thread.search", AnyPage, "Searches the names of threads and what was said in them.")
	// ThreadCheckouts is thread.checkouts.
	ThreadCheckouts = watch[ThreadIDArgs, ThreadCheckoutList]("thread.checkouts", AnyPage, "The checkouts a thread works in, with what git.worktrees has of each, the instructions in it, and the folder of the thread's workspace. Reading starts no Git command.")
	// ThreadPlacement is thread.placement.
	ThreadPlacement = read[ThreadPlacementArgs, PlacementReport]("thread.placement", AnyPage, "Where a new thread in these projects would work, without making anything.")
	// ThreadRemoved is thread.removed.
	ThreadRemoved = watch[None, RemovedThreads]("thread.removed", AnyPage, "The threads that were removed in the last 24 hours, the latest first, with what they reported and cost. Those from before the app last started are forgotten.")
)

// ThreadIDArgs names one thread.
type ThreadIDArgs struct {
	ID string `json:"id" doc:"The thread's id. A plugin's page in a thread's tab has it from its view."`
}

// ThreadPendingArgs are thread.pending's.
type ThreadPendingArgs struct {
	ID string `json:"id,omitempty" doc:"Only what this thread waits for."`
}

// PendingRequests is thread.pending's result.
type PendingRequests struct {
	Items []PendingRequest `json:"items"`
}

// PendingRequest is something a thread waits for the user to answer.
type PendingRequest struct {
	ThreadID   string    `json:"threadId"`
	ThreadName string    `json:"threadName,omitempty"`
	ItemID     string    `json:"itemId" doc:"Where it is in thread.transcript."`
	CreatedAt  time.Time `json:"createdAt,omitzero"`
	Summary    string    `json:"summary" doc:"It in one line, such as Write hello.txt or the question."`
	ThreadRequest
}

// ThreadRequest is a question of Claude to the user, or of Claude Code before it runs a tool.
type ThreadRequest struct {
	RequestID       string            `json:"requestId" doc:"What an answer names it by."`
	Kind            ThreadRequestKind `json:"kind"`
	Tool            string            `json:"tool" doc:"The tool that would run."`
	ToolUseID       string            `json:"toolUseId,omitempty" doc:"Its call in thread.transcript."`
	DisplayName     string            `json:"displayName,omitempty" doc:"What to call the tool."`
	Title           string            `json:"title,omitempty"`
	Description     string            `json:"description,omitempty"`
	Input           string            `json:"input,omitempty" doc:"What the tool would be given, as the text of a JSON object. It is cut where inputTruncated says so, and thread.item has all of it."`
	InputTruncated  bool              `json:"inputTruncated,omitempty"`
	BlockedPath     string            `json:"blockedPath,omitempty" doc:"The path it may not touch without being asked for."`
	Reason          string            `json:"decisionReason,omitempty" doc:"Why it has to be asked for."`
	AllowForSession bool              `json:"allowForSession,omitempty" doc:"The user can also allow it for the rest of the conversation."`
	Questions       []ThreadQuestion  `json:"questions" doc:"What a question asks. All of them are to be answered. Empty for a permission and a plan."`
	Plan            string            `json:"plan,omitempty" doc:"The plan to approve, in Markdown."`
	AgentID         string            `json:"agentId,omitempty" doc:"The subagent that asks: its id in thread.agents."`
	PassedUp        *PassedUpRequest  `json:"passedUp,omitempty" doc:"Another thread asks, and this one passed it on to the user."`
	App             *AppRequest       `json:"app,omitempty" doc:"The app asks, not Claude: the thread asked it for something that the user has to allow first. Only the user answers it, and the thread's turn goes on meanwhile. request.list has it as well."`
}

// AppRequest is what a request of the app itself has beside a tool's.
type AppRequest struct {
	Action     string `json:"action" doc:"What the thread called, such as terminal.new."`
	Summary    string `json:"summary" doc:"It in one line."`
	Note       string `json:"note,omitempty" doc:"What comes of a yes."`
	AllowLabel string `json:"allowLabel" doc:"The words on the button for a yes."`
	DenyLabel  string `json:"denyLabel" doc:"The words on the button for a no."`
	Danger     bool   `json:"danger,omitempty" doc:"The yes is drawn as a warning."`
	InThread   bool   `json:"inThread,omitempty" doc:"The user can also allow the same thing for the rest of the thread."`
}

// ThreadRequestKind is what a thread asks for.
type ThreadRequestKind string

// The values of ThreadRequestKind.
const (
	RequestPermission ThreadRequestKind = "permission"
	RequestQuestion   ThreadRequestKind = "question"
	RequestPlan       ThreadRequestKind = "plan"
)

func (ThreadRequestKind) Values() []string {
	return []string{string(RequestPermission), string(RequestQuestion), string(RequestPlan)}
}

// ThreadQuestion is one question with the answers it offers. The user may also write one.
type ThreadQuestion struct {
	Question    string           `json:"question" doc:"What an answer names it by."`
	Header      string           `json:"header,omitempty" doc:"It in a word or two."`
	Options     []QuestionOption `json:"options"`
	MultiSelect bool             `json:"multiSelect,omitempty" doc:"More than one option can be chosen."`
}

// QuestionOption is an answer that a question offers.
type QuestionOption struct {
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
}

// PassedUpRequest says whose request it is that a thread passed on to the user.
type PassedUpRequest struct {
	ThreadID  string `json:"threadId"`
	Name      string `json:"name,omitempty" doc:"What that thread was called then."`
	ThreadAsk bool   `json:"threadAsk,omitempty" doc:"It asked the thread that made it, and goes on meanwhile."`
	Assuming  string `json:"assuming,omitempty" doc:"What it takes for granted until it is answered."`
	ByApp     bool   `json:"byApp,omitempty" doc:"The app passed it on, since the thread that made it did not answer."`
}

// TranscriptArgs are thread.transcript's.
type TranscriptArgs struct {
	ID     string               `json:"id" doc:"The thread's id. A plugin's page in a thread's tab has it from its view."`
	Limit  *int32               `json:"limit,omitempty" min:"1" doc:"At most this many items, up to 200. 50 if left out. Fewer come when they are long, and before or after then says that there are more."`
	Before string               `json:"before,omitempty" doc:"before of a page: the items before that page, the last of them."`
	After  string               `json:"after,omitempty" doc:"after of a page: the items after that page, the first of them. Not with before."`
	Agent  string               `json:"agent,omitempty" doc:"The id of a subagent in thread.agents: its own conversation. Without it those of subagents are left out."`
	Kinds  []TranscriptItemKind `json:"kinds,omitempty" doc:"Only items of these kinds."`
}

// TranscriptPage is thread.transcript's result. It is read both ways, so it has before and
// after where a list read one way has more and next.
type TranscriptPage struct {
	Items  []TranscriptItem `json:"items"`
	Before string           `json:"before,omitempty" doc:"There are items before these: give it as before to read them. Left out when there are none, and on a page without items."`
	After  string           `json:"after,omitempty" doc:"There are items after these: give it as after to read them. Left out when there are none, and on a page without items."`
	ETag   string           `json:"etag" doc:"Another one whenever the page is. Only compare it with an earlier one."`
}

// TranscriptItemKind is what an item of a conversation is.
type TranscriptItemKind string

// The values of TranscriptItemKind.
const (
	ItemUserMessage   TranscriptItemKind = "user-message"
	ItemAssistantText TranscriptItemKind = "assistant-text"
	ItemThinking      TranscriptItemKind = "thinking"
	ItemToolCall      TranscriptItemKind = "tool-call"
	ItemPermission    TranscriptItemKind = "permission"
	ItemQuestion      TranscriptItemKind = "question"
	ItemTurnEnd       TranscriptItemKind = "turn-end"
	ItemError         TranscriptItemKind = "error"
	ItemCompaction    TranscriptItemKind = "compaction"
	ItemCommandOutput TranscriptItemKind = "command-output"
	ItemNote          TranscriptItemKind = "note"
	ItemArtifact      TranscriptItemKind = "artifact"
	ItemVisual        TranscriptItemKind = "visual"
	ItemTheme         TranscriptItemKind = "theme"
)

func (TranscriptItemKind) Values() []string {
	return []string{string(ItemUserMessage), string(ItemAssistantText), string(ItemThinking), string(ItemToolCall), string(ItemPermission),
		string(ItemQuestion), string(ItemTurnEnd), string(ItemError), string(ItemCompaction), string(ItemCommandOutput), string(ItemNote), string(ItemArtifact), string(ItemVisual), string(ItemTheme)}
}

// TranscriptItem is one item of a conversation. Beside text it has the one object that its
// kind is about.
type TranscriptItem struct {
	ID              string              `json:"id" doc:"Stays the same for as long as the item is there."`
	Kind            TranscriptItemKind  `json:"kind"`
	Ordinal         int                 `json:"ordinal" doc:"Counts up as items arrive. A message that Claude read later than it was sent is further down than its ordinal says, so keep the order of the list."`
	ParentToolUseID string              `json:"parentToolUseId,omitempty" doc:"Of a subagent's item: the toolUseId of the call that started the subagent, as thread.agents has it."`
	CreatedAt       time.Time           `json:"createdAt,omitzero"`
	UpdatedAt       time.Time           `json:"updatedAt,omitzero"`
	Streaming       bool                `json:"streaming,omitempty" doc:"It is still being written."`
	Text            string              `json:"text,omitempty" doc:"The message, Claude's text or thinking, the error, a command's output, a note, or what a compaction kept."`
	Truncated       bool                `json:"truncated,omitempty" doc:"Something in it is cut, which thread.item has whole."`
	APIError        bool                `json:"apiError,omitempty" doc:"The text is about a request that failed, and not Claude's."`
	Message         *TranscriptMessage  `json:"message,omitempty"`
	Tool            *TranscriptTool     `json:"tool,omitempty"`
	Request         *TranscriptRequest  `json:"request,omitempty" doc:"Of a permission or a question."`
	Turn            *TranscriptTurn     `json:"turn,omitempty"`
	Compaction      *Compaction         `json:"compaction,omitempty"`
	Note            *TranscriptNote     `json:"note,omitempty"`
	Artifact        *TranscriptArtifact `json:"artifact,omitempty"`
	Visual          *TranscriptVisual   `json:"visual,omitempty"`
	Theme           *TranscriptTheme    `json:"theme,omitempty"`
}

// TranscriptMessage is what a message to Claude has beside its text.
type TranscriptMessage struct {
	Origin         MessageOrigin   `json:"origin" doc:"wake: something that the thread waited for woke it."`
	Attachments    []string        `json:"attachments" doc:"Images and PDFs, as paths that thread.attachment takes."`
	ComposerText   string          `json:"composerText,omitempty" doc:"The text as the composer had it, with its tags."`
	SentBy         string          `json:"sentByThreadId,omitempty" doc:"The thread that sent it. Left out for the user."`
	SenderRelation ThreadRelation  `json:"senderRelation,omitempty" doc:"What that thread is to this one."`
	Reply          ReplyMark       `json:"reply,omitempty" doc:"Whether that thread wants a reply."`
	Delivery       MessageDelivery `json:"delivery,omitempty" doc:"What became of a message that was sent while Claude worked. Left out for any other."`
	ReadAt         time.Time       `json:"readAt,omitzero" doc:"When Claude read such a message."`
	WakeTitle      string          `json:"wakeTitle,omitempty" doc:"What woke the thread."`
	Wake           string          `json:"wake,omitempty" doc:"The same for a program, as the text of a JSON object."`
	ResumeNote     string          `json:"resumeNote,omitempty" doc:"What the app told Claude before the text about a turn that was interrupted."`
	SeedPrefix     string          `json:"seedPrefix,omitempty" doc:"What the app told Claude before the text in a conversation that was started over."`
}

// TranscriptTool is a call of a tool.
type TranscriptTool struct {
	ToolUseID string        `json:"toolUseId"`
	Name      string        `json:"name"`
	State     ToolCallState `json:"state" doc:"failed: it returned an error, or it was cut off, which output then says."`
	Input     string        `json:"input,omitempty" doc:"What it was given, as the text of a JSON object. A cut one, and one still being written, is no whole object."`
	Output    string        `json:"output,omitempty" doc:"What it returned, as Claude reads it."`
	HasResult bool          `json:"hasResult,omitempty" doc:"The tool also returned data, such as the patch of an edit. thread.item has it as result."`
	Result    string        `json:"result,omitempty" doc:"That data, as JSON text. Only in thread.item."`
}

// TranscriptRequest is a permission or a question with its answer.
type TranscriptRequest struct {
	ThreadRequest
	State    ThreadRequestState `json:"state"`
	Decision RequestDecision    `json:"decision,omitempty" doc:"How it was answered. auto-denied: Claude Code denied it without asking."`
	Message  string             `json:"message,omitempty" doc:"What was said when it was denied, or why it was withdrawn."`
	Answers  []QuestionAnswer   `json:"answers" doc:"Empty until a question is answered, and for a permission."`
}

// RequestDecision is how a permission was answered.
type RequestDecision string

func (RequestDecision) Values() []string {
	return []string{"allow", "allow-session", "deny", "auto-denied"}
}

// QuestionAnswer is the answer to one question.
type QuestionAnswer struct {
	Question string `json:"question"`
	Answer   string `json:"answer" doc:"The options that were chosen, with commas between them, or what the user wrote."`
}

// TranscriptTurn is the end of a turn.
type TranscriptTurn struct {
	Subtype        string       `json:"subtype" doc:"success, or how it went wrong."`
	Failed         bool         `json:"failed,omitempty" doc:"The turn ended in an error, such as a request that failed."`
	Interrupted    bool         `json:"interrupted,omitempty"`
	StopReason     string       `json:"stopReason,omitempty"`
	TerminalReason string       `json:"terminalReason,omitempty"`
	DurationMS     int          `json:"durationMs"`
	Steps          int          `json:"numTurns,omitempty" doc:"How many times Claude went on after a tool, as Claude Code counts them."`
	Model          string       `json:"model,omitempty"`
	CostUSD        *float64     `json:"costUsd,omitempty" doc:"What it cost by Claude Code's count. Left out when that is not known."`
	SessionCostUSD float64      `json:"sessionCostUsd,omitempty" doc:"What Claude's process had cost by then, this turn included."`
	Usage          ThreadTokens `json:"usage" doc:"The tokens it used."`
	Errors         []string     `json:"errors"`
}

// Compaction is a conversation being made shorter.
type Compaction struct {
	Trigger CompactionTrigger `json:"trigger,omitempty" doc:"manual: the user asked for it."`
	Before  int               `json:"before,omitempty" doc:"How many tokens it had."`
	After   int               `json:"after,omitempty" doc:"How many it has now."`
}

// CompactionTrigger is what made a conversation shorter.
type CompactionTrigger string

func (CompactionTrigger) Values() []string { return []string{"manual", "auto"} }

// TranscriptNote is what a note has beside its text.
type TranscriptNote struct {
	CreatedBy string             `json:"createdByThreadId,omitempty" doc:"The thread that made this one. Only in the note that says so."`
	Sent      *ThreadMessageSent `json:"sent,omitempty" doc:"The note is about a message to another thread."`
}

// ThreadMessageSent is a message that a thread sent to another.
type ThreadMessageSent struct {
	ToThreadID  string         `json:"toThreadId"`
	ToName      string         `json:"toName,omitempty" doc:"What that thread was called then."`
	Relation    ThreadRelation `json:"relation,omitempty" doc:"What that thread is to this one."`
	Reply       ReplyMark      `json:"reply,omitempty"`
	ItemID      string         `json:"itemId" doc:"The message in that thread."`
	Ordinal     int            `json:"ordinal,omitempty"`
	RepliedAt   time.Time      `json:"repliedAt,omitzero"`
	ReplyItemID string         `json:"replyItemId,omitempty" doc:"The reply in this thread."`
	Unanswered  string         `json:"unanswered,omitempty" doc:"Why no reply came."`
}

// TranscriptArtifact is the card of an artifact that a thread attached.
type TranscriptArtifact struct {
	ArtifactID  string       `json:"artifactId,omitempty" doc:"Left out on a card from before the app kept a record of artifacts."`
	Kind        ArtifactKind `json:"kind"`
	Title       string       `json:"title,omitempty" doc:"As it was when the thread attached it. So are the others: artifact.list has the artifact as it is now."`
	Description string       `json:"description,omitempty"`
	Icon        string       `json:"icon,omitempty"`
	Files       []string     `json:"files" doc:"Absolute paths. A page or a document has one."`
}

// TranscriptVisual is a drawing in a reply.
type TranscriptVisual struct {
	Title  string `json:"title,omitempty"`
	Markup string `json:"markup,omitempty" doc:"Its HTML. Only in thread.item."`
}

// TranscriptTheme is a color theme that a thread made.
type TranscriptTheme struct {
	ID              string `json:"id,omitempty"`
	Name            string `json:"name,omitempty"`
	Applied         bool   `json:"applied,omitempty" doc:"The app shows it since."`
	Previous        string `json:"previous,omitempty" doc:"The id of the theme that the app showed before."`
	PreviousVersion string `json:"previousVersion,omitempty"`
	PreviousGone    bool   `json:"previousGone,omitempty"`
}

// MessageOrigin is who sent a message.
type MessageOrigin string

func (MessageOrigin) Values() []string { return []string{"user", "wake"} }

// ThreadRelation is what another thread is to a thread.
type ThreadRelation string

func (ThreadRelation) Values() []string {
	return []string{"lead", "worker", "other"}
}

// ReplyMark is whether the sender of a message wants a reply.
type ReplyMark string

func (ReplyMark) Values() []string { return []string{"wanted", "none"} }

// MessageDelivery is what became of a message that was sent while Claude worked.
type MessageDelivery string

func (MessageDelivery) Values() []string {
	return []string{"queued", "read", "unsent", "cancelled"}
}

// ToolCallState is how far a call of a tool is.
type ToolCallState string

func (ToolCallState) Values() []string {
	return []string{"running", "done", "failed"}
}

// ThreadRequestState is what became of a permission or a question.
type ThreadRequestState string

func (ThreadRequestState) Values() []string {
	return []string{"pending", "allowed", "denied", "cancelled"}
}

// ThreadItemArgs are thread.item's.
type ThreadItemArgs struct {
	ID   string `json:"id" doc:"The thread's id."`
	Item string `json:"item" doc:"The item's id, as thread.transcript gives it."`
}

// ThreadAttachmentArgs are thread.attachment's.
type ThreadAttachmentArgs struct {
	Path   string `json:"path" doc:"As a message of thread.transcript has it."`
	Offset int32  `json:"offset,omitempty" min:"0" doc:"The byte to begin at: the next of the part before."`
}

// AttachmentPart is thread.attachment's result: a part of the file, always in contents. Decode
// each part by itself and put the bytes together. An attachment never changes, so it has no etag.
type AttachmentPart struct {
	Size int32 `json:"size" doc:"Of the whole file, in bytes."`
	Next int32 `json:"next,omitempty" doc:"The offset of the next part. Left out in the last one."`
	FileContents
}

// ThreadAgentList is thread.agents's result.
type ThreadAgentList struct {
	Items []ThreadAgent `json:"items"`
}

// ThreadAgent is a subagent of a thread.
type ThreadAgent struct {
	ID            string           `json:"id" doc:"Claude Code's id of the subagent: what thread.transcript, thread.usage and a request of the thread call it agent."`
	ToolUseID     string           `json:"toolUseId,omitempty" doc:"The call that started it, as parentToolUseId of its items has it. Left out when that call is not known."`
	ParentID      string           `json:"parentId,omitempty" doc:"The subagent that started it. Left out for the thread's own."`
	SpawnDepth    int32            `json:"spawnDepth" doc:"1 for the thread's own, 2 for one that such a one started, and so on."`
	Description   string           `json:"description,omitempty"`
	AgentType     string           `json:"agentType,omitempty"`
	Model         string           `json:"model,omitempty" doc:"As it was asked for. Left out for the thread's own."`
	Effort        string           `json:"effort,omitempty"`
	Background    bool             `json:"background,omitempty" doc:"The thread's turn does not wait for it."`
	State         ThreadAgentState `json:"state"`
	Activity      string           `json:"activity,omitempty" doc:"What it does now, or did last."`
	LastTool      string           `json:"lastTool,omitempty"`
	ContextTokens int              `json:"contextTokens,omitempty" doc:"How many tokens its last request had."`
	ToolUses      int              `json:"toolUses,omitempty"`
	DurationMS    int              `json:"durationMs,omitempty"`
	Summary       string           `json:"summary,omitempty" doc:"What it reported."`
	Error         string           `json:"error,omitempty" doc:"Why it failed."`
	StartedAt     time.Time        `json:"startedAt,omitzero"`
	ResumedAt     time.Time        `json:"resumedAt,omitzero" doc:"When it was last sent another message."`
	EndedAt       time.Time        `json:"endedAt,omitzero"`
	NoteItemID    string           `json:"noteItemId,omitempty" doc:"The note in the transcript that says it ended."`
	CostUSD       float64          `json:"costUsd,omitempty" doc:"As costUsd of thread.get, which it is part of."`
	Unpriced      bool             `json:"unpriced,omitempty"`
	Usage         *ThreadTokens    `json:"usage,omitempty"`
}

// ThreadAgentState is how far a subagent is.
type ThreadAgentState string

func (ThreadAgentState) Values() []string {
	return []string{"running", "done", "failed"}
}

// ThreadUsageArgs are thread.usage's.
type ThreadUsageArgs struct {
	ID    string `json:"id,omitempty" doc:"A thread's id: what it and its subagents used. Without it, what all threads used, with those that were removed, a plugin's own and the app's agents."`
	Agent string `json:"agent,omitempty" doc:"The id of one of its subagents in thread.agents: what that one used. Only with id."`
	Since string `json:"since,omitempty" doc:"YYYY-MM-DD in UTC: only what was used on that day and later."`
}

// UsageReport is thread.usage's result.
type UsageReport struct {
	Buckets  []UsageBucket `json:"buckets" doc:"By day, then by model."`
	CostUSD  float64       `json:"costUsd" doc:"The sum of them, in US dollars at the prices of the Claude API."`
	Unpriced bool          `json:"unpriced,omitempty" doc:"The price of one of the models is not known, so costUsd is too low."`
}

// UsageBucket is what was used of one model on one day.
type UsageBucket struct {
	Model               string  `json:"model"`
	Tier                string  `json:"tier,omitempty" doc:"long: requests long enough to have another price."`
	Speed               string  `json:"speed,omitempty" doc:"fast, or left out for the usual one."`
	Day                 string  `json:"day,omitempty" doc:"YYYY-MM-DD in UTC. Left out for use that Claude Code wrote no time for."`
	Requests            int     `json:"requests"`
	Input               int     `json:"input" doc:"Tokens that were neither read from the cache nor written to it."`
	Output              int     `json:"output"`
	CacheRead           int     `json:"cacheRead"`
	CacheWrite5m        int     `json:"cacheWrite5m" doc:"Written to the cache for 5 minutes."`
	CacheWrite1h        int     `json:"cacheWrite1h" doc:"Written to the cache for an hour."`
	CostUSD             float64 `json:"costUsd"`
	Unpriced            bool    `json:"unpriced,omitempty" doc:"The price is not known, so every cost here is 0."`
	InputCostUSD        float64 `json:"inputCostUsd"`
	OutputCostUSD       float64 `json:"outputCostUsd"`
	CacheReadCostUSD    float64 `json:"cacheReadCostUsd"`
	CacheWrite5mCostUSD float64 `json:"cacheWrite5mCostUsd"`
	CacheWrite1hCostUSD float64 `json:"cacheWrite1hCostUsd"`
	CacheSavingsUSD     float64 `json:"cacheSavingsUsd" doc:"How much more it would have cost without the cache."`
}

// ThreadSubscriptionsArgs are thread.subscriptions's.
type ThreadSubscriptionsArgs struct {
	ID string `json:"id,omitempty" doc:"Only what wakes this thread."`
}

// ThreadSubscriptionList is thread.subscriptions's result.
type ThreadSubscriptionList struct {
	Items []ThreadSubscription `json:"items"`
}

// ThreadSubscription is something that wakes a thread.
type ThreadSubscription struct {
	ID             string                      `json:"id"`
	SubscriberID   string                      `json:"subscriberThreadId" doc:"The thread it wakes."`
	SubscriberName string                      `json:"subscriberName,omitempty"`
	Target         WaitTarget                  `json:"target"`
	TargetName     string                      `json:"targetName,omitempty"`
	TargetStatus   string                      `json:"targetStatus,omitempty" doc:"How the target is doing, in words."`
	Condition      ThreadSubscriptionCondition `json:"condition"`
	Repeat         bool                        `json:"repeat,omitempty" doc:"It wakes the thread each time, not once."`
	Note           string                      `json:"note,omitempty" doc:"Why the thread wants to be woken."`
	Args           []NameValue                 `json:"args" doc:"What a plugin's event was asked for with."`
	CreatedAt      time.Time                   `json:"createdAt,omitzero"`
	FiredCount     int                         `json:"firedCount"`
	LastFiredAt    time.Time                   `json:"lastFiredAt,omitzero"`
}

// WaitTarget is what a thread waits for, whether it is woken by it or snoozed until it. Its kind
// says which of the other fields it has.
type WaitTarget struct {
	Kind     WaitTargetKind `json:"kind" doc:"thread has threadId, action-run has runId, pr has repo and number, plugin has plugin and event, timer has at or every."`
	ThreadID string         `json:"threadId,omitempty"`
	RunID    string         `json:"runId,omitempty" doc:"An action run."`
	Repo     string         `json:"repo,omitempty" doc:"owner/name of a pull request."`
	Number   int32          `json:"number,omitempty" doc:"Of a pull request."`
	Plugin   string         `json:"plugin,omitempty"`
	Event    string         `json:"event,omitempty" doc:"The name of the plugin's event, as wakes of plugin.list has it."`
	At       time.Time      `json:"at,omitzero" doc:"When a timer fires that does so once."`
	Every    string         `json:"every,omitempty" doc:"How often a timer repeats, such as 1h30m."`
}

// WaitTargetKind is what kind of thing a thread waits for.
type WaitTargetKind string

func (WaitTargetKind) Values() []string {
	return []string{"thread", "action-run", "pr", "plugin", "timer"}
}

// ThreadSubscriptionCondition is what has to happen to it.
type ThreadSubscriptionCondition string

func (ThreadSubscriptionCondition) Values() []string {
	return []string{"settled", "idle", "attention", "error", "disconnected", "finished", "checks-done", "checks-failed", "checks-passed", "review", "comment", "review-requested", "head-pushed", "merged", "closed", "changed", "fired"}
}

// SnoozeChoices is thread.snooze.events's result.
type SnoozeChoices struct {
	PullRequests  []SnoozePullRequest `json:"pullRequests" doc:"The thread's open pull requests that something can still happen to, the newest first."`
	Plugins       []SnoozePluginEvent `json:"plugins" doc:"The events of plugins."`
	RecentPlugins []WaitTarget        `json:"recentPlugins" doc:"The targets of those that the user chose last, the latest first."`
}

// SnoozePullRequest is a pull request that a thread can be snoozed until something happens to.
type SnoozePullRequest struct {
	Target     WaitTarget                    `json:"target" doc:"until-pr of thread.snooze takes it as repo#number."`
	Title      string                        `json:"title"`
	Conditions []ThreadSubscriptionCondition `json:"conditions" doc:"What can still happen to it."`
}

// SnoozePluginEvent is an event of a plugin that a thread can be snoozed until.
type SnoozePluginEvent struct {
	Target     WaitTarget  `json:"target" doc:"until-plugin of thread.snooze takes it as plugin/event."`
	Title      string      `json:"title"`
	PluginName string      `json:"pluginName"`
	Args       []NameValue `json:"args" doc:"What it would be asked for with."`
}

// SlashCommandList is thread.commands's result.
type SlashCommandList struct {
	Items []SlashCommand `json:"items"`
}

// BuiltinCommands is thread.commands.builtin's result.
type BuiltinCommands struct {
	Items   []SlashCommand `json:"items"`
	Version string         `json:"claudeCodeVersion,omitempty" doc:"The Claude Code they are of."`
}

// SlashCommand is a command that Claude Code takes as a message.
type SlashCommand struct {
	Name         string   `json:"name" doc:"Without the slash."`
	Description  string   `json:"description,omitempty"`
	ArgumentHint string   `json:"argumentHint,omitempty"`
	Aliases      []string `json:"aliases"`
	Builtin      bool     `json:"builtin,omitempty" doc:"Claude Code's own, not a skill or command of the user, a project or a plugin."`
}

// MCPListArgs are mcp.list's.
type MCPListArgs struct {
	Thread string `json:"thread" doc:"The thread's id. A plugin's page in a thread's tab has it from its view."`
}

// ThreadMCPStatus is mcp.list's result.
type ThreadMCPStatus struct {
	Checked   bool        `json:"checked" doc:"False for a thread whose Claude has not told its servers yet, so that no server is known."`
	CheckedAt time.Time   `json:"checkedAt,omitzero" doc:"Moves with each check, also one that finds the same."`
	Items     []MCPServer `json:"items"`
}

// MCPServer is an MCP server of a thread.
type MCPServer struct {
	Name       string         `json:"name"`
	State      MCPServerState `json:"state"`
	ServerName string         `json:"serverName,omitempty" doc:"What the server calls itself."`
	Version    string         `json:"version,omitempty"`
	Error      string         `json:"error,omitempty" doc:"Why it failed. The part of an address that can hold a key is taken out."`
	Scope      string         `json:"scope,omitempty" doc:"Where it is set up, such as user or project."`
	Source     string         `json:"source,omitempty" doc:"As scope, also plugin and sdk."`
	Transport  MCPTransport   `json:"transport,omitempty"`
	Tools      []MCPTool      `json:"tools"`
}

// MCPServerState is how an MCP server is.
type MCPServerState string

func (MCPServerState) Values() []string {
	return []string{"connected", "failed", "needs-auth", "pending", "disabled"}
}

// MCPTransport is how Claude Code talks to an MCP server.
type MCPTransport string

func (MCPTransport) Values() []string {
	return []string{"stdio", "http", "sse", "sdk", "claudeai-proxy"}
}

// MCPTool is a tool of an MCP server, with what the server says of it.
type MCPTool struct {
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	ReadOnly    bool   `json:"readOnly,omitempty"`
	Destructive bool   `json:"destructive,omitempty"`
	OpenWorld   bool   `json:"openWorld,omitempty"`
}

// ThreadPromptsArgs are thread.prompts's.
type ThreadPromptsArgs struct {
	ID       string   `json:"id,omitempty" doc:"Only what was sent to this thread."`
	Projects []string `json:"projects,omitempty" doc:"Ids of projects: only what was sent to threads that work in one of them. Not with id."`
	Query    string   `json:"query,omitempty" doc:"Only messages that have this text, in any case."`
	Limit    *int32   `json:"limit,omitempty" min:"1" doc:"At most this many, up to 200. 50 if left out."`
}

// PromptList is thread.prompts's result.
type PromptList struct {
	Items []SentPrompt `json:"items"`
	More  bool         `json:"more" doc:"There are older ones: ask for more of them."`
}

// SentPrompt is a message that the user sent to a thread. One that was sent again has its
// latest time.
type SentPrompt struct {
	ThreadID     string    `json:"threadId"`
	ThreadName   string    `json:"threadName,omitempty"`
	ItemID       string    `json:"itemId"`
	Text         string    `json:"text"`
	Truncated    bool      `json:"truncated,omitempty" doc:"The text is cut, and thread.item has all of it."`
	ComposerText string    `json:"composerText,omitempty" doc:"The text as the composer had it, with its tags. Left out of one that is cut."`
	CreatedAt    time.Time `json:"createdAt,omitzero"`
}

// ThreadSearchArgs are thread.search's.
type ThreadSearchArgs struct {
	Query     string    `json:"query" doc:"Words that must all be there. Text in quotes is one of them."`
	Projects  []string  `json:"projects,omitempty" doc:"Only threads that work in one of these projects, by id or name."`
	Children  Inclusion `json:"children,omitempty" doc:"Threads that another thread made are not searched otherwise."`
	Subagents Inclusion `json:"subagents,omitempty" doc:"What subagents said is not searched otherwise."`
	Plugin    string    `json:"plugin,omitempty" doc:"Only the threads that the plugin of this name keeps for itself, or those of every plugin for *. They are not searched otherwise."`
	Limit     *int32    `json:"limit,omitempty" min:"1" doc:"At most this many hits in all, and this many names, up to 500. 50 if left out."`
	PerThread *int32    `json:"perThread,omitempty" min:"1" doc:"At most this many hits of one thread. 5 if left out."`
}

// ThreadSearchResult is thread.search's result.
type ThreadSearchResult struct {
	Threads       ThreadNameMatches `json:"threads" doc:"The threads with a matching name, the most recently active first."`
	Groups        ThreadHitGroups   `json:"groups" doc:"What was said, by thread."`
	Partial       bool              `json:"partial,omitempty" doc:"It matches so much that only the newest of what was said was looked at, and the totals count only that. A narrower query finds the rest."`
	CaseSensitive bool              `json:"caseSensitive,omitempty" doc:"The query has a capital letter, so case counts."`
	NamesOnly     bool              `json:"namesOnly,omitempty" doc:"The query is too short to look for in what was said."`
}

// ThreadNameMatches are the threads whose name matches a search, up to its limit.
type ThreadNameMatches struct {
	Items []ThreadNameMatch `json:"items"`
	More  bool              `json:"more"`
	Total int32             `json:"total"`
}

// ThreadHitGroups is what a search found in what was said, by thread, the thread with the best
// hit first.
type ThreadHitGroups struct {
	Items    []ThreadHits `json:"items"`
	More     bool         `json:"more" doc:"More threads have hits than are here, since limit counts the hits of all of them."`
	Total    int32        `json:"total" doc:"How many threads have hits."`
	HitCount int32        `json:"hitCount" doc:"How many hits there are in all threads, those over limit and perThread too."`
}

// ThreadNameMatch is a thread whose name matches a search.
type ThreadNameMatch struct {
	ThreadID       string      `json:"threadId"`
	Name           string      `json:"name"`
	Ranges         []TextRange `json:"ranges"`
	Archived       bool        `json:"archived,omitempty"`
	LastActivityAt time.Time   `json:"lastActivityAt,omitzero"`
}

// ThreadHits is what a search found in one thread: its best hits, in the order of the
// conversation.
type ThreadHits struct {
	ThreadID   string      `json:"threadId"`
	ThreadName string      `json:"threadName,omitempty"`
	Archived   bool        `json:"archived,omitempty"`
	Items      []ThreadHit `json:"items"`
	More       bool        `json:"more" doc:"The thread has more hits than perThread or limit let in."`
	Total      int32       `json:"total" doc:"How many hits the thread has."`
}

// ThreadHit is one item that a search found.
type ThreadHit struct {
	ItemID          string        `json:"itemId"`
	Ordinal         int           `json:"ordinal"`
	Speaker         SearchSpeaker `json:"speaker,omitempty"`
	CreatedAt       time.Time     `json:"createdAt,omitzero"`
	Snippet         string        `json:"snippet"`
	Ranges          []TextRange   `json:"ranges" doc:"Where the matches are in snippet."`
	ParentToolUseID string        `json:"parentToolUseId,omitempty" doc:"Of what a subagent said: the toolUseId of the call that started the subagent."`
}

// ThreadCheckoutList is thread.checkouts's result.
type ThreadCheckoutList struct {
	Checkouts     []ThreadCheckoutDetails `json:"checkouts" doc:"One for each of the thread's projects."`
	WorkspaceID   string                  `json:"workspaceId,omitempty"`
	WorkspaceName string                  `json:"workspaceName,omitempty"`
	WorkspaceDir  string                  `json:"workspaceDir,omitempty" doc:"The folder with the workspace's instructions and skills."`
	DirMissing    bool                    `json:"workspaceDirMissing,omitempty" doc:"That folder is not there."`
	Strays        []string                `json:"workspaceStrays" doc:"Files with instructions that the thread does not follow, since those of workspaceDir count."`
}

// ThreadCheckoutDetails is a checkout that a thread works in.
type ThreadCheckoutDetails struct {
	ProjectID     string    `json:"projectId"`
	ProjectName   string    `json:"projectName,omitempty" doc:"Left out when the project is gone."`
	Path          string    `json:"path,omitempty" doc:"Left out when it is not known."`
	Primary       bool      `json:"primary,omitempty" doc:"The thread runs in it."`
	Git           bool      `json:"git,omitempty" doc:"Left out for a folder that is no Git repository."`
	Missing       bool      `json:"missing,omitempty" doc:"There is nothing at path."`
	Own           bool      `json:"createdWorktree,omitempty" doc:"The worktree was made for the thread. When it is missing, the next start makes it again."`
	CreatedBranch string    `json:"createdBranch,omitempty" doc:"The branch it was made for."`
	Moved         bool      `json:"moved,omitempty" doc:"Another branch than that one is checked out now."`
	Instructions  string    `json:"instructions,omitempty" doc:"The path of its CLAUDE.md, if it has one."`
	Worktree      *Worktree `json:"worktree,omitempty" doc:"What git.worktrees has of it. Left out when that does not list it."`
}

// ThreadPlacementArgs are thread.placement's.
type ThreadPlacementArgs struct {
	Projects []string `json:"projects" doc:"Ids or names. A colon and a branch after one is what its worktree would start from."`
	Branch   string   `json:"branch,omitempty" doc:"The branch to work on, or a few words to name it by. Without it the app would name it."`
	Checkout bool     `json:"checkout,omitempty" doc:"In the projects' own checkouts, not in new worktrees."`
}

// PlacementReport is thread.placement's result.
type PlacementReport struct {
	Branch              string            `json:"branch,omitempty" doc:"The branch of the new worktrees."`
	BranchNamedAtCreate bool              `json:"branchNamedAtCreate,omitempty" doc:"The app names it from the first message."`
	Projects            []PlacedInProject `json:"projects"`
}

// PlacedInProject is where a new thread would work in one project.
type PlacedInProject struct {
	ProjectID   string           `json:"projectId"`
	ProjectName string           `json:"projectName"`
	Outcome     PlacementOutcome `json:"outcome" doc:"new: a worktree is made. share: it works in a checkout that is there. folder: the project has no Git, so it works in its folder. refused: message says why not."`
	Path        string           `json:"path,omitempty"`
	Branch      string           `json:"branch,omitempty"`
	Message     string           `json:"message,omitempty"`
}

// PlacementOutcome is where a new thread would work.
type PlacementOutcome string

func (PlacementOutcome) Values() []string {
	return []string{"new", "share", "folder", "refused"}
}

// RemovedThreads is thread.removed's result.
type RemovedThreads struct {
	Items []RemovedThread `json:"items"`
}

// RemovedThread is what is kept of a thread that was removed.
type RemovedThread struct {
	ID        string        `json:"id"`
	Name      string        `json:"name,omitempty"`
	RemovedAt time.Time     `json:"removedAt,omitzero"`
	CreatedBy string        `json:"createdByThreadId,omitempty"`
	Labels    []string      `json:"labels"`
	ProjectID string        `json:"projectId,omitempty"`
	Report    *ThreadReport `json:"report,omitempty"`
	CostUSD   float64       `json:"costUsd,omitempty"`
	Unpriced  bool          `json:"unpriced,omitempty"`
	BudgetUSD float64       `json:"budgetUsd,omitempty"`
}

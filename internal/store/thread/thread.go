// Package thread is the thread store. A thread is a Claude Code conversation
// run in a worktree as `claude -p` over stream-json (internal/claudestream): a
// connected thread owns one claude process, a disconnected one owns none. The store
// starts the process when a message is sent (`claude --resume`) and stops it when the
// thread has idled past its prompt cache expiry (lifecycle.go): users never manage it.
// Its conversation is recorded as thread items (Store.Items).
//
// The Manager persists threads in SQLite (they survive daemon restarts as
// DISCONNECTED), publishes an immutable Snapshot behind an atomic pointer, and emits
// Updated/Removed events on the bus. Each connected thread has one runner goroutine
// that drives the process over stdio, projects the stream into items, derives the
// status from it, tails the Claude transcript, and runs the graceful close.
package thread

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// Errors returned by Store methods. They are wrapped with detail; test with errors.Is.
var (
	ErrNotFound           = errors.New("thread not found")
	ErrInvalidArgument    = errors.New("invalid argument")
	ErrFailedPrecondition = errors.New("failed precondition")
	ErrPermissionDenied   = errors.New("permission denied")
	ErrClosed             = errors.New("thread store closed")
)

// State is the lifecycle of the Claude process behind a thread. Values mirror
// codefoundry.v1.ThreadState.
type State int

// States.
const (
	StateUnspecified State = iota
	// StateStarting: process spawned, the initialize handshake not answered yet.
	StateStarting
	// StateConnected: Claude is running and answered the handshake.
	StateConnected
	// StateClosing: close requested, waiting for the process to exit.
	StateClosing
	// StateDisconnected: no process.
	StateDisconnected
)

func (s State) String() string {
	switch s {
	case StateStarting:
		return "starting"
	case StateConnected:
		return "connected"
	case StateClosing:
		return "closing"
	case StateDisconnected:
		return "disconnected"
	default:
		return "unspecified"
	}
}

// PermissionMode is the claude --permission-mode a thread runs with. Values mirror
// codefoundry.v1.PermissionMode. Full access (bypassPermissions) is deliberately not
// representable.
type PermissionMode int

// Permission modes.
const (
	// PermissionDefault is no mode named. A thread never keeps it: one created without a
	// mode, and a stored row without one, is PermissionAuto (orAuto), so every thread
	// has a mode the composer can name.
	PermissionDefault PermissionMode = iota
	// PermissionSupervised: --permission-mode manual, edits and commands are confirmed;
	// reads, searches and read-only commands run unconfirmed (Claude's own rules).
	PermissionSupervised
	// PermissionAcceptEdits: --permission-mode acceptEdits.
	PermissionAcceptEdits
	// PermissionAuto: --permission-mode auto, Claude's auto-mode classifier decides.
	PermissionAuto
)

// Flag is the --permission-mode value, or "" for PermissionDefault.
func (p PermissionMode) Flag() string {
	switch p {
	case PermissionSupervised:
		return "manual"
	case PermissionAcceptEdits:
		return "acceptEdits"
	case PermissionAuto:
		return "auto"
	default:
		return ""
	}
}

// orAuto is the mode itself, or PermissionAuto for none: threads start as auto.
func (p PermissionMode) orAuto() PermissionMode {
	if p == PermissionDefault {
		return PermissionAuto
	}
	return p
}

func (p PermissionMode) valid() bool { return p >= PermissionDefault && p <= PermissionAuto }

// Disconnect reasons recorded in Thread.DisconnectReason.
const (
	ReasonClosed = "closed" // closed through Close (archive, snooze, remove)
	ReasonExited = "exited" // process exited 0 without a close request (/exit)
	// ReasonCrashed: the process exited non-zero without a close request. Also the
	// StatusReason, with StatusError, of a turn whose process died on its own mid-turn
	// (disconnectedStatus): "crashed", not "interrupted", since no one stopped it.
	ReasonCrashed        = "crashed"
	ReasonDaemonStopped  = "daemon stopped"   // daemon shut down while connected
	ReasonDaemonRestarts = "daemon restarted" // row was live when the daemon last died
	ReasonSpawnFailed    = "spawn failed"     // claude could not be started, or never answered its handshake
	// ReasonIdle: the daemon stopped the thread idle at its prompt past its prompt cache
	// expiry (lifecycle.go); the next message starts it again.
	ReasonIdle = "idle"
)

// ReasonInterrupted is the StatusReason of StatusError: the process ended mid-turn.
const ReasonInterrupted = "interrupted"

// ReasonArchived is the StatusReason, with StatusIdle, of a thread whose turn (or
// pending request) an archive cut off: stopped on purpose, not interrupted (Archive).
const ReasonArchived = "archived"

// Thread is an immutable snapshot of one thread. Field meanings follow
// codefoundry.v1.Thread.
//
// Projects: a thread has a set of projects (ProjectIDs, sorted by id), one of which is
// the primary (ProjectID and WorktreePath: the cwd). Every member has a checkout, which
// the thread owns: its path is recorded (CheckoutPaths; checkouts.go), and what it has
// checked out is read from it (the project snapshot), never from the row. In worktree
// mode (CreatedWorktree) a git member's checkout is a worktree the app made (or reused)
// for Branch, a plain folder's the folder; otherwise each member's own checkout. A
// thread without a project (CreateOptions.NoProject) has an empty set and runs in
// Options.Home. WorkspaceID is an optional reference to a workspace, independent of the
// set.
type Thread struct {
	ID              string
	ClaudeSessionID string // set once the transcript file is discovered
	ProjectID       string // the primary: the project of the cwd; "" without a project
	// ProjectIDs is the thread's project set, sorted by id and without duplicates; it
	// holds ProjectID when that is set (CleanProjectIDs), and is empty for a thread
	// without a project. Persisted (threads.project_ids). Copy on write.
	ProjectIDs   []string
	WorktreePath string // the cwd; "" until a setup making its worktrees placed it (unplaced)
	// CheckoutPaths is every member's checkout by project id: the primary's is
	// WorktreePath (kept equal whenever the cwd moves to a project's checkout), and ""
	// is a member with none recorded, resolved by the creation rule at the next start
	// (resolveMember, ensureMembers). nil: not recorded yet (a row from before migration
	// 0049, filled at daemon start by fillCheckouts). Persisted (threads.checkouts).
	// Copy on write.
	CheckoutPaths map[string]string
	// LastHeads is the branch each worktree-mode checkout (and the cwd of a thread started in
	// an existing worktree) had checked out when a cleanup removed it, by project id (RememberHead; its HEAD is read live otherwise, and the
	// project snapshot forgets it with the worktree). A start that makes the checkout
	// again checks that branch out when it still exists, then drops the entry
	// (recreate.go). nil: nothing recorded. Persisted (threads.last_heads). Copy on write.
	LastHeads map[string]string
	Name      string
	AutoNamed bool
	// NameProvisional: Name was derived from the first prompt (provisional.go) and the
	// namer still replaces it; a rename or the namer's title clears it. Persisted.
	NameProvisional bool
	// Naming: a naming call the user asked for is in flight (RegenerateName,
	// regenerate.go); the GUI shows the name as it shows a provisional one. Not persisted.
	Naming bool
	Model  string
	Effort string
	State  State
	// Status and StatusReason follow the stream while connected (stream_status.go).
	// Persisted: once disconnected they keep what they were when the process ended
	// (busy becomes StatusError ReasonInterrupted; see disconnectedStatus), across
	// daemon restarts, until a reconnect replaces them.
	Status       Status
	StatusReason string
	// PendingRequestID is the can_use_tool request a "permission: …" or "question: …"
	// StatusReason describes (the oldest pending one), published with the status; ""
	// otherwise and once the process is gone. Two requests in a row can read the same
	// reason: wake subscriptions tell them apart by it (subscriptions.go). Not persisted.
	PendingRequestID string
	// HandledThrough is the highest ordinal of a message a turn that ended took in
	// (handled.go): every message up to it was read by a turn that is over. Published
	// with the status while the thread runs and when its process ends; not persisted
	// (zero after a daemon restart until it runs). pr.task's forward wakes its sender on
	// it (SubscribeOptions.AfterOrdinal).
	HandledThrough int64
	// StatusChangedAt is when Status or StatusReason last changed. Persisted; zero if
	// never known.
	StatusChangedAt time.Time
	CreatedAt       time.Time
	LastActivityAt  time.Time
	ExitCode        int
	// DisconnectReason is one of the Reason* constants, or empty.
	DisconnectReason string
	LastError        string
	ParentID         string
	// PermissionMode is passed to claude on every spawn (Create, a start, Fork).
	PermissionMode PermissionMode
	// BaseRef is the ref the worktree's branch was created from, when Create made the
	// worktree (CreatedWorktree).
	BaseRef string
	// CreatedWorktree is worktree mode: every git member works in a worktree the app
	// made (or reused) for Branch, made again at spawn when missing (checkouts.go).
	// False: checkout mode, every member in its own checkout.
	CreatedWorktree bool
	// Branch is the branch a worktree-mode thread was created for (CreatedWorktree;
	// copied by Fork and by a thread placed like it): its members' worktrees were made on
	// it, and one a cleanup removed is made again on it, at the same path, when the
	// thread starts (recreate.go). A record, not what a checkout has checked out now:
	// that is its HEAD (Checkout.Branch; Checkout.Moved when they differ). Persisted; rows
	// from before it are filled in from the project store at startup while their
	// worktree exists (backfillBranches).
	Branch string
	// WorkspaceID is an optional reference to a workspace (its managed dir and
	// instructions reach every spawn; workspace.go), independent of ProjectIDs. A thread
	// whose primary is the workspace has an empty ProjectID and runs in its root, or its
	// managed dir.
	WorkspaceID string
	// PendingWorktreePath is the checkout a queued RunIn (or Move) moves the thread to
	// once it is idle at its prompt; empty when nothing is queued. Not persisted.
	PendingWorktreePath string
	// PendingMove is where a Move takes a thread without a project (move.go), from the
	// call until Claude accepted its set_cwd (or the move failed); nil otherwise. Path and
	// Branch are empty until the placement is made. Not persisted. Never changed in place.
	PendingMove *MoveTarget
	// Pinned is the user's pin (Store.Pin). Persisted.
	Pinned bool
	// ArchivedAt is when the user archived the thread (Store.Archive); zero when it is
	// not archived. Pin(true), Send and Snooze clear it (from a thread, only on a thread
	// it created: holds.go). Persisted.
	ArchivedAt time.Time
	// SnoozedUntil is when a snoozed thread wakes (Store.Snooze); zero when it is not
	// snoozed. Waking clears it and sets StatusNeedsAttention ReasonSnoozeEnded.
	// Pin(true), the user's Send and Archive(true) clear it; another thread's Send or a
	// wake leaves it, so a snoozed thread can be working (holds.go). Persisted.
	SnoozedUntil time.Time
	// SavedAt is when the thread was saved for later (Store.SaveForLater): a snooze with
	// no wake time, so SnoozedUntil stays zero. Zero when it is not saved. The same calls
	// that clear SnoozedUntil clear it, and a timed Snooze replaces it. Snoozed reports
	// either. Persisted.
	SavedAt time.Time
	// SnoozeEvent is what a thread snoozed until an event waits on (snooze_event.go): such
	// a thread has SavedAt set (no wake time), and the event ends the snooze. Nil
	// otherwise. Persisted in thread_snooze_events beside its subscription, not in the
	// threads row. Never mutated: a new value replaces it.
	SnoozeEvent *SnoozeEvent
	// SnoozeEndedBy says in plain words why the last snooze until an event ended ("#812
	// was merged"); "" when it ended otherwise. Meaningful while StatusReason is
	// ReasonSnoozeEnded. Persisted in thread_snooze_events.
	SnoozeEndedBy string
	// AutoSavedAfter is set while the thread is saved for later because the daemon saved
	// it on its own (AutoSave; auto-tidy): how long it had been without activity by the
	// setting threads.auto_save_after then. Zero when the user (or a thread) saved it, or
	// it is not saved. Whatever clears SavedAt clears it, and so does the user saving it
	// again (it is then theirs). Persisted (thread_tidy).
	AutoSavedAfter time.Duration
	// ReturnedAt is when the thread last came back to the list from Snoozed or Archived: an
	// unsnooze (the user's, or a message, pin or archive ending it), its snooze's time
	// arriving, an unarchive. Auto-tidy's idle clock starts no earlier (AutoSaveDue), so a
	// thread the user takes back out of Snoozed is not saved again at the next tick. Zero
	// when never. Persisted (thread_tidy).
	ReturnedAt time.Time
	// TurnStartedAt is when the latest turn started: the first top-level message Claude
	// read after the turn before it ended (lastTurn, turn.go). Zero before any. Published
	// with the status while the thread runs and when its process ends. Persisted.
	TurnStartedAt time.Time
	// LinkedPullRequests are the pull requests Claude linked to the conversation
	// (pr-link transcript records; prlink.go) and those of the threads it created,
	// transitively (prlink_children.go), and the pull requests whose head is a branch
	// the thread works on (prlink_branch.go), one per URL, in first-seen order. Only a
	// link taken off by hand leaves (prlink_off.go). Persisted. Copy on write: a new slice
	// replaces the old one, the backing array is never written, so snapshots may share it.
	LinkedPullRequests []LinkedPullRequest
	// PullRequestsOff are the URLs of the pull requests taken off the thread by hand
	// (thread.pr.link --linked=false; prlink_off.go): no source links them again, only a
	// link by hand. Persisted, not on the API. Copy on write like LinkedPullRequests.
	PullRequestsOff []string
	// Usage is the token counters of the thread (usage.go), one bucket per (model,
	// tier, speed, UTC day), sorted by Day, Model, Tier, Speed: the sum over every
	// transcript in Transcripts and every run in AgentRuns. Only ever replaced by a
	// complete fold, never added to. Persisted. Copy on write like LinkedPullRequests.
	Usage []UsageBucket
	// Transcripts are the Claude session ids (transcript files) the thread's
	// conversation has used, oldest first: /clear moves Claude to a new one. The last is
	// usually ClaudeSessionID. Persisted. Copy on write.
	Transcripts []string
	// AgentRuns are the subagent runs under Transcripts (usage_runs.go), by start time.
	// Persisted. Copy on write.
	AgentRuns []AgentRun
	// EffortPending: an effort change (Store.SetEffort) waits for the
	// running turn to end; Effort is already the new level. Not persisted.
	EffortPending bool
	// ContextTokens is the thread's context size after its last turn: the last
	// top-level API response's input + cache read + cache write + output tokens
	// (context.go). 0 before the first result and after /clear. Persisted.
	ContextTokens int64
	// ContextModel is the model that answered the turn ContextTokens comes from, as
	// Claude names it ("claude-haiku-4-5-20251001"); "" when unknown. Persisted.
	ContextModel string
	// LastResultAt is when the turn ContextTokens comes from ended: the conversation's
	// last API request, which refreshed its prompt cache. Zero with ContextTokens.
	// Persisted.
	LastResultAt time.Time
	// CacheExpiresAt is LastResultAt plus the store's cache TTL (Manager.SetCacheTTL);
	// zero when LastResultAt is. Derived, not persisted.
	CacheExpiresAt time.Time
	// Retry is set while Claude waits to retry a failed API request (system/api_retry:
	// a 429, a 529, a 5xx, a connection error) and nil once any other frame follows or
	// the process ends. Not persisted.
	Retry *APIRetry
	// BusyTool is the top-level tool Claude is running now, "<tool> <argument>" ("Bash
	// make check"; busytool.go), the latest started when several run; "" unless Status
	// is busy and not compacting (setStatus clears it). Not persisted.
	BusyTool string
	// BackgroundShellsRunning counts the thread's own background shells running now
	// (bgshells.go): Bash calls with run_in_background and Monitor calls. 0 once the
	// process ended. Not persisted.
	BackgroundShellsRunning int
	// BackgroundShells are those shells, oldest first, with their process group and the
	// ports it listens on once found (servers.go). nil once the process ended. Never
	// changed in place. Not persisted.
	BackgroundShells []BackgroundShell
	// WakePending: a background shell or agent run ended while Claude was at its prompt,
	// and the turn Claude starts by itself to report it has not ended yet (wake.go). Not
	// persisted; Thread.background_wake_pending on the API.
	WakePending bool
	// Removing: Store.Remove is closing the thread to forget it (tombstones.go). The
	// thread meets no wait or wake condition meanwhile (Meets). Not persisted, not on
	// the API.
	Removing bool
	// CreatedBy is the thread whose agent created this one (CreateOptions.CreatedBy);
	// empty when the user did. CreatedByName is that thread's name (its id when unnamed)
	// at creation, kept verbatim. Persisted (metadata.go). A thread with a CreatedBy is
	// not in the sidebar while that thread exists (sidebar.go, InSidebar).
	CreatedBy     string
	CreatedByName string
	// Depth is how far below ListOptions.DescendantsOf the thread is (0: that thread),
	// set on List's answer with that option only; never in a snapshot.
	Depth int
	// Brief is what the thread was started for, in its creator's words. Persisted.
	Brief string
	// Labels are sorted, distinct label tokens (CleanLabels). Persisted. Copy on write.
	Labels []string
	// Report is the thread's latest report (Store.Report); the zero value when none.
	// Persisted.
	Report Report
	// Asked is its latest question to its creator (ask.go); nil for none. Not persisted.
	Asked *ThreadAsked
	// PassedUp counts the open questions of its workers it passed up to the user (passup.go),
	// which its status shows while its own status is no request. Not persisted.
	PassedUp int
	// AppAsks counts the open requests of the app's own that it shows the user, its workers'
	// too (appask.go). Its status shows them as PassedUp's. Not persisted.
	AppAsks int
	// BusyUnderPassUp: the shown status is the passed-up question (PassedUp's overlay)
	// and the thread's own status under it is busy. The question does not block the
	// thread, which works on (waiting.go applyWaitingLocked). Not persisted.
	BusyUnderPassUp bool
	// AppAskShown: the shown status is a request of the app's own (appask.go) that it shows
	// the user, not Claude's own prompt or a passed-up question (waiting.go
	// applyWaitingLocked). Needs reads it. Not persisted.
	AppAskShown bool
	// BudgetUSD is the spending limit (0 = none); BudgetHitUSD the budget value the
	// budget stop last fired for (0 = armed; budget.go). Persisted.
	BudgetUSD    float64
	BudgetHitUSD float64
	// ResumeNote is the note the next message to Claude starts with, after something
	// other than the user stopped its turn (resumenote.go); the zero value when none.
	// Persisted.
	ResumeNote ResumeNote
	// PendingFirst is the thread's first message until Claude has it (firstprompt.go):
	// a daemon stop before the handshake keeps it for the next start. nil when none.
	// Persisted; not on the API. Copy on write: replaced, never written through.
	PendingFirst *PendingFirst
	// Owner is who owns a thread the user does not (CreateOptions.Owner; owner.go):
	// "plugin:<name>". Owned threads are hidden from the user's lists (ListOptions).
	// Persisted; set once at Create.
	Owner string
	// SpawnEnv ("KEY=VALUE") and SpawnAddDirs are the thread's own additions to every
	// spawn of it (CreateOptions.Env, AddDirs; spawnextras.go), after the spawn extras'.
	// Persisted; set once at Create. Copy on write.
	SpawnEnv     []string
	SpawnAddDirs []string
	// Sandboxed: a sandboxed thread started it (CreateOptions.StartedBy), so its Claude starts in
	// a sandbox whatever the settings of its project say (private.go), and so do the threads that
	// it starts. Persisted; set once at Create.
	Sandboxed bool
	// PluginEnvStale: the spawn extras (plugins' session environment) for the thread's
	// scope changed since its running process started (envstale.go); PluginEnvChange
	// says what, by source name and variable names, never values. Cleared by a spawn, a
	// restart and the process's end. Not persisted.
	PluginEnvStale  bool
	PluginEnvChange string
	// Kind is KindResident for a resident thread (resident.go), whose ResidentName names
	// it ("ember"). Persisted; set once.
	Kind         ThreadKind
	ResidentName string
	// Epoch counts the thread's Claude sessions: 1, plus one per Reseed (reseed.go).
	// Persisted.
	Epoch int
	// SystemPromptAppend is appended to Claude's system prompt on every spawn (after the
	// app's line and a workspace's); set by Reseed and EnsureResident. Persisted.
	SystemPromptAppend string
	// FreshStart: the next spawn starts a new conversation instead of resuming (Reseed);
	// cleared by that spawn. SeedPrefix is prepended to the first message of a fresh
	// conversation and cleared once it went out. Both persisted.
	FreshStart bool
	SeedPrefix string
	// TranscriptMissing: the thread is stopped and its saved conversation's transcript
	// is gone (Claude Code deleted it), so it cannot continue (transcriptmissing.go).
	// Checked at daemon start, when its process ends and when a start is refused, never
	// per snapshot. Cleared by a reseed and a spawn. Not persisted.
	TranscriptMissing bool
	// MemoryHash identifies the app memory's entries the thread's conversation last got:
	// in its system prompt (a fresh spawn) or as a refresh before a message after a
	// resumed one (memory.go). "" for none. A fork starts with its parent's. Persisted.
	MemoryHash string
	// ReseedPending: a Reseed waits for the running turn and background work to end
	// before Claude stops (reseed.go). Never set on a stopped thread. Not persisted.
	ReseedPending bool
	// Setup is what Create did or does to set the thread up (setup.go): the steps, and
	// until it ended well what it made and what it needs to run again. nil on a fork, a
	// resident thread and rows from before it. Persisted (threads.setup). Copy on write:
	// replaced, never written through.
	Setup *Setup
}

// APIRetry is one api_retry frame of a thread's stream (stream.go): Claude retries a
// failed API request at RetryAt. A value in Thread.Retry: never mutated once set.
type APIRetry struct {
	// Attempt counts from 1 to MaxRetries.
	Attempt, MaxRetries int
	// RetryAt is when the retry is due (the frame's time plus retry_delay_ms).
	RetryAt time.Time
	// Status is the HTTP status of the failed request; 0 for a connection error.
	Status int
	// Error is Claude's category: "rate_limit", "overloaded", "server_error", ...
	Error string
}

// Snapshot is every thread, sorted by creation time then id. Never mutate it.
type Snapshot struct {
	Threads []Thread
	// RetiredUsage is the usage of removed threads summed per (model, tier, speed,
	// day): Store.Remove adds a thread's buckets here as it forgets it, so the total
	// over every thread ever tracked is the threads' Usage plus RetiredUsage. Sorted
	// like Thread.Usage. Persisted (usage_retired).
	RetiredUsage []UsageBucket
}

// Thread returns the thread with id.
func (s *Snapshot) Thread(id string) (Thread, bool) {
	if s == nil {
		return Thread{}, false
	}
	i := slices.IndexFunc(s.Threads, func(x Thread) bool { return x.ID == id })
	if i < 0 {
		return Thread{}, false
	}
	return s.Threads[i], true
}

// Event is published on the bus as bus.Publish[thread.Event]. Subscribe with
// bus.Subscribe[thread.Event] and type-switch. The store publishes only Updated,
// Removed and RetiredUsage; *Snapshot also implements Event so a consumer can merge
// "resync with the current snapshot" into the same stream (the API's Watch does that
// on drops).
type Event interface{ isThreadListEvent() }

// Updated carries a thread's full state after a change.
type Updated struct{ Thread Thread }

// Removed is sent when a thread is forgotten.
type Removed struct{ ID string }

// RetiredUsage follows Removed when the removed thread had usage. It carries the
// whole retired ledger (Snapshot.RetiredUsage) after the thread's buckets were added.
type RetiredUsage struct{ Buckets []UsageBucket }

func (Updated) isThreadListEvent()      {}
func (Removed) isThreadListEvent()      {}
func (RetiredUsage) isThreadListEvent() {}
func (*Snapshot) isThreadListEvent()    {}

// CreateReport is what a Create's placement did with the primary (CreateOptions.Report),
// for the summary a caller prints.
type CreateReport struct {
	// MadeWorktree: this Create made the primary's worktree (from Thread.BaseRef when
	// its branch was new). ExistingWorktree: the primary's worktree existed and is
	// reused; SharedWith then names another thread that is not archived with it as a
	// checkout ("<name> (<id>)"), "" when none. Both false: the primary is not a worktree
	// (a folder, a workspace's folder, an own checkout).
	MadeWorktree, ExistingWorktree bool
	SharedWith                     string
	// MadeBranch: with MadeWorktree, its branch was new too; false: an existing branch
	// (local or origin's) was checked out.
	MadeBranch bool
	// DroppedWorktreeMode: the copied thread works in worktrees, but the projects given
	// have no git, so this one runs in their folders (checkout mode).
	DroppedWorktreeMode bool
}

// CreateOptions configures Store.Create.
type CreateOptions struct {
	// ProjectID and WorktreePath select the primary (placement.go). Either may be empty:
	// a project alone means its checkout (in worktree mode its worktree on the branch); a
	// path alone is looked up among registered projects. With WorkspaceID, ProjectID may be
	// workspace.PrimaryWorkspace: the thread runs in the workspace's folder.
	ProjectID    string
	WorktreePath string
	// ProjectIDs is the project set (refs: an id, a name when unique, or an absolute
	// path inside one; "<ref>:<base ref>" gives that member its own base for a new
	// branch). Empty: ProjectID's alone, or the inherited thread's. ProjectID, when set,
	// must be in it; otherwise the first is the primary.
	ProjectIDs []string
	// Like copies the project set, branch, primary, workspace reference and mode from
	// another thread (thread new --like); the other options narrow or override them
	// (placement.go). Without Like, a thread with CreatedBy inherits the same from its
	// creator unless the options place it elsewhere.
	Like string
	// NewBranch, with Like or an inherited thread: a new branch for the same set, in
	// worktree mode (as NewWorktree without options).
	NewBranch bool
	// CheckoutMode runs every member in its own checkout even when Like or the inherited
	// thread is in worktree mode (thread new --new-worktree=false).
	CheckoutMode bool
	// Report, when set, is filled in by Create with what the placement did (the CLI's
	// summary); untouched when Create fails or a request id repeats.
	Report *CreateReport
	// WorkspaceID (an id or a name) is the workspace the thread references. Without
	// ProjectIDs its members are the set; the primary is ProjectID, else the workspace's
	// default primary, else the first member (placement.go).
	WorkspaceID string
	// NoProject, when set, starts a thread without a project: it runs in Options.Home
	// with an empty ProjectID and WorkspaceID. Exclusive with ProjectID, WorktreePath,
	// NewWorktree and WorkspaceID.
	NoProject bool
	// Model is a claude --model value (registry id like "claude-opus-5-5[1m]", or any full model name).
	Model string
	// Effort is a claude --effort level: low, medium, high, xhigh (Efforts).
	Effort string
	// ModelDefaulted and EffortDefaulted: Model and Effort were filled from the user's
	// settings, not chosen (the CLI's thread.new without --model or --effort), so a
	// creator's defaults (Manager.SetCreateDefaults) may replace them, as they replace
	// an empty one.
	ModelDefaulted, EffortDefaulted bool
	// Name, if set, is the display name and disables auto-naming.
	Name string
	// InitialPrompt is sent as the thread's first user message once Claude answers the
	// handshake. File references "cf-file://<projectId>/<path>" in it become absolute
	// paths in the thread's worktrees (filerefs.go); the item keeps it as typed.
	InitialPrompt string
	// ComposerPrompt is the GUI composer's text of InitialPrompt (its tags as tokens),
	// kept on the first user message for display.
	ComposerPrompt string
	// PermissionMode selects claude --permission-mode.
	PermissionMode PermissionMode
	// NewWorktree, when set, makes Create branch a new worktree for the thread before
	// claude starts; WorktreePath is then ignored. The branch follows the
	// projects.branch_naming mode (branchname.go), named from InitialPrompt with a
	// bounded wait (Options.SlugTimeout), else cf/<thread id>.
	NewWorktree *NewWorktree
	// Attachments are paths returned by StageAttachment. Each becomes an
	// "Attached image: <path>" or "Attached PDF: <path> (<N> pages)" line after the
	// prompt (buildPrompt) and is also sent as a base64 image or document block, except
	// a PDF over MaxInlinePDFPages, which Claude reads with its Read tool. Paths outside
	// the attachments directory are rejected, as are attachments sending more than
	// MaxMessageMediaBytes inline.
	Attachments []string
	// CreatedBy is the thread whose agent asks for this one; it must exist. Create
	// records its current name and starts the log with a "Created by" note.
	CreatedBy string
	// Brief, Labels and BudgetUSD are the thread's (metadata.go validates them).
	Brief     string
	Labels    []string
	BudgetUSD float64
	// Notify, with CreatedBy, also subscribes the creator to the new thread: condition
	// settled, repeat (subscriptions.go). ErrInvalidArgument without CreatedBy.
	Notify bool
	// NotifyGroup, with Notify, puts the subscription in a group: one wake when all of its
	// threads settled (subscriptions_group.go).
	NotifyGroup string
	// NotifyRepeat, with Notify, keeps the subscription after the thread finished, until
	// it is archived (Ember's workers); without it the subscription ends with the wake
	// that reports the finish (subscriptions_until.go).
	NotifyRepeat bool
	// Owner makes the thread someone else's than the user's ("plugin:<name>"; owner.go):
	// hidden from the user's lists. Exclusive with CreatedBy.
	Owner string
	// StartedBy is the thread whose own call starts this one (its credential, or the page that
	// it shows), whatever CreatedBy says: a sandboxed one's thread is Sandboxed.
	StartedBy string
	// Sandboxed is Thread.Sandboxed from the start, for a setup that runs again.
	Sandboxed bool
	// Cwd, with NoProject, is where claude runs instead of Options.Home: an existing
	// directory inside it (owner.go).
	Cwd string
	// Env ("KEY=VALUE") and AddDirs are added to every spawn of the thread, after the
	// spawn extras' (a plugin's thread/create; the caller validated them).
	Env     []string
	AddDirs []string
	// SystemPromptAppend is Thread.SystemPromptAppend from the start: context for the
	// model that is not the user's words, on every spawn. At most 64 KiB, no NUL.
	SystemPromptAppend string
	// BackgroundSetup makes Create return from its fast stage (setup.go): the slow part
	// runs after it, tracked by the Manager and not bound to ctx, and a failure stays on
	// the thread. Report stays untouched: nothing is placed yet.
	BackgroundSetup bool
	// DraftJSON is the composer's draft, opaque here and kept with the setup until it
	// ends (Setup.Request), so a failed setup can hand it back. At most MaxDraftJSON.
	DraftJSON string
	// ResumeSession, with NoProject, is a Claude session id the thread continues instead
	// of starting a new conversation: claude --resume <id> --fork-session, so the thread
	// has its own transcript and the session's stays as it was (agent search's Promote).
	// Its transcript must exist (in any project dir: Claude finds a session by id). The
	// session must not have recorded its system prompt (it ran with
	// --system-prompt-snapshot off), so the thread's own is rendered on its first
	// request, the app memory included.
	ResumeSession string

	// naming, when set, replaces waitNaming for a new branch's name (Move names the
	// branch and the title from the conversation: move.go).
	naming func(ctx context.Context, bc branchChoice) (slugWait, error)
}

// MoveOptions is where Store.Move takes a thread without a project: one project or one
// workspace, placed as CreateOptions' fields of the same names place a new thread
// (placement.go). ProjectID is the project (an id or a name), or with WorkspaceID the
// primary (a member, or workspace.PrimaryWorkspace for its folder). WorktreePath is an
// existing checkout of the project to run in. NewWorktree is a new worktree, on a new
// branch (named from the conversation) or an existing one (NewWorktree.Branch);
// CheckoutMode the project's folder (each member's own checkout). Neither nor a path:
// Options.NewWorktreeDefault decides.
type MoveOptions struct {
	ProjectID    string
	WorktreePath string
	WorkspaceID  string
	NewWorktree  *NewWorktree
	CheckoutMode bool
	// Report, when set, is filled in with what the placement did with the primary.
	Report *CreateReport
}

// MoveTarget is a Move under way (Thread.PendingMove): the project (empty for a
// workspace whose folder is the primary) and workspace it goes to, and once placed the
// checkout it runs in and the branch of a worktree.
type MoveTarget struct {
	ProjectID, WorkspaceID string
	Path, Branch           string
}

// RunInTarget names the checkout a thread should run in: a member's project id (or
// name) or its checkout path (both, if given, must agree).
type RunInTarget struct {
	ProjectID    string
	WorktreePath string
}

// NewWorktree configures the worktree Create makes.
type NewWorktree struct {
	// BaseRef to branch from. Empty is the default branch; the project store resolves
	// either by projects.base_from_origin (project.CreateWorktreeOptions). Ignored
	// when Branch names an existing branch.
	BaseRef string
	// Branch steers the branch (`thread new --branch`): with a slash it is the branch,
	// else the slug the projects.branch_naming mode wraps. An existing one is checked
	// out. Empty: generated (branchname.go).
	Branch string
	// BaseFromOrigin, when set, overrides projects.base_from_origin
	// (Options.BaseFromOrigin) for this worktree: thread new --base-from-origin yes|no.
	BaseFromOrigin *bool
}

// ForkOptions are a fork's (Store.Fork).
type ForkOptions struct {
	// Name is the fork's name; empty takes the parent's ("<name> (fork)").
	Name string
	// At is the turn end item (its id, or "#<ordinal>") the fork's conversation ends
	// with; empty forks the whole conversation. The files are not rewound: a fork works
	// in the parent's checkouts as they are.
	At string
	// StartedBy is CreateOptions.StartedBy: the fork of a sandboxed thread, or one that a
	// sandboxed thread starts, is Sandboxed.
	StartedBy string
}

// Store is the thread store API. *Manager implements it; threadtest.Fake is an
// in-memory fake.
type Store interface {
	Create(ctx context.Context, opts CreateOptions) (Thread, error)
	// CreateOnce is Create keyed by an idempotency key (requests.go): a key its creator
	// used within RequestIDTTL returns that thread with reused set and makes nothing.
	// An empty key is a plain Create.
	CreateOnce(ctx context.Context, requestID string, opts CreateOptions) (t Thread, reused bool, err error)
	// Fork starts a new thread continuing id's conversation (claude --fork-session), all
	// of it or, with o.At, up to and including that turn.
	Fork(ctx context.Context, id string, o ForkOptions) (Thread, error)
	Get(ctx context.Context, id string) (Thread, error)
	// Rename sets a user-chosen name and disables auto-naming.
	Rename(ctx context.Context, id, name string) (Thread, error)
	// Stands is how the field of c, a part of an undo of a change of the thread's settings,
	// stands now (StandsIn). A way back carries its part in ctx (Undoing).
	Stands(c Change) (undo.Where, string)
	// WorkspaceName is the name of workspace ref (an id or a name); ref when it is not known.
	WorkspaceName(ref string) string
	// StandsArchived is how the thread of a, a part of an archive's undo, stands now
	// (StandsArchived). A way back carries its part in ctx (UndoingArchive).
	StandsArchived(a Archived) (undo.Where, string)
	// FinishArchived ends the archive's undo that a is a part of, unused: the thread's
	// worktree cleanup runs, while the thread is still archived as that archive left it.
	FinishArchived(a Archived)
	// StandsReminded is how the thread of r, a part of a snooze's or a pin's undo, stands now
	// (StandsReminded). A way back carries its part in ctx (UndoingReminded).
	StandsReminded(r Reminded) (undo.Where, string)
	// RegenerateName names the thread again with the utility model from its most recent
	// turns, replacing any name, and returns it renamed (regenerate.go). It ignores
	// threads.auto_name. ErrFailedPrecondition for a resident thread, one with no user
	// message, or one already being renamed.
	RegenerateName(ctx context.Context, id string) (Thread, error)
	// Close ends the Claude process gracefully and waits until the thread is
	// DISCONNECTED (bounded by the store's close timeout plus the kill grace). No
	// command calls it: archive, snooze and remove close through it.
	Close(ctx context.Context, id string) error
	// Remove closes the thread if needed and forgets it. Removing also removes, first
	// and the same way, the threads below it (ArchiveCascade, as Archive does), archived
	// ones included; one that fails is skipped (shown in the sidebar once its creator is
	// gone), and the thread is still removed but the error (a *CascadeError) names the
	// failures.
	Remove(ctx context.Context, id string) error
	// RunIn moves a thread to another of its checkouts (another member becomes the
	// primary): set_cwd once the live thread is idle at its prompt (the row's cwd changes
	// when Claude accepts), or the row's cwd at once for a disconnected thread.
	RunIn(ctx context.Context, id string, target RunInTarget) (Thread, error)
	// AddProject adds a project (an id or a name) to the thread's set, with a checkout
	// placed by the creation rule; RemoveProject drops a member that is not the cwd,
	// leaving its checkout on disk. Either leaves the workspace the thread referenced
	// (WorkspaceID cleared) and notes the change in the timeline; a live Claude restarts
	// for its new --add-dir list once it is quiet (members.go).
	AddProject(ctx context.Context, id, ref string) (Thread, error)
	RemoveProject(ctx context.Context, id, ref string) (Thread, error)
	// LinkPullRequest links a GitHub pull request (a URL or "owner/name#123") to the
	// thread by hand (LinkManual): deduplicated by URL like every link, copied up the
	// CreatedBy chain, removed only by hand. It returns the link as the thread has it and
	// whether it was new; one the thread has is a quiet success (prlink_manual.go).
	LinkPullRequest(ctx context.Context, id, ref string) (Thread, LinkedPullRequest, bool, error)
	// LinkReviewPullRequest links the pull request to the thread as a review of headSHA
	// (Role LinkReview): linked by hand when the thread has no link to it, kept from the
	// daemon's removal, and given the head and the time of this hand-off; the copies up
	// the CreatedBy chain carry no role (prlink_review.go).
	LinkReviewPullRequest(ctx context.Context, id, ref, headSHA string) (Thread, LinkedPullRequest, bool, error)
	// UnlinkPullRequest takes the pull request off the thread, and keeps it off: only a link
	// by hand or a review links it again (prlink_off.go). It reports whether the thread had it.
	UnlinkPullRequest(ctx context.Context, id, ref string) (Thread, bool, error)
	// PullRequestOwner is the thread whose own link the thread's link to the pull
	// request (number, any of slugs) is: id itself when the link is its own, it has
	// none, or the chain of child copies breaks; else the created thread the copies lead
	// down to (prlink_owner.go).
	PullRequestOwner(ctx context.Context, id string, slugs []string, number int) (string, error)
	// Move takes a thread without a project into a project or a workspace (move.go): it
	// is placed as Create would place a new thread there, named again from its
	// conversation (a new branch too), and Claude moves with set_cwd, started in the old
	// cwd to do it when it is not running. A live thread mid-turn moves once it is idle
	// (PendingMove meanwhile; the call returns at once); otherwise the call waits for
	// set_cwd. Any failure leaves the thread without a project, its new worktrees
	// removed. ErrFailedPrecondition for a thread with a project, an archived or resident
	// one, a missing transcript, a move already under way.
	Move(ctx context.Context, id string, o MoveOptions) (Thread, error)
	// Checkouts resolves a thread (by id, else the thread one of whose checkouts holds
	// the cwd, the deepest winning) and lists its checkouts (checkouts.go).
	Checkouts(ctx context.Context, ref CheckoutsRef) (ThreadCheckouts, error)
	// CheckPlacement reports where a new thread would go, per project, without making
	// anything (placement_check.go).
	CheckPlacement(ctx context.Context, c PlacementCheck) (PlacementReport, error)
	// CheckoutHints are the collision hints for t's checkouts: members another thread
	// that is not archived also has (checkouts.go). Never an error; nil when none.
	CheckoutHints(t Thread) []string
	// Pin sets or clears the user's pin, in any state. Pinning unarchives and unsnoozes.
	Pin(ctx context.Context, id string, pinned bool) (Thread, error)
	// Archive archives a thread (archived true): it closes it like Close, kills and
	// removes its shells, unpins and unsnoozes it and sets ArchivedAt (kept when already set). With
	// archived false it only clears ArchivedAt; the thread stays disconnected.
	//
	// Archiving also archives, first and the same way, the threads below it (created by
	// it, by those, and so on: ArchiveCascade); one that fails is skipped, and the
	// thread is still archived but the error (a *CascadeError) names the failures.
	// Unarchiving does not cascade.
	Archive(ctx context.Context, id string, archived bool) (Thread, error)
	// SetWorkspace sets the thread's workspace reference (Thread.WorkspaceID) to the
	// workspace ref names (an id or a name), or clears it for "". The project set stays.
	// ErrNotFound for an unknown workspace; ErrFailedPrecondition to clear or change it
	// on a thread that runs in its workspace's folder. Any state; it applies from the
	// next spawn.
	SetWorkspace(ctx context.Context, id, ref string) (Thread, error)
	// Label edits a thread's labels: clear removes every label, then remove's go, then
	// add's are added (each validated; a label in both is ErrInvalidArgument). Any state.
	Label(ctx context.Context, id string, add, remove []string, clear bool) (Thread, error)
	// Report replaces the thread's report (status required; summary and data
	// validated), stamped with now. Any state.
	Report(ctx context.Context, id string, r Report) (Thread, error)
	// Ask sends id's question to the thread that created it, which it does not wait on
	// (ask.go). It answers the creator and whether the same question was just sent.
	Ask(ctx context.Context, id, question, assuming string) (Thread, bool, error)
	// PassUp passes worker's question or permission prompt up to the user for lead, a thread above it
	// (passup.go, passup_permission.go): requestID, a pending request of the worker's, else
	// its oldest pending question or permission prompt, else its latest thread ask the lead
	// has not answered. It becomes an ask on the lead; Respond on it answers the worker and
	// tells the lead. Once per request. ErrFailedPrecondition for the refusals.
	PassUp(ctx context.Context, lead, worker, requestID string) (PassUpResult, error)
	// SetBudget sets the thread's spending limit (0 clears it). A budget above the
	// thread's cost re-arms the budget stop (budget.go). Any state.
	SetBudget(ctx context.Context, id string, usd float64) (Thread, error)
	// Snooze snoozes a thread until a time (after now; ErrInvalidArgument otherwise):
	// it closes it like Close, kills and removes its shells, unpins and unarchives it
	// and sets SnoozedUntil (replacing an earlier one). When the time comes the store
	// clears it and the disconnected thread needs attention (ReasonSnoozeEnded). A zero
	// until only clears SnoozedUntil and SavedAt.
	Snooze(ctx context.Context, id string, until time.Time) (Thread, error)
	// ClearSnoozeEnded turns a woken thread's "snooze ended" attention (ReasonSnoozeEnded)
	// into idle at its prompt, persisted; cleared is false, and nothing changes, when the
	// thread is not woken.
	ClearSnoozeEnded(ctx context.Context, id string) (t Thread, cleared bool, err error)
	// MarkUnread puts an idle thread at its prompt back into NeedsAttention "finished",
	// the status of a turn that ended unseen, persisted (unread.go). Anything else is
	// ErrFailedPrecondition: working, starting, setting up, asking, in error, already
	// needing attention, waiting, archived, snoozed or saved.
	MarkUnread(ctx context.Context, id string) (Thread, error)
	// SaveForLater snoozes a thread with no wake time: everything Snooze does, but it
	// sets SavedAt (kept when already set) and clears SnoozedUntil, and nothing wakes it.
	SaveForLater(ctx context.Context, id string) (Thread, error)
	// SnoozeUntilEvent snoozes a thread until an event (snooze_event.go): a save for later
	// that a pull request's condition or a plugin's wake source ends, as a time ends a timed
	// snooze. An event that cannot happen or already did is ErrFailedPrecondition.
	SnoozeUntilEvent(ctx context.Context, id string, ev EventSnooze) (Thread, error)
	// SnoozeEvents lists what thread id can be snoozed until now.
	SnoozeEvents(ctx context.Context, id string) (SnoozeEvents, error)
	// PutAwaySelf is Archive(true), Snooze or SaveForLater as the thread asks them of
	// itself. Mid-turn it reports deferred and the end of the turn carries it out
	// (putaway.go); otherwise it is the plain call, which outlives ctx.
	PutAwaySelf(ctx context.Context, id string, p PutAway) (t Thread, deferred bool, err error)
	// StageAttachment stores an image or PDF for a message and returns its absolute
	// path. mimeType must be one of AttachmentTypes; data at most MaxAttachmentBytes
	// (an image) or MaxPDFAttachmentBytes (a PDF). pages is the client's page count
	// for a PDF (0 when unknown), used when pdfinfo is not installed; the settled
	// count is part of the returned file name. name is the user's file name, used
	// only in logs.
	StageAttachment(ctx context.Context, name, mimeType string, data []byte, pages int) (string, error)
	// StageAttachmentFile stages the file at an absolute path the same way, opened with
	// open (nil: as the daemon's user): the type is sniffed from the content (mimeType may be
	// empty; when set it is checked like StageAttachment's) and the name taken from the
	// path. A relative path or a directory is ErrInvalidArgument, a missing file
	// ErrNotFound; unsupported content fails like an unsupported mimeType. A file staged
	// already is itself, whatever open would say of it.
	StageAttachmentFile(ctx context.Context, path, mimeType string, pages int, open Opener) (string, error)
	// ReadAttachment returns a staged attachment's content and MIME type (a thread's
	// user message shows its images and PDFs). ErrNotFound once reaped.
	ReadAttachment(ctx context.Context, path string) ([]byte, string, error)
	// RetrySetup runs a failed or cancelled setup again, in the background: from the step
	// that failed, or from the start after a cancel (setup_actions.go).
	// ErrFailedPrecondition otherwise.
	RetrySetup(ctx context.Context, id string) (Thread, error)
	// CancelSetup stops a running background setup, waits for it to end and removes what
	// it made; it returns the thread and the worktrees that stayed for the work in them.
	// ErrFailedPrecondition otherwise, also when it came too late.
	CancelSetup(ctx context.Context, id string) (Thread, []string, error)
	// DiscardSetup undoes a send whose setup failed or was cancelled: what it made goes,
	// and so does the thread, with no tombstone. ErrFailedPrecondition otherwise.
	DiscardSetup(ctx context.Context, id string) (SetupDraft, error)
	// Snapshot returns the current immutable snapshot.
	Snapshot() *Snapshot
	// List returns the threads o selects, the most recently active first (filter.go).
	// A Project or Workspace that names nothing is ErrInvalidArgument.
	List(ctx context.Context, o ListOptions) ([]Thread, error)
	// Removed returns what is kept of a thread removed within RemovedTTL
	// (tombstones.go). A look-up of such an id is a *RemovedError.
	Removed(id string) (RemovedThread, bool)
	// ListRemoved returns the threads removed within RemovedTTL that o selects
	// (FilterRemoved), the most recently removed first.
	ListRemoved(ctx context.Context, o ListOptions) ([]RemovedThread, error)

	// Thread conversations (conversation.go, items.go).

	// Items returns a thread's conversation: every item, the one streaming
	// included, and the pending permission requests and questions.
	Items(ctx context.Context, id string) (ItemsSnapshot, error)
	// WatchItems is Items for a viewer: until ctx ends the thread counts as looked at,
	// so a finished turn is seen at once. Subscribe to
	// ThreadEvent on the bus first; events with Seq <= the snapshot's are in it.
	WatchItems(ctx context.Context, id string) (ItemsSnapshot, error)
	// Pending is a thread's pending permission requests and questions (Items' Pending)
	// and the item seq they are current at, without copying its conversation.
	Pending(ctx context.Context, id string) (seq uint64, pending []PendingRequest, err error)
	// ListPrompts lists the prompts the user sent, newest first, in one thread, the
	// threads sharing a project with it (or with a project set), or every thread
	// (prompts.go). A THREAD or anchor id that names nothing is ErrNotFound; a missing
	// scope or thread id, or a project ref that names nothing, ErrInvalidArgument.
	ListPrompts(ctx context.Context, q PromptQuery) ([]SentPrompt, error)
	// Search finds threads by name and items by their visible text (search.go): the
	// user's threads by default, wider with SearchQuery's flags. An empty query, or a
	// project ref that names nothing, is ErrInvalidArgument.
	Search(ctx context.Context, q SearchQuery) (SearchResult, error)
	// Send sends a user message (also while a turn runs: Claude picks it up mid-turn,
	// inside the running turn). A thread that is not running starts with it as its first prompt; its item is
	// returned at once, and a start that fails is told in the timeline (lifecycle.go).
	Send(ctx context.Context, id string, msg Message) (Item, error)
	// Compact sends /compact to the thread; a stopped thread starts with it. Refused
	// while the thread works, compacts, starts or restarts, waits for an answer, or has
	// no conversation yet (compact.go).
	Compact(ctx context.Context, id string) (Item, error)
	// Respond answers a pending permission request or question.
	Respond(ctx context.Context, id, requestID string, d Decision) (Item, error)
	// Interrupt stops the running turn; a no-op when the thread is not running. by is
	// the thread that asked for it (the CLI's $CODE_FOUNDRY_THREAD), empty for the user:
	// a turn another thread stopped leaves a resume note for the next message
	// (resumenote.go).
	Interrupt(ctx context.Context, id, by string) error
	// CancelMessage takes back the user's own message itemID that Claude has not read: a
	// queued one leaves Claude's queue (FAILED_PRECONDITION wrapping "already read by
	// Claude" when Claude read it first), a not sent one just goes. The item, marked
	// Cancelled, leaves the log (cancel.go).
	CancelMessage(ctx context.Context, id, itemID string) (Item, error)
	// ResendMessage sends the user's own not sent message itemID again as a new message
	// (like Send) and drops the old one. It returns the new item and the names of the
	// attachments that were no longer staged and went without.
	ResendMessage(ctx context.Context, id, itemID string) (Item, []string, error)
	// SetModel switches the model of a running thread and records it for later
	// spawns; on a thread that is not running it only records it.
	SetModel(ctx context.Context, id, model string) (Thread, error)
	// SetPermissionMode switches the permission mode (supervised, accept edits or auto;
	// Claude's default cannot be restored live) and records it; on a thread that is not
	// running it only records it.
	SetPermissionMode(ctx context.Context, id string, mode PermissionMode) (Thread, error)
	// SetEffort changes a thread's effort and records it. Claude has no live effort
	// switch: a running process restarts with --resume and the new --effort, at once
	// when idle, else after the running turn (EffortPending meanwhile); a thread that is
	// not running only records it.
	SetEffort(ctx context.Context, id, effort string) (Thread, error)
	// Restart restarts a running thread's Claude with the same conversation (the effort
	// restart's path: --resume), interrupting a running turn first; restarted is false,
	// and nothing happens, when Claude is not running (restart.go).
	Restart(ctx context.Context, id string) (t Thread, restarted bool, err error)
	// StopShell stops one of a thread's own background shells (Thread.BackgroundShells,
	// by task id): SIGTERM to its process group, SIGKILL ShellStopGrace later, and a
	// note in its conversation (servers.go). ErrNotFound when the thread runs no such
	// shell, ErrFailedPrecondition when its process cannot be found.
	StopShell(ctx context.Context, id, taskID string) (Thread, error)
	// StopWaiting removes everything that would wake a thread: its subscriptions, the
	// wakes queued or held for it, and with shells its background shells (stop_waiting.go). Its child
	// threads and subagents run on. ErrNotFound when the thread does not exist,
	// ErrFailedPrecondition for a resident thread, whose wakes run its board.
	StopWaiting(ctx context.Context, id string, shells bool) (StopWaitingResult, error)
	// McpStatus returns a thread's MCP servers as last checked (mcp.go), also while it
	// is not running. refresh asks Claude again first, starting a stopped thread without
	// a prompt. Without it, a running thread not checked yet is asked once.
	McpStatus(ctx context.Context, id string, refresh bool) (*McpStatus, error)
	// McpReconnect reconnects one of a thread's MCP servers (by name), starting a
	// stopped thread without a prompt, then checks the servers again. Claude refusing the
	// attempt (the server still fails) is the result's Error, not an error; an unknown
	// server is ErrNotFound.
	McpReconnect(ctx context.Context, id, server string) (McpReconnectResult, error)
	// SlashCommands returns the slash commands the thread offers: Claude's list minus
	// the deny table, kept current as Claude pushes changes and kept while it is not
	// running (slashcommands.go). nil when Claude never answered a handshake.
	SlashCommands(ctx context.Context, id string) ([]SlashCommand, error)
	// BuiltinSlashCommands returns Claude Code's own slash commands, for a composer whose
	// thread has no list yet (builtincommands.go). Empty when they were never read.
	BuiltinSlashCommands(ctx context.Context) (BuiltinCommands, error)
	// AttachArtifact makes files an artifact that the thread links, and adds its card to the
	// conversation or updates the one still in view (attach.go).
	AttachArtifact(ctx context.Context, id string, o AttachOptions) (Attached, error)
	// ShowVisual adds a visual to the conversation (html.go).
	ShowVisual(ctx context.Context, id, markup, title string) (Item, error)
	// AddNote puts a note item in the conversation at the thread's current position
	// (note.go): no turn starts. ErrInvalidArgument for empty text.
	AddNote(ctx context.Context, id, text string) (Item, error)
	// ShowTheme puts a theme card in the conversation (theme.go), where AttachArtifact puts
	// a card: the file as the thread saved it (ErrInvalidArgument when it does not
	// validate), whether the save applied it, and the slot's theme before.
	ShowTheme(ctx context.Context, id string, card ThemeCard) (Item, error)
	// Wake subscriptions (subscriptions.go).

	// Subscribe makes a subscription: the subscriber is sent a wake message when the
	// target thread meets the condition (on each transition into it, and at once when it
	// already does), or when the target action run finishes.
	Subscribe(ctx context.Context, o SubscribeOptions) (SubscribeResult, error)
	// Unsubscribe removes a subscription by id, or every subscription of a subscriber to
	// a target, and returns what it removed (ErrNotFound when nothing matched).
	Unsubscribe(ctx context.Context, o UnsubscribeOptions) ([]Subscription, error)
	// Subscriptions lists a subscriber's subscriptions, or every thread's ("").
	Subscriptions(ctx context.Context, subscriber string) ([]Subscription, error)

	// Resident threads and reseeds (resident.go, reseed.go).

	// EnsureResident returns the resident thread named name, making it (stopped) when
	// there is none; created says whether it did.
	EnsureResident(ctx context.Context, name string, o ResidentOptions) (t Thread, created bool, err error)
	// Reseed gives a thread a fresh Claude session with a seed (reseed.go): its next
	// process starts a new conversation with o's system prompt append and add-dirs (they
	// replace the thread's) and o.Prefix before its first message. Epoch goes up by one.
	// A running Claude stops at once when idle (stopped), else once its turn ends
	// (ReseedPending); a stopped thread only records it.
	Reseed(ctx context.Context, id string, o ReseedOptions) (t Thread, stopped bool, err error)
}

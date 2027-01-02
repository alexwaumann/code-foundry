package pageapi

import "time"

// What a change took, so that it can be put back.
var (
	// UndoList is undo.list.
	UndoList = watch[UndoListArgs, UndoListResult]("undo.list", AnyPage, "The changes that the caller may still take back with undo.run, the newest first. "+
		"A page has the user's: its act after the user's click is the user's change. A thread has its own.")
)

// UndoListArgs are undo.list's arguments: it has none.
type UndoListArgs struct{}

// UndoListResult is undo.list's result.
type UndoListResult struct {
	Items []UndoItem `json:"items"`
}

// Undo is how a change can be taken back: what a command's answer carries beside its result,
// when it can be.
type Undo struct {
	UndoID string    `json:"undoId" doc:"What undo.run takes. It is a name, not a key: only who made the change, and the user, may use it."`
	Class  UndoClass `json:"class"`
	Action string    `json:"action" doc:"The button's words, such as Undo."`
	Label  string    `json:"label" doc:"What the change did, as the user reads it."`
	Loses  string    `json:"loses,omitempty" doc:"What taking it back does not put back, such as a turn that was stopped."`
	// ExpiresAt is left out for an undo that lasts as long as what it puts back.
	ExpiresAt time.Time `json:"expiresAt,omitzero" doc:"Until when undo.run takes it. Left out while it lasts as long as what it puts back."`
}

// UndoItem is one change that can still be taken back.
type UndoItem struct {
	UndoID    string    `json:"undoId"`
	Class     UndoClass `json:"class"`
	Action    string    `json:"action"`
	Label     string    `json:"label"`
	Loses     string    `json:"loses,omitempty"`
	ExpiresAt time.Time `json:"expiresAt,omitzero"`
	Command   string    `json:"command" doc:"The verb that made the change."`
	CreatedAt time.Time `json:"createdAt,omitzero"`
	// Stands and Why are there only for an undo without expiresAt: it stays on screen for long,
	// so what it took moves on under it. An undo with an expiry is checked when it is used.
	Stands UndoStands `json:"stands,omitempty" doc:"Only for an undo without expiresAt: whether what it took still stands as the change left it, worked out when the list changes and when what it took does."`
	Why    string     `json:"why,omitempty" doc:"With stands other than as-left: what the user reads of it, such as \"the dark theme is Nord now\"."`
}

// UndoStands is whether what a long-lived undo took stands as the change left it.
type UndoStands string

// How what an undo took can stand.
const (
	// UndoAsLeft: as the change left it. undo.run puts it back.
	UndoAsLeft UndoStands = "as-left"
	// UndoAsBefore: as it was before the change, by whatever means: there is nothing to put back.
	UndoAsBefore UndoStands = "as-before"
	// UndoMoved: something else changed it since. undo.run leaves it as it is; it may stand as
	// left again.
	UndoMoved UndoStands = "moved"
	// UndoGone: what it puts back is not there any more. The undo ends soon after.
	UndoGone UndoStands = "gone"
)

func (UndoStands) Values() []string {
	return []string{string(UndoAsLeft), string(UndoAsBefore), string(UndoMoved), string(UndoGone)}
}

// UndoClass says how much of a change its undo puts back.
type UndoClass string

// The classes of an undo.
const (
	// UndoExact puts back what was there.
	UndoExact UndoClass = "exact"
	// UndoCompensating is a second action that undoes the effect, but not everything the
	// change did (Undo.Loses).
	UndoCompensating UndoClass = "compensating"
	// UndoRetry does it again, at a cost in time.
	UndoRetry UndoClass = "retry"
)

func (UndoClass) Values() []string {
	return []string{string(UndoExact), string(UndoCompensating), string(UndoRetry)}
}

// UndoRan is undo.run's result: what it put back, part by part. A part is one thing that the
// change touched, named by its id (a project's for a workspace's member).
type UndoRan struct {
	UndoID  string        `json:"undoId"`
	Done    []string      `json:"done" doc:"The parts that are as they were before the change, also those that were so already."`
	Refused []UndoRefusal `json:"refused" doc:"The parts left as they are, and why."`
	Kept    []string      `json:"kept" doc:"The refused parts that the undo keeps, since their refusal may pass (unavailable, timeout, declined, a question): undo.run of the same undo tries them again. The undo is used once this is empty."`
}

// UndoRefusal is a part of a change that undo.run left as it is.
type UndoRefusal struct {
	Part  string    `json:"part"`
	Code  ErrorCode `json:"code" doc:"changed: something else changed it since, and it stays as it is now; not-found: it is not there any more; another code: the call that puts it back failed so."`
	Error string    `json:"error"`
}

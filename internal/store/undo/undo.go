// Package undo keeps what a change took, so that the change can be taken back: one undo for
// each call of a command that declares one (internal/command Command.Undo).
//
// The record goes in with the act, or before it, never after: a store whose act is a write to
// the daemon's database writes the record in the same transaction (Record), so that a crash
// leaves both or neither; a store whose act is on disk or GitHub writes it pending before the
// act (RecordPending) and says what happened after it (Happened). An undo lives ten minutes by
// default and is used once: Take moves it to running in the transaction that checks it, so that
// two presses at once cannot both run it, and End says how it ended. At most MaxLive undos of
// one principal are live: a new one ends the oldest. Sweep ends the undos whose time ran out,
// and Settle, at start, the ones that a crash left half done. Once an undo ended, used or not,
// what it held for a part that it did not put back is finished (Rules.Finish). It keeps its row
// for a day, for the messages of a late press, but not its parts.
//
// What an undo puts back, and whether the thing still stands as the change left it, is the
// command's to say: a Part is the id of one thing and data of the command's own shape.
package undo

import (
	"encoding/json"
	"errors"
	"strings"
	"time"
)

// Class says how much of a change its undo puts back.
type Class string

// The classes of an undo.
const (
	// Exact puts back what was there.
	Exact Class = "exact"
	// Compensating is a second action that undoes the effect, but not everything the first
	// did (Undo.Loses says what does not come back).
	Compensating Class = "compensating"
	// Retry does it again, at a cost in time.
	Retry Class = "retry"
)

// State is how far an undo is.
type State string

// The states of an undo.
const (
	// Pending: written before an act that touches the disk or GitHub, which has not ended.
	Pending State = "pending"
	// Live: it can be used.
	Live State = "live"
	// Running: undo.run has taken it, and its way back has not ended.
	Running State = "running"
	// Used: its way back ran.
	Used State = "used"
	// Expired: its time ran out, or newer undos of its principal pushed it past MaxLive.
	Expired State = "expired"
)

// Bounds of the undos.
const (
	// For is how long an undo lives when its command says nothing else.
	For = 10 * time.Minute
	// MaxLive is how many undos of one principal are live at once: a new one ends the oldest.
	MaxLive = 50
	// MaxParts is how large an undo's parts may be, as JSON. A change that would record more
	// goes on without an undo.
	MaxParts = 256 << 10
	// kept is how long an undo that ended is kept, so that a late press says that it was used
	// or ran out rather than that there is none.
	kept = 24 * time.Hour
)

// The principals that are not a thread's or a search's (Principal).
const (
	// User is the user: the window's own controls, a page's act after their click, and a
	// command line that no thread runs. The user may use every undo.
	User         = "user"
	threadPrefix = "thread:"
	searchPrefix = "search:"
	pluginPrefix = "plugin:"
)

// ThreadPrincipal is the principal of a thread's own calls.
func ThreadPrincipal(thread string) string { return threadPrefix + thread }

// SearchPrincipal is the principal of an agent search's calls.
func SearchPrincipal(search string) string { return searchPrefix + search }

// PluginPrincipal is the principal of a plugin's own calls, its pages' and its program's, that no
// click of the user's started (a page's act after one is the user's).
func PluginPrincipal(plugin string) string { return pluginPrefix + plugin }

// May reports whether by may use an undo that principal made: its own, and the user every one.
func May(by, principal string) bool { return by != "" && (by == User || by == principal) }

// Part is one thing that a change touched: its id, as answers name it, and what the command
// needs to put it back and to see whether it still stands as the change left it.
type Part struct {
	ID   string          `json:"id"`
	Data json.RawMessage `json:"data,omitempty"`
}

// Undo is what one call of a command took.
type Undo struct {
	ID        string
	Command   string
	Principal string
	Class     Class
	// Action is the button's words ("Undo"), Label what the change did, and Loses what the
	// way back does not put back ("" for nothing).
	Action, Label, Loses string
	Parts                []Part
	State                State
	CreatedAt            time.Time
	// ExpiresAt is zero for an undo that lasts as long as what it puts back.
	ExpiresAt time.Time
	// EndedAt is when it was used or ran out; zero before.
	EndedAt time.Time
	// Stands is where what it took stands now, worked out by List for an undo without an expiry
	// only; nil otherwise.
	Stands *Standing
}

// Standing is where what an undo took stands, and why, as the user reads it ("" as left).
type Standing struct {
	Where Where
	Why   string
}

// ThreadOf is the thread whose own calls principal names, ok false for another principal.
func ThreadOf(principal string) (string, bool) {
	t, ok := strings.CutPrefix(principal, threadPrefix)
	return t, ok && t != ""
}

// ShownInThread reports whether a change of principal's may show in a thread: a thread's own, or a
// plugin's in the thread of its page's tab. The user's and a search's show in none (the toast and
// the palette offer them), so what marks a thread's line need not look for them.
func ShownInThread(principal string) bool {
	_, thread := ThreadOf(principal)
	return thread || strings.HasPrefix(principal, pluginPrefix)
}

// Changed is published once an undo was made, was taken, ended, or went back to live.
type Changed struct {
	ID, Principal string
}

// Errors of the store. Use errors.Is.
var (
	// ErrNotFound: there is no undo of that id that the caller may use.
	ErrNotFound = errors.New("no such undo")
	// ErrUsed: the undo was used, or is being used now.
	ErrUsed = errors.New("the undo was used")
	// ErrExpired: the undo's time ran out (ExpiredError says when).
	ErrExpired = errors.New("the undo ran out")
	// ErrTooLarge: the parts are over MaxParts, for a call whose question went for its undo.
	ErrTooLarge = errors.New("too large to record")
	// ErrMoved: a way back found the thing changed since the change it takes back, and left it
	// as it is. A store refuses with it under the lock that it writes under.
	ErrMoved = errors.New("changed since")
)

// ExpiredError is ErrExpired with when the undo ran out: its time, or the moment that newer
// undos of its principal pushed it past MaxLive.
type ExpiredError struct {
	At time.Time
}

func (e *ExpiredError) Error() string { return ErrExpired.Error() }

// Is makes errors.Is(err, ErrExpired) true.
func (e *ExpiredError) Is(target error) bool { return target == ErrExpired }

// ranOut is when u ran out: the earlier of its time and its end.
func ranOut(u Undo) time.Time {
	at := u.ExpiresAt
	if !u.EndedAt.IsZero() && (at.IsZero() || u.EndedAt.Before(at)) {
		at = u.EndedAt
	}
	return at
}

// Where is how a thing stands now, beside the change that an undo took back.
type Where int

// How a thing can stand.
const (
	// AsLeft: as the change left it. Its undo can put it back.
	AsLeft Where = iota
	// AsBefore: as it was before the change: nothing is left to do.
	AsBefore
	// Moved: something else changed it since. It is left as it is.
	Moved
	// Gone: it is not there any more.
	Gone
)

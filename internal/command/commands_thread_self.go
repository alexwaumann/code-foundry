package command

import (
	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A thread putting itself away (docs/notes/self-put-away.md). Mid-turn, thread.archive
// and thread.snooze on the thread the CLI runs in wait for the turn's end: closing
// Claude at once would kill the very Bash call that asked, and the request with it.
// The daemon decides (it knows whether a turn runs); these say who asks and what came of it.

// whenTurnEnds is what a deferred put-away's message ends with.
const whenTurnEnds = "when this turn ends"

// askingThread is the thread a CLI call runs in ($CODE_FOUNDRY_THREAD; ActiveView is empty
// only there), or whose page asks; "" for the user's own terminal, the GUI, or a plugin: that
// names a thread to say what a command is about, and is none itself.
func askingThread(c Context) string {
	if c.ActiveView != "" || c.Origin == OriginPlugin {
		return ""
	}
	return c.CallerThreadID
}

// waitsForTurn reports whether this call is s putting itself away mid-turn, which waits
// for the turn's end and so cuts nothing of s off.
func waitsForTurn(c Context, s *v1.Thread) bool {
	return askingThread(c) == s.GetId() && midTurn(s) != ""
}

// deferredResult is the answer of a put-away of thread id that waits for the turn's end; what
// says what will happen, without when.
func deferredResult(what, id string) Result {
	return Result{Message: what + " " + whenTurnEnds, JSON: pageapi.ThreadBatch{Done: []string{id}, Failed: []pageapi.ThreadFailure{}, Deferred: []string{id}}}
}

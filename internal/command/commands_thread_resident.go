package command

import (
	"strconv"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// A resident thread (Ember's) and its epochs: a reseed gives it a fresh Claude session with a
// seed, which the daemon does itself (internal/store/ember). Here are thread.list's mark, and its session line of one thread.

// residentMark is thread.list's mark of a resident thread: "resident ember"; "" for
// another.
func residentMark(s *v1.Thread) string {
	if s.GetKind() != v1.ThreadKind_THREAD_KIND_RESIDENT {
		return ""
	}
	return "resident " + s.GetResidentName()
}

// sessionLine is the line of thread.list of one thread about the thread's session: its resident name, its
// epoch (shown for a resident or after a reseed), its context size and a waiting
// reseed or seed; "" when it has nothing to say.
func sessionLine(s *v1.Thread) string {
	var parts []string
	if m := residentMark(s); m != "" {
		parts = append(parts, m)
	}
	if s.GetKind() == v1.ThreadKind_THREAD_KIND_RESIDENT || s.GetEpoch() > 1 {
		parts = append(parts, "epoch "+strconv.Itoa(int(s.GetEpoch())))
	}
	if n := s.GetContextTokens(); n > 0 {
		parts = append(parts, "context "+formatTokens(n)+" tokens")
	}
	if s.GetReseedPending() {
		parts = append(parts, "reseed pending (Claude stops when its turn ends)")
	}
	if s.GetSeedPending() {
		parts = append(parts, "seed prefix waiting for the next message")
	}
	if len(parts) == 0 {
		return ""
	}
	return "session: " + strings.Join(parts, ", ")
}

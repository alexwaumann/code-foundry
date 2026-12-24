package command

import (
	"context"
	"reflect"
	"strconv"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
)

// thread.reseed: give a thread a fresh Claude session with a seed (a system prompt
// append, add-dirs, a prefix for its first message), the primitive behind the resident
// agent's epochs. An agent and daemon verb (NoPalette: the palette does not list it).
// Also the resident marks of thread.list and thread.get's session line.

// ReseedThreadParams is what Thread.Reseed takes.
type ReseedThreadParams struct {
	ID string
	// Appended to Claude's system prompt on every spawn of the thread from now on (after
	// the app's own line and a workspace's); at most 64 KiB, no NUL. Empty: none.
	SystemPromptAppend string
	// Absolute directories passed as --add-dir on every spawn from now on (missing ones
	// are skipped at spawn). Empty: none.
	AddDirs []string
	// Prepended, with a blank line, to the first message of the fresh session; at most
	// 256 KiB, no NUL. Empty: none.
	Prefix string
}

// ReseedThreadResult is what Thread.Reseed gives.
type ReseedThreadResult struct {
	// epoch is the new one; ReseedPending is set when the stop waits for the turn.
	Thread *v1.Thread
	// Claude was running and stopped at once for the reseed.
	Stopped bool
}

// ReseedBackend is what thread.reseed needs of internal/api's Thread.
type ReseedBackend interface {
	Reseed(context.Context, ReseedThreadParams) (*ReseedThreadResult, error)
}

func threadReseedCmd(b ThreadBackend, idArg ArgSpec) Command {
	return Command{
		Name:      "thread.reseed",
		JSON:      reflect.TypeFor[ThreadReseeded](),
		NoPalette: true,
		Title:     "Reseed Thread",
		Description: "Start a thread's next Claude session afresh (no resume) with a seed: a system prompt append and add-dirs " +
			"for every spawn from now on (what is not given is cleared) and a prefix for the new session's first message. " +
			"The items stay; the epoch goes up. A working thread stops when its turn ends; an idle one at once.",
		Category:     "Thread",
		NoKeybinding: true,
		Args: []ArgSpec{
			idArg,
			{Name: "system-prompt", Type: String, FileOrStdin: true, Description: "Appended to Claude's system prompt, at most 64 KiB" + FileInput},
			{Name: "add-dir", Type: String, Repeatable: true, Description: "A directory Claude may read (--add-dir), absolute or ~/…"},
			{Name: "prefix", Type: String, FileOrStdin: true, Description: "Put before the first message of the new session, at most 256 KiB" + FileInput},
		},
		When: hasThread,
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			var dirs []string
			for line := range strings.SplitSeq(a.String("add-dir"), "\n") {
				if line = strings.TrimSpace(line); line == "" {
					continue
				}
				d, err := ExpandPath(line)
				if err != nil {
					return Result{}, InvalidArg("add-dir", "%v", err)
				}
				dirs = append(dirs, d)
			}
			res, err := b.Reseed(ctx, ReseedThreadParams{
				ID: a.String("id"), SystemPromptAppend: a.String("system-prompt"), AddDirs: dirs, Prefix: a.String("prefix"),
			})
			if err != nil {
				return Result{}, err
			}
			s := res.Thread
			msg := "reseeded thread " + threadLabel(s) + " (epoch " + strconv.Itoa(int(s.GetEpoch())) + "); "
			switch {
			case res.Stopped: // reseed_pending stays set until the process is gone
				msg += "stopped Claude; the next message starts the new session"
			case s.GetReseedPending():
				msg += "Claude stops when its turn ends; the next message starts the new session"
			default:
				msg += "the next message starts the new session"
			}
			return Result{Message: msg, JSON: ThreadReseeded{Thread: publicrecord.Thread(s), Stopped: res.Stopped}}, nil
		},
	}
}

// residentMark is thread.list's mark of a resident thread: "resident ember"; "" for
// another.
func residentMark(s *v1.Thread) string {
	if s.GetKind() != v1.ThreadKind_THREAD_KIND_RESIDENT {
		return ""
	}
	return "resident " + s.GetResidentName()
}

// sessionLine is thread.get's line about the thread's session: its resident name, its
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

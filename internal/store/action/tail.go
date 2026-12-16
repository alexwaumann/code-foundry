package action

import (
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// outputInterval is how long after a run printed RunOutput is published, and so the least
// time between two of them for one run.
const outputInterval = 100 * time.Millisecond

// tailBuffer keeps the last limit bytes written to it. A background run's stdout and
// stderr both write here (exec copies each pipe on its own goroutine).
type tailBuffer struct {
	mu    sync.Mutex
	limit int
	buf   []byte
	total int64
	// printed is called outputInterval after a write, once for all the writes until then.
	printed func()
	pending bool
}

func newTailBuffer(limit int, printed func()) *tailBuffer {
	return &tailBuffer{limit: limit, printed: printed}
}

// Write implements io.Writer. It never fails.
func (t *tailBuffer) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.total += int64(len(p))
	if !t.pending && len(p) > 0 {
		t.pending = true
		time.AfterFunc(outputInterval, t.announce)
	}
	if len(p) >= t.limit {
		t.buf = append(t.buf[:0], p[len(p)-t.limit:]...)
		return len(p), nil
	}
	t.buf = append(t.buf, p...)
	if over := len(t.buf) - t.limit; over > 0 {
		n := copy(t.buf, t.buf[over:])
		t.buf = t.buf[:n]
	}
	return len(p), nil
}

// text returns what is kept as valid UTF-8 (a cut rune or binary output becomes
// U+FFFD) and whether earlier output was dropped.
func (t *tailBuffer) text() (string, bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	return strings.ToValidUTF8(string(t.buf), "�"), t.total > int64(len(t.buf))
}

func (t *tailBuffer) announce() {
	t.mu.Lock()
	t.pending = false
	t.mu.Unlock()
	t.printed()
}

// window returns at most o.Limit bytes of what is kept (all of it when 0): the newest, or
// those before o.Before. See Output for what it says about them.
func (t *tailBuffer) window(o OutputOptions) Output {
	t.mu.Lock()
	defer t.mu.Unlock()
	return outputWindow(t.buf, t.total, o)
}

// outputWindow is the part of kept, the last bytes of total, that o asks for. A cut falls on
// the start of a line, or without one in reach on that of a character.
func outputWindow(kept []byte, total int64, o OutputOptions) Output {
	first := total - int64(len(kept))
	end := total
	if o.Before > 0 {
		end = max(min(o.Before, total), first)
	}
	b := kept[:end-first]
	cut := first > 0
	if n := len(b) - o.Limit; o.Limit > 0 && n > 0 {
		cut = b[n-1] != '\n'
		b = b[n:]
	}
	if cut {
		b = b[lineStart(b):]
	}
	return Output{Text: strings.ToValidUTF8(string(b), "\uFFFD"), Start: end - int64(len(b)), End: end, First: first}
}

// lineStart is where the first whole line of b starts, or the first whole character when b has
// no line that starts in it.
func lineStart(b []byte) int {
	for i, c := range b {
		if c == '\n' && i+1 < len(b) {
			return i + 1
		}
	}
	for i := range min(len(b), utf8.UTFMax) {
		if utf8.RuneStart(b[i]) {
			return i
		}
	}
	return 0
}

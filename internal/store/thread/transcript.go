package thread

import (
	"encoding/json"
	"errors"
	"io"
	"os"

	"github.com/fsnotify/fsnotify"

	"github.com/alexwaumann/code-foundry/internal/claudestream"
)

// Transcript discovery and tailing.
//
// Claude writes a session's transcript to <claude dir>/projects/<slug>/<session
// id>.jsonl (slug: see projectSlug). The file only appears with the first message, so
// it is often created well after spawn. The thread store chooses the Claude session
// id itself (--session-id, or the id passed to --resume), so discovery waits for one
// known file instead of guessing among the newest files in a directory shared with
// other threads in the same worktree. /clear makes Claude switch to a new session id
// and file; that rotation is followed through Claude's per-process record
// sessions/<pid>.json (see pidSessionID).

const (
	tailReadChunk = 64 << 10
	maxLineBytes  = 8 << 20 // longer lines (huge attachments) are skipped
)

// tailer follows one Claude session's transcript file. Not safe for concurrent use;
// the runner goroutine owns it.
type tailer struct {
	paths ClaudePaths
	cwd   string

	id      string // Claude session id being followed
	fromEnd bool   // skip content that existed when the file was first opened
	path    string
	f       *os.File
	off     int64
	skipped int64 // bytes fromEnd skipped when the file was opened (backfill reads them)
	// moved: set_cwd relocated the file (relocated); the next poll opens it at its new
	// path and reads on from off, as the same file, not a discovery.
	moved bool
	lineSplitter

	// w wakes the runner when a followed file changes: the transcript once it is open,
	// and each open subagent run's file (usage_runs.go). Files only, never a directory:
	// on macOS fsnotify is kqueue, where watching a directory opens an fd for it and for
	// every entry in it (Claude's projects root has one folder per working directory
	// ever used, a project folder one transcript per conversation). A file not there yet
	// is found by the runner's tick or at turn end. nil if fsnotify is unavailable;
	// polling still works.
	w       *fsnotify.Watcher
	watched map[string]bool // paths added to w
}

func newTailer(paths ClaudePaths, cwd string) *tailer {
	t := &tailer{paths: paths, cwd: cwd, watched: map[string]bool{}}
	if w, err := fsnotify.NewWatcher(); err == nil {
		t.w = w
	}
	return t
}

// events is the fsnotify channel (nil when unavailable). Any event means "poll".
func (t *tailer) events() <-chan fsnotify.Event {
	if t.w == nil {
		return nil
	}
	return t.w.Events
}

func (t *tailer) errors() <-chan error {
	if t.w == nil {
		return nil
	}
	return t.w.Errors
}

// follow switches to Claude session id. fromEnd skips what is already in the file
// (resume: the history is not news).
func (t *tailer) follow(id string, fromEnd bool) {
	if id == t.id {
		return
	}
	t.closeFile()
	t.id, t.fromEnd = id, fromEnd
	t.path, t.off, t.skipped, t.lineSplitter = "", 0, 0, lineSplitter{}
}

// relocated follows the transcript to cwd after Claude moved it there (set_cwd's
// transcript_relocated): the open file may be the old copy, so the next poll opens the
// one under cwd and reads on from the same offset.
func (t *tailer) relocated(cwd string) {
	t.cwd = cwd
	if t.f == nil {
		return // not opened yet: the next poll finds it under cwd
	}
	if p, ok := t.paths.transcriptPath(cwd, t.id); ok && p == t.path {
		return
	}
	t.closeFile()
	t.moved = true
}

// closeFile stops reading the transcript and watching it. t.path stays (relocated
// compares it).
func (t *tailer) closeFile() {
	if t.f != nil {
		t.unwatch(t.path)
		_ = t.f.Close()
		t.f = nil
	}
}

// close closes the file and the watcher. It returns once fsnotify's reader has ended
// (Events closed): fsnotify's kqueue Close (v1.10.1) can close a watch's fd number a
// second time after it returned, when the reader is dropping the watch of a file just
// removed, and by then the number can be a file opened since (settings.Store.Close).
// Nothing else reads Events by now: the runner's loop has ended, or never ran.
func (t *tailer) close() {
	t.closeFile()
	if t.w != nil {
		_ = t.w.Close()
		for range t.w.Events { // drained until the reader ends
		}
	}
}

// poll opens the transcript if it has appeared and returns complete new lines.
// discovered is true on the call that first finds the file for the current id.
func (t *tailer) poll() (lines [][]byte, discovered bool) {
	if t.id == "" {
		return nil, false
	}
	if t.f == nil {
		p, ok := t.paths.transcriptPath(t.cwd, t.id)
		if !ok {
			return nil, false
		}
		f, err := os.Open(p)
		if err != nil {
			return nil, false
		}
		if t.moved {
			// The same transcript at its new path: read on where the old one stopped.
			t.moved = false
			t.f, t.path = f, p
			t.watch(p)
			lines, err := readAppended(t.f, &t.off, &t.lineSplitter, lines)
			if err != nil {
				t.closeFile()
			}
			return lines, false
		}
		t.f, t.path, discovered = f, p, true
		if t.fromEnd {
			if fi, err := f.Stat(); err == nil {
				t.off, t.skipped = fi.Size(), fi.Size()
			}
		}
	}
	t.watch(t.path) // a no-op once watched; re-arms a watch fsnotify dropped (forget)
	if fi, err := t.f.Stat(); err == nil && fi.Size() < t.off {
		t.off, t.lineSplitter = 0, lineSplitter{} // truncated or replaced
	}
	lines, err := readAppended(t.f, &t.off, &t.lineSplitter, lines)
	if err != nil {
		t.closeFile() // reopen on the next poll
	}
	return lines, discovered
}

// readAppended reads f from *off to its end, advancing *off, and appends the complete
// lines to lines. err is a read error other than EOF.
func readAppended(f *os.File, off *int64, sp *lineSplitter, lines [][]byte) ([][]byte, error) {
	buf := make([]byte, tailReadChunk)
	for {
		n, err := f.ReadAt(buf, *off)
		if n > 0 {
			*off += int64(n)
			lines = sp.split(lines, buf[:n])
		}
		if err != nil && !errors.Is(err, io.EOF) {
			return lines, err
		}
		if err != nil || n < len(buf) {
			return lines, nil
		}
	}
}

// lineSplitter cuts a transcript into its non-empty lines (claudestream.Splitter).
// Lines longer than maxLineBytes are skipped (huge attachments), never buffered whole.
type lineSplitter struct{ s claudestream.Splitter }

// split appends the complete non-empty lines in data to lines, each a copy.
func (t *lineSplitter) split(lines [][]byte, data []byte) [][]byte {
	t.s.Max = maxLineBytes
	return t.s.Split(lines, data)
}

// watch adds path, a file, to the watcher. Retried on later calls while it fails (the
// file is not there yet); a no-op once watched.
func (t *tailer) watch(path string) {
	if t.w == nil || t.watched[path] {
		return
	}
	if err := t.w.Add(path); err == nil {
		t.watched[path] = true
	}
}

// unwatch removes path from the watcher. The error is ignored: fsnotify drops the
// watch of a removed or renamed file itself.
func (t *tailer) unwatch(path string) {
	if t.w == nil || !t.watched[path] {
		return
	}
	_ = t.w.Remove(path)
	delete(t.watched, path)
}

// forget notes an event's effect on the watch list: kqueue drops a watched file that
// is removed or renamed, so it is no longer watched, and a file made again at that
// path is added again by the next watch of it.
func (t *tailer) forget(ev fsnotify.Event) {
	if ev.Has(fsnotify.Remove) || ev.Has(fsnotify.Rename) {
		delete(t.watched, ev.Name)
	}
}

// pidSessionID reads the current Claude session id of process pid from Claude's
// per-process record (sessions/<pid>.json). Empty if unavailable.
func pidSessionID(paths ClaudePaths, pid int) string {
	data, err := os.ReadFile(paths.pidFile(pid))
	if err != nil {
		return ""
	}
	var rec struct {
		PID       int    `json:"pid"`
		SessionID string `json:"sessionId"`
	}
	if json.Unmarshal(data, &rec) != nil || rec.PID != pid {
		return ""
	}
	return rec.SessionID
}

// scanLines streams the first limit bytes of the transcript at path (all of it when
// limit <= 0) and calls fn with each line in file order. Lines are split like the
// tailer splits them: over-long lines are skipped, never buffered whole. A last line
// without its newline (yet) is passed too. Reads the history the tailer skipped
// (backfill) and does full rescans.
func scanLines(path string, limit int64, fn func(line []byte)) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	var r io.Reader = f
	if limit > 0 {
		r = io.LimitReader(f, limit)
	}
	return claudestream.ReadLines(r, maxLineBytes, fn)
}

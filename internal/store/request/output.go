package request

import (
	"cmp"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/internal/textend"
)

// A thread is told the end of what a command printed, or of a terminal it read, and given a
// file with all of it, which it searches with its own tools rather than read whole
// (docs/PLUGIN-VIEWS.md section 4). A command's file is written as it prints (sink.go), so the
// thread can look at it before the end; a terminal's is what it keeps, its screen and scrollback.
//
// The files are <Options.Output>/<thread>/<request>.txt. Only the daemon writes that folder, and a
// sandboxed thread can only read it, so no link can stand in for a file that the daemon writes or
// removes. They go when the thread is archived or removed (DropAppAsks), and a thread keeps
// MaxOutput of them: the oldest go first.

// MaxOutput is how many bytes of those files a thread keeps.
const MaxOutput = 100 << 20

// maxOutput is MaxOutput, smaller in tests.
var maxOutput = MaxOutput

// keep writes text, whose end out is, for r's thread when out is not all of it, and returns
// the file's path: "" when there is none.
func (s *Store) keep(r Request, text string, out textend.End) string {
	if !out.Cut {
		return ""
	}
	file := s.outputFile(r)
	if file == "" {
		return ""
	}
	s.outMu.Lock()
	defer s.outMu.Unlock()
	if err := os.WriteFile(file, []byte(endOf(strings.TrimRight(text, " \t\r\n")+"\n", maxOutput)), 0o600); err != nil {
		s.opts.Log.Warn("write the output that a thread is told the end of", "request", r.ID, "err", err)
		return ""
	}
	s.trimOutputLocked(filepath.Dir(file), file)
	return file
}

// startSink starts the file of what r's command prints; nil when there is none.
func (s *Store) startSink(r Request) *sink {
	file := s.outputFile(r)
	if file == "" {
		return nil
	}
	s.outMu.Lock()
	defer s.outMu.Unlock()
	out, err := newSink(file)
	if err != nil {
		s.opts.Log.Warn("start the file of a command's output", "request", r.ID, "err", err)
		return nil
	}
	s.trimOutputLocked(filepath.Dir(file), file)
	return out
}

// endSink ends out, r's file, and returns how much was printed in all; ok is false when the
// file does not have all of it.
func (s *Store) endSink(r Request, out *sink) (lines, chars int, ok bool) {
	if out == nil {
		return 0, 0, false
	}
	lines, chars, ok = out.Close()
	s.outMu.Lock()
	defer s.outMu.Unlock()
	s.trimOutputLocked(filepath.Dir(out.path), out.path)
	return lines, chars, ok
}

// outputFile is the path of r's file in its thread's folder, which it makes; "" when there is
// none.
func (s *Store) outputFile(r Request) string {
	dir := s.outputDir(r.Thread)
	if dir == "" {
		return ""
	}
	s.outMu.Lock()
	defer s.outMu.Unlock()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		s.opts.Log.Warn("make a thread's folder of output", "thread", r.Thread, "err", err)
		return ""
	}
	if fi, err := os.Lstat(dir); err != nil || !fi.IsDir() {
		s.opts.Log.Warn("a thread's folder of output is not a folder", "thread", r.Thread, "dir", dir)
		return ""
	}
	return s.outputPath(r.Thread, r.ID)
}

// endOf is the end of text in at most max bytes, from the start of a line where there is one.
func endOf(text string, max int) string {
	if len(text) <= max {
		return text
	}
	text = text[len(text)-max:]
	if i := strings.IndexByte(text, '\n'); i >= 0 && i+1 < len(text) {
		return text[i+1:]
	}
	for len(text) > 0 && !utf8.RuneStart(text[0]) {
		text = text[1:]
	}
	return text
}

// trimOutputLocked removes the oldest files in dir but kept until they take MaxOutput at most.
// Callers hold s.outMu.
func (s *Store) trimOutputLocked(dir, kept string) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		s.opts.Log.Warn("list a thread's output", "dir", dir, "err", err)
		return
	}
	type file struct {
		path string
		info os.FileInfo
	}
	var files []file
	total := int64(0)
	for _, e := range entries {
		info, err := e.Info()
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		files = append(files, file{filepath.Join(dir, e.Name()), info})
		total += info.Size()
	}
	slices.SortFunc(files, func(a, b file) int {
		return cmp.Or(a.info.ModTime().Compare(b.info.ModTime()), strings.Compare(a.path, b.path))
	})
	for _, f := range files {
		if total <= int64(maxOutput) {
			return
		}
		if f.path == kept {
			continue
		}
		if err := os.Remove(f.path); err != nil && !os.IsNotExist(err) {
			s.opts.Log.Warn("remove a thread's old output", "file", f.path, "err", err)
			continue
		}
		total -= f.info.Size()
	}
}

// outputPath is where request id of thread has its file, "" for none.
func (s *Store) outputPath(thread, id string) string {
	dir := s.outputDir(thread)
	if dir == "" {
		return ""
	}
	return filepath.Join(dir, id+".txt")
}

// outputDir is thread's folder of output, "" without Options.Output or for an id that is not a
// plain name.
func (s *Store) outputDir(thread string) string {
	if s.opts.Output == "" || thread == "" || thread == "." || thread == ".." || filepath.Base(thread) != thread {
		return ""
	}
	return filepath.Join(s.opts.Output, thread)
}

// dropOutput removes thread's folder of output.
func (s *Store) dropOutput(thread string) {
	dir := s.outputDir(thread)
	if dir == "" {
		return
	}
	s.outMu.Lock()
	defer s.outMu.Unlock()
	if err := os.RemoveAll(dir); err != nil {
		s.opts.Log.Warn("remove a thread's output", "thread", thread, "err", err)
	}
}

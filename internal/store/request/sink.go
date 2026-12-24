package request

import (
	"bytes"
	"io"
	"os"
	"sync"
	"unicode/utf8"
)

// A command's output goes to its file as it prints (output.go), so that the file has all of it
// and not only what its terminal keeps, and the thread can look at it before the command ends.
// It is plain text: without the codes that colour it or move the cursor, and of a line that
// was written over (a carriage return), what is left of it.

// maxPending is how much output waits for the disk at most: past it the oldest goes, as the end
// is what is kept anyway.
const maxPending = 8 << 20

// maxLine bounds a line that has no end yet; past it, it is written as it is.
const maxLine = 4 << 20

// sink writes one command's output to its file. Write never waits on the disk, since it runs on
// the terminal's own goroutine.
type sink struct {
	path string
	mu   sync.Mutex
	// pending is output not written yet; closed says that no more comes.
	pending []byte
	closed  bool
	more    chan struct{}
	done    chan struct{}
	// Of what the writer wrote, for the wake: lines and characters in all, also those that the
	// file no longer has.
	lines, chars int
	failed       bool
}

// newSink makes path and starts writing to it; nil, with the error, when it cannot be made.
func newSink(path string) (*sink, error) {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_TRUNC|os.O_EXCL, 0o600)
	if err != nil {
		return nil, err
	}
	s := &sink{path: path, more: make(chan struct{}, 1), done: make(chan struct{})}
	go s.write(f)
	return s, nil
}

// Write takes output. It never blocks on the file.
func (s *sink) Write(p []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return
	}
	s.pending = append(s.pending, p...)
	if over := len(s.pending) - maxPending; over > 0 {
		s.pending = s.pending[over:]
	}
	select {
	case s.more <- struct{}{}:
	default:
	}
}

// Close writes what is left and returns how much was written in all.
func (s *sink) Close() (lines, chars int, ok bool) {
	s.mu.Lock()
	if !s.closed {
		s.closed = true
		close(s.more)
	}
	s.mu.Unlock()
	<-s.done
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.lines, s.chars, !s.failed
}

func (s *sink) write(f *os.File) {
	defer close(s.done)
	w := &plainWriter{f: f, path: s.path}
	for range s.more {
		s.flush(w)
	}
	s.flush(w)
	w.end()
	err := f.Close()
	s.mu.Lock()
	s.lines, s.chars, s.failed = w.lines, w.chars, w.err != nil || err != nil
	s.mu.Unlock()
}

func (s *sink) flush(w *plainWriter) {
	s.mu.Lock()
	p := s.pending
	s.pending = nil
	s.mu.Unlock()
	w.take(p)
}

// plainWriter turns a terminal's output into lines of text in its file.
type plainWriter struct {
	f    *os.File
	path string
	// state is where the last chunk stopped in an escape code.
	state escState
	// line is the line being printed, with the carriage returns in it.
	line []byte
	// size is the file's.
	size         int64
	lines, chars int
	err          error
}

type escState int

const (
	inText escState = iota
	afterEsc
	inCSI
	inString // OSC, DCS and the like, until BEL or ESC \
	inStringEsc
	inEscArgs
)

func (w *plainWriter) take(p []byte) {
	for _, b := range p {
		switch w.state {
		case afterEsc:
			switch {
			case b == '[':
				w.state = inCSI
			case b == ']' || b == 'P' || b == '_' || b == '^' || b == 'X':
				w.state = inString
			case b >= 0x20 && b <= 0x2f:
				w.state = inEscArgs
			default:
				w.state = inText
			}
		case inCSI:
			if b >= 0x40 && b <= 0x7e {
				w.state = inText
			}
		case inEscArgs:
			if b >= 0x30 && b <= 0x7e {
				w.state = inText
			}
		case inString:
			switch b {
			case 0x07:
				w.state = inText
			case 0x1b:
				w.state = inStringEsc
			}
		case inStringEsc:
			w.state = inString
			if b == '\\' {
				w.state = inText
			}
		default:
			w.text(b)
		}
	}
}

func (w *plainWriter) text(b byte) {
	switch {
	case b == 0x1b:
		w.state = afterEsc
	case b == '\n':
		w.endLine()
	case b == '\r', b == '\t', b >= 0x20 && b != 0x7f:
		w.line = append(w.line, b)
		if len(w.line) > maxLine {
			w.endLine()
		}
	}
}

// endLine writes the line as it is left: what is after its last carriage return, though a
// return just before the end (a terminal's \r\n) is no overwrite.
func (w *plainWriter) endLine() {
	line := bytes.TrimRight(w.line, "\r")
	if i := bytes.LastIndexByte(line, '\r'); i >= 0 {
		line = line[i+1:]
	}
	w.put(append(line, '\n'))
	w.line = w.line[:0]
	w.lines++
}

// end writes the last line, if it has no end.
func (w *plainWriter) end() {
	if len(bytes.TrimRight(w.line, "\r")) > 0 {
		w.endLine()
	}
}

func (w *plainWriter) put(p []byte) {
	w.chars += utf8.RuneCount(p) - 1 // not the line's end
	if w.err != nil {
		return
	}
	if w.size+int64(len(p)) > int64(maxOutput) {
		w.keepEnd()
	}
	n, err := w.f.Write(p)
	w.size += int64(n)
	if err != nil {
		w.err = err
	}
}

// keepEnd makes the file the last half of its limit, from a line's start, so that an endless
// output keeps its end.
func (w *plainWriter) keepEnd() {
	keep := int64(maxOutput / 2)
	r, err := os.Open(w.path)
	if err != nil {
		w.err = err
		return
	}
	defer func() { _ = r.Close() }()
	if _, err := r.Seek(max(w.size-keep, 0), io.SeekStart); err != nil {
		w.err = err
		return
	}
	tail, err := io.ReadAll(r)
	if err != nil {
		w.err = err
		return
	}
	if i := bytes.IndexByte(tail, '\n'); i >= 0 {
		tail = tail[i+1:]
	}
	if err := w.f.Truncate(0); err != nil {
		w.err = err
		return
	}
	if _, err := w.f.Seek(0, io.SeekStart); err != nil {
		w.err = err
		return
	}
	n, err := w.f.Write(tail)
	w.size = int64(n)
	if err != nil {
		w.err = err
	}
}

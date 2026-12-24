package request

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// What a terminal prints is written as the text that it shows: no colours or cursor moves,
// and of a line that was written over, what is left. A code split between two chunks is still
// a code.
func TestPlainOutput(t *testing.T) {
	for _, tc := range []struct{ name, in, want string }{
		{"lines", "one\r\ntwo\r\n", "one\ntwo\n"},
		{"colours", "\x1b[31;1merror\x1b[0m: no\r\n", "error: no\n"},
		{"a title", "\x1b]0;make: building\x07done\r\n\x1b]2;x\x1b\\ok\r\n", "done\nok\n"},
		{"a progress bar", "10%\r50%\r100%\r\n", "100%\n"},
		{"cursor moves", "a\x1b[2K\x1b[1Gb\x1b(Bc\r\n", "abc\n"},
		{"no end", "last", "last\n"},
		{"control characters", "a\x07b\x08c\x00d\r\n", "abcd\n"},
	} {
		for _, chunk := range []int{1, 3, 1 << 10} {
			dir := t.TempDir()
			s, err := newSink(filepath.Join(dir, "out.txt"))
			if err != nil {
				t.Fatal(err)
			}
			for in := tc.in; in != ""; {
				n := min(chunk, len(in))
				s.Write([]byte(in[:n]))
				in = in[n:]
			}
			lines, _, ok := s.Close()
			got, err := os.ReadFile(filepath.Join(dir, "out.txt"))
			if err != nil || !ok || string(got) != tc.want || lines != strings.Count(tc.want, "\n") {
				t.Errorf("%s, by %d: %q, %d lines (%v, %v), want %q", tc.name, chunk, got, lines, ok, err, tc.want)
			}
		}
	}
}

// Of an endless output the file keeps the end, from the start of a line, and counts all of it.
func TestEndlessOutput(t *testing.T) {
	old := maxOutput
	maxOutput = 1000
	t.Cleanup(func() { maxOutput = old })
	file := filepath.Join(t.TempDir(), "out.txt")
	s, err := newSink(file)
	if err != nil {
		t.Fatal(err)
	}
	for range 500 {
		s.Write([]byte("tick tock\r\n"))
	}
	s.Write([]byte("the end\r\n"))
	lines, chars, ok := s.Close()
	got, _ := os.ReadFile(file)
	if !ok || lines != 501 || chars != 500*9+7 || len(got) > 1000 || !strings.HasPrefix(string(got), "tick tock\n") || !strings.HasSuffix(string(got), "tick tock\nthe end\n") {
		t.Errorf("%d lines, %d characters (%v), the file is %d bytes: %.30q…%q", lines, chars, ok, len(got), got, got[max(len(got)-30, 0):])
	}
}

// A command's output goes to its file as it prints, which the thread is told of when it asks,
// and named in the wake with how much it printed in all.
func TestCommandOutputFile(t *testing.T) {
	e := newEnv(t)
	e.opts.Output = t.TempDir()
	r := e.ask(e.run("seq 1 100"))
	file := filepath.Join(e.opts.Output, "s-1", r.ID+".txt")
	if r.File != file {
		t.Errorf("the thread is told of %q, want %q", r.File, file)
	}
	e.answer(r.ID, thread.Decision{Allow: true})
	term := e.started(r.ID)
	var all strings.Builder
	for i := 1; i <= 100; i++ {
		all.WriteString(strings.Repeat("x", i%7) + "\x1b[32m" + "line\x1b[0m\r\n")
	}
	_ = e.terminals.Emit(term.ID, []byte(all.String()))
	_ = e.terminals.Exit(term.ID, 0)
	body := e.told(1).Body
	has(t, "the wake", body, "of 100,", "characters in all", "All of it is in "+file)
	got, err := os.ReadFile(file)
	if err != nil || strings.Count(string(got), "line\n") != 100 || strings.Contains(string(got), "\x1b") {
		t.Errorf("the file has %.80q (%v)", got, err)
	}
}

package main

import (
	"os"
	"testing"

	"github.com/creack/pty"
)

// /dev/null is a character device as a terminal is, but nobody answers there.
func TestIsTerminal(t *testing.T) {
	null, err := os.Open(os.DevNull)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = null.Close() }()
	ptmx, tty, err := pty.Open()
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _, _ = ptmx.Close(), tty.Close() }()
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _, _ = r.Close(), w.Close() }()
	for _, tt := range []struct {
		name  string
		files []*os.File
		want  bool
	}{
		{"a terminal", []*os.File{tty, tty}, true},
		{"stdin is /dev/null", []*os.File{null, tty}, false},
		{"stdin is a pipe", []*os.File{r, tty}, false},
		{"stderr is /dev/null", []*os.File{tty, null}, false},
	} {
		if got := areTerminals(tt.files...); got != tt.want {
			t.Errorf("%s: %v, want %v", tt.name, got, tt.want)
		}
	}
}

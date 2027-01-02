package fsx

import (
	"os"
	"path/filepath"
	"testing"
)

// The path comes back at whatever depth the caller's stack is. The kernel writes it where the
// buffer was when its address was taken, so a buffer on a stack that grew on the way into fcntl
// came back empty, and a write's real path lost its folder.
func TestOpenedPathAtEveryStackDepth(t *testing.T) {
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	f, err := os.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	for depth := range 300 {
		var got string
		done := make(chan error)
		// A goroutine starts on a small stack, which each level of deepen brings nearer to growing.
		go func() {
			var err error
			deepen(depth, func() { got, err = openedPath(f, dir) })
			done <- err
		}()
		if err := <-done; err != nil || got != dir {
			t.Fatalf("at depth %d: %q, %v; want %q", depth, got, err, dir)
		}
	}
}

// stackSink keeps deepen's frames from being optimised away.
var stackSink uint64

//go:noinline
func deepen(n int, at func()) {
	var pad [8]uint64
	pad[n%8] = uint64(n)
	if n == 0 {
		at()
	} else {
		deepen(n-1, at)
	}
	stackSink += pad[(n+1)%8]
}

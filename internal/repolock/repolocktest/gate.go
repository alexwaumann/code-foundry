package repolocktest

import (
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"syscall"
	"testing"
)

// Gate stops a shell script that git runs, such as a hook. The first run to reach script, a
// command to put into it, stays there until open; reached is closed once it is there. Later
// runs pass. The end of the test opens the gate too.
func Gate(t testing.TB) (script string, reached <-chan struct{}, open func()) {
	t.Helper()
	dir := t.TempDir()
	// The test has both ends of each pipe open all the time and sends a line through it. To
	// open, write nothing and close is not enough: on macOS a reader that is still opening the
	// pipe meanwhile can miss the end of file and waits for another writer.
	pipe := func(name string) (path string, f *os.File) {
		path = filepath.Join(dir, name)
		if err := syscall.Mkfifo(path, 0o600); err != nil {
			t.Fatal(err)
		}
		f, err := os.OpenFile(path, os.O_RDWR, 0)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { // whoever still reads gets a line
			_, _ = f.WriteString("\n")
			_ = f.Close()
		})
		return path, f
	}
	here, arrivals := pipe("here")
	goOn, opener := pipe("go-on")
	open = sync.OnceFunc(func() {
		if _, err := opener.WriteString("\n"); err != nil {
			t.Error(err)
		}
	})
	ch := make(chan struct{})
	go func() {
		_, _ = arrivals.Read(make([]byte, 1))
		close(ch)
	}()
	script = fmt.Sprintf("if mkdir %q 2>/dev/null; then { echo >%q; read -r _; } <%q; fi", filepath.Join(dir, "first"), here, goOn)
	return script, ch, open
}

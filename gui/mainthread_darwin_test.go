package main

import (
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"testing"
)

// AppKit and WebKit want the main thread with its run loop turning, and a test runs on another.
// A test that needs it runs this binary again, whose TestMain stays on the main thread (init) and
// calls the function that CF_MAIN_THREAD_TEST names in place of the tests.
func init() { runtime.LockOSThread() }

var onMainThread = map[string]func() error{}

func TestMain(m *testing.M) {
	if name := os.Getenv("CF_MAIN_THREAD_TEST"); name != "" {
		run, ok := onMainThread[name]
		if !ok {
			fmt.Fprintf(os.Stderr, "no main-thread test named %q\n", name)
			os.Exit(2)
		}
		if err := run(); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		os.Exit(0)
	}
	os.Exit(m.Run())
}

// runOnMainThread runs onMainThread[name] in a process of its own and fails t with what it said.
func runOnMainThread(t *testing.T, name string) {
	t.Helper()
	runOnMainThreadWith(t, name)
}

// runOnMainThreadWith is runOnMainThread with more arguments for that process: such as a user
// default in its argument domain (-AppleKeyboardUIMode 0), which changes that process alone and
// not the Mac's setting. The process runs no tests, so the flag package never reads them.
func runOnMainThreadWith(t *testing.T, name string, args ...string) {
	t.Helper()
	cmd := exec.Command(os.Args[0], append([]string{"-test.run=^$"}, args...)...)
	cmd.Env = append(os.Environ(), "CF_MAIN_THREAD_TEST="+name)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%s: %v\n%s", name, err, out)
	}
}

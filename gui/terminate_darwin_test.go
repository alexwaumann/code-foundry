package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestTerminateHookTakesWailssPlace(t *testing.T) {
	if err := installTerminate(&quitGate{}); err != nil {
		t.Fatalf("install: %v", err)
	}
	if !terminateInstalled() {
		t.Fatal("Wails's applicationShouldTerminate: is still in place")
	}
	// A second install keeps the first: the method it calls stays Wails's.
	if err := installTerminate(&quitGate{}); err != nil {
		t.Fatalf("second install: %v", err)
	}
}

// wailsSource is a file of the Wails module this build uses.
func wailsSource(t *testing.T, name string) string {
	t.Helper()
	out, err := exec.Command("go", "list", "-m", "-f", "{{.Dir}}", "github.com/wailsapp/wails/v3").Output()
	if err != nil {
		t.Fatalf("find the Wails module: %v", err)
	}
	b, err := os.ReadFile(filepath.Join(strings.TrimSpace(string(out)), "pkg", "application", name))
	if err != nil {
		t.Fatalf("read Wails's %s: %v", name, err)
	}
	return string(b)
}

// spaces collapses every run of white space to one space.
func spaces(s string) string { return strings.Join(strings.Fields(s), " ") }

// terminate_darwin.go holds a quit before Wails's applicationShouldTerminate: and calls it for
// a held quit's yes, which relies on what it does: ask ShouldQuit, run cleanup once, answer
// NSTerminateNow or NSTerminateCancel. A Wails upgrade that changes it stops here.
func TestWailsTerminateIsTheMethodTheHookWraps(t *testing.T) {
	src := spaces(wailsSource(t, "application_darwin_delegate.m"))
	want := spaces(`- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender {
    if( ! shouldQuitApplication() ) {
        return NSTerminateCancel;
    }
    if( !self.shuttingDown ) {
        self.shuttingDown = true;
        cleanup();
    }
    return NSTerminateNow;
}`)
	if !strings.Contains(src, want) {
		t.Fatal("Wails's applicationShouldTerminate: has changed (application_darwin_delegate.m). " +
			"terminate_darwin.go returns NSTerminateLater in its place and calls it for the reply's yes: " +
			"check that it still only asks ShouldQuit, cleans up once and answers Now or Cancel, then copy the new method here")
	}
}

// While AppKit holds a quit, the main thread turns in NSModalPanelRunLoopMode: a timer or a
// perform of the default mode waits until the hold ends, and so does the main dispatch queue
// when the quit came inside one of its blocks. The reply, and the window's way to the front
// for its question, go through Wails's Invoke, which schedules on the run loop's common modes.
func TestHeldQuitReachesTheMainThreadInTheCommonModes(t *testing.T) {
	invoke := spaces(wailsSource(t, "mainthread_darwin.go"))
	if !strings.Contains(invoke, "CFRunLoopPerformBlock(mainLoop, kCFRunLoopCommonModes,") {
		t.Fatal("Wails's dispatchOnMainThread (mainthread_darwin.go) no longer performs in kCFRunLoopCommonModes: " +
			"a held quit's reply (replyTerminate) and QuitFront's reveal would wait for the hold to end, which never comes")
	}
	for _, name := range []string{"terminate_darwin.go", "terminate_export_darwin.go", "quit.go"} {
		b, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		for _, way := range []string{
			"dispatch_get_main_queue", "dispatch_main_q", "dispatch_async", "dispatch_after", "dispatch_sync",
			"NSDefaultRunLoopMode", "kCFRunLoopDefaultMode", "scheduledTimerWithTimeInterval", "afterDelay:",
			"performSelectorOnMainThread",
		} {
			if strings.Contains(string(b), way) {
				t.Errorf("%s uses %s, which does not run while a quit is held: go through application.InvokeAsync "+
					"(the common modes) for the main thread, and a Go timer for a wait", name, way)
			}
		}
	}
}

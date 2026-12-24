package command_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

// TestThreadArchiveHiddenChildren is thread.archive's confirm matrix with the hidden
// threads the daemon archives along (ThreadFilter.archive_cascade_of).
func TestThreadArchiveHiddenChildren(t *testing.T) {
	connected := v1.ThreadState_THREAD_STATE_CONNECTED
	kid := func(id string, st v1.ThreadState, status v1.ThreadStatus, reason string) *v1.Thread {
		return &v1.Thread{Id: id, CreatedBy: "s5", State: st, Status: status, StatusReason: reason}
	}
	busyKid := kid("k1", connected, v1.ThreadStatus_THREAD_STATUS_BUSY, "working")
	startingKid := kid("k2", v1.ThreadState_THREAD_STATE_STARTING, v1.ThreadStatus_THREAD_STATUS_UNSPECIFIED, "")
	askingKid := kid("k3", connected, v1.ThreadStatus_THREAD_STATUS_NEEDS_ATTENTION, "permission: Bash ls")
	questionKid := kid("k4", connected, v1.ThreadStatus_THREAD_STATUS_NEEDS_ATTENTION, "question: Which?")
	idleKid := kid("k5", connected, v1.ThreadStatus_THREAD_STATUS_IDLE, "at prompt")
	finishedKid := kid("k6", connected, v1.ThreadStatus_THREAD_STATUS_NEEDS_ATTENTION, "finished")
	bgKid := &v1.Thread{Id: "k7", CreatedBy: "s5", State: connected, Status: v1.ThreadStatus_THREAD_STATUS_IDLE, BackgroundShellsRunning: 1}
	stoppedKid := kid("k8", v1.ThreadState_THREAD_STATE_DISCONNECTED, v1.ThreadStatus_THREAD_STATUS_ERROR, "interrupted")
	idleRoot := &v1.Thread{Name: "lead", State: connected, Status: v1.ThreadStatus_THREAD_STATUS_IDLE, StatusReason: "at prompt"}
	busyRoot := &v1.Thread{Name: "lead", State: connected, Status: v1.ThreadStatus_THREAD_STATUS_BUSY}
	const keep1 = "To keep its work, fork it first (Fork Thread)."
	const keepN = "To keep the work of one, fork it first (Fork Thread)."

	tests := []struct {
		name    string
		args    map[string]string
		current *v1.Thread
		others  []*v1.Thread // for ids
		cascade map[string][]*v1.Thread
		wantAsk string // "" when it runs without asking
	}{
		{name: "nothing live: no question", current: idleRoot,
			cascade: map[string][]*v1.Thread{"s5": {idleKid, finishedKid, stoppedKid}}},
		{name: "no hidden children: no question", current: idleRoot},
		// Background work of a hidden child does not ask: only a turn or a prompt does.
		{name: "a child's background shell: no question", current: idleRoot, cascade: map[string][]*v1.Thread{"s5": {bgKid}}},
		{name: "one working child", current: idleRoot, cascade: map[string][]*v1.Thread{"s5": {idleKid, busyKid}},
			wantAsk: "Archive thread lead? 1 hidden child thread is still working; archiving ends its turn and archives it too. " + keep1},
		{name: "starting, asking and answering children count", current: idleRoot,
			cascade: map[string][]*v1.Thread{"s5": {busyKid, startingKid, askingKid, questionKid, idleKid}},
			wantAsk: "Archive thread lead? 4 hidden child threads are still working; archiving ends their turns and archives them too. " + keepN},
		{name: "the root mid-turn and working children: one question", current: busyRoot,
			cascade: map[string][]*v1.Thread{"s5": {busyKid, askingKid}},
			wantAsk: "Archive thread lead? Claude is still working; archiving ends the turn. " +
				"2 hidden child threads are still working; archiving ends their turns and archives them too. " + keepN},
		{name: "the root mid-turn alone: as before", current: busyRoot, cascade: map[string][]*v1.Thread{"s5": {idleKid}},
			wantAsk: "Archive thread lead? Claude is still working; archiving ends the turn."},
		{name: "unarchiving never asks", args: map[string]string{"thread": "s5", "archived": "false"}, current: idleRoot,
			cascade: map[string][]*v1.Thread{"s5": {busyKid}}},
		{name: "ids: a working child of one asks", args: map[string]string{"thread": "s5,s6"},
			others:  []*v1.Thread{{Id: "s5", Name: "lead", State: connected}, {Id: "s6", State: connected}},
			cascade: map[string][]*v1.Thread{"s6": {busyKid}},
			wantAsk: "Archive 2 threads? 1 hidden child thread is still working; archiving ends its turn and archives it too. " + keep1},
		{name: "ids: a child listed itself is counted as a listed thread", args: map[string]string{"thread": "s5,k1"},
			others:  []*v1.Thread{{Id: "s5", State: connected}, busyKid},
			cascade: map[string][]*v1.Thread{"s5": {busyKid}},
			wantAsk: "Archive 2 threads? 1 of them is busy: k1 (Claude is still working). Archiving ends its turn or stops its background work."},
		{name: "ids: one id is the single-thread question", args: map[string]string{"thread": "s5"},
			others:  []*v1.Thread{{Id: "s5", Name: "lead", State: connected}},
			cascade: map[string][]*v1.Thread{"s5": {busyKid}},
			wantAsk: "Archive thread lead? 1 hidden child thread is still working; archiving ends its turn and archives it too. " + keep1},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, b, _ := newLifecycleRegistry(t)
			b.Current, b.Others, b.Cascade = tt.current, tt.others, tt.cascade
			args := tt.args
			if args == nil {
				args = map[string]string{"thread": "s5", "archived": "true"}
			}
			_, err := reg.Invoke(context.Background(), command.Context{}, "thread.archive", args)
			var ce *command.ConfirmError
			switch {
			case tt.wantAsk == "" && err != nil:
				t.Fatalf("err = %v, want it to run", err)
			case tt.wantAsk != "" && (!errors.As(err, &ce) || ce.Message != tt.wantAsk):
				t.Fatalf("err = %v,\nwant the confirmation %q", err, tt.wantAsk)
			}
			archived := slices.ContainsFunc(b.Requests(), func(m any) bool { _, ok := m.(commandtest.ArchiveThread); return ok })
			if archived != (tt.wantAsk == "") {
				t.Errorf("archive requested = %v, want %v", archived, tt.wantAsk == "")
			}
			// The command archives the root (or the ids) only: the daemon cascades.
			for _, m := range b.Requests() {
				if r, ok := m.(commandtest.ArchiveThread); ok && strings.HasPrefix(r.ID, "k") && !strings.Contains(args["thread"], r.ID) {
					t.Errorf("the command archived the hidden child %s itself", r.ID)
				}
			}
		})
	}
}

// TestThreadRemoveHiddenChildren: thread.remove names the hidden threads below the
// removed threads that go with them (the daemon removes them too, like an archive), idle
// ones included, with how many are still working; a listed child is not counted twice.
func TestThreadRemoveHiddenChildren(t *testing.T) {
	connected := v1.ThreadState_THREAD_STATE_CONNECTED
	busy := v1.ThreadStatus_THREAD_STATUS_BUSY
	busyKid := &v1.Thread{Id: "k1", CreatedBy: "s5", State: connected, Status: busy}
	askingKid := &v1.Thread{Id: "k2", CreatedBy: "s5", State: connected, Status: v1.ThreadStatus_THREAD_STATUS_NEEDS_ATTENTION, StatusReason: "permission: Bash ls"}
	idleKid := &v1.Thread{Id: "k3", CreatedBy: "s5", State: connected, Status: v1.ThreadStatus_THREAD_STATUS_IDLE}
	busyGrand := &v1.Thread{Id: "g1", CreatedBy: "k3", State: connected, Status: busy}
	const plain = "Remove thread s5? Claude stops if it runs; the thread is deleted with its conversation and terminals."
	const keep1 = "To keep its work, fork it first (Fork Thread)."
	const keepN = "To keep the work of one, fork it first (Fork Thread)."
	tests := []struct {
		name    string
		args    map[string]string
		cascade map[string][]*v1.Thread
		wantAsk string
	}{
		{name: "no hidden children", wantAsk: plain},
		{name: "one idle child", cascade: map[string][]*v1.Thread{"s5": {idleKid}},
			wantAsk: plain + " 1 hidden child thread below it is removed too. " + keep1},
		{name: "idle child and a working grandchild", cascade: map[string][]*v1.Thread{"s5": {idleKid, busyGrand}},
			wantAsk: plain + " 2 hidden child threads below it are (1 still working) removed too. " + keepN},
		{name: "one working child", cascade: map[string][]*v1.Thread{"s5": {busyKid}},
			wantAsk: plain + " 1 hidden child thread below it is still working, and is removed too. " + keep1},
		{name: "two working children", cascade: map[string][]*v1.Thread{"s5": {busyKid, askingKid}},
			wantAsk: plain + " 2 hidden child threads below it are still working, and are removed too. " + keepN},
		{name: "ids: a listed child is not counted", args: map[string]string{"thread": "s5,k1"},
			cascade: map[string][]*v1.Thread{"s5": {busyKid, askingKid}},
			wantAsk: "Remove 2 threads? Claude stops in each that runs; they are deleted with their conversations and terminals: s5, k1. " +
				"1 hidden child thread below it is still working, and is removed too. " + keep1},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, b, _ := newLifecycleRegistry(t)
			b.Cascade = tt.cascade
			args := tt.args
			if args == nil {
				args = map[string]string{"thread": "s5"}
			}
			_, err := reg.Invoke(context.Background(), command.Context{}, "thread.remove", args)
			var ce *command.ConfirmError
			if !errors.As(err, &ce) || ce.Message != tt.wantAsk {
				t.Fatalf("err = %v,\nwant the confirmation %q", err, tt.wantAsk)
			}
		})
	}
}

// thread.remove names the files that go with the threads it removes, the hidden children's too, and
// says of pages that what the user saved in them goes as well.
func TestThreadRemoveDeletesFiles(t *testing.T) {
	plain := func(id string) string {
		return "Remove thread " + id + "? Claude stops if it runs; the thread is deleted with its conversation and terminals."
	}
	kid := map[string][]*v1.Thread{"s7": {{Id: "k1", CreatedBy: "s7"}}}
	tests := []struct {
		name     string
		args     map[string]string
		cascade  map[string][]*v1.Thread
		files    []string
		wantAsk  string
		wantGone string
	}{
		{name: "none", args: map[string]string{"thread": "s7"}, wantAsk: plain("s7"), wantGone: "s7"},
		{name: "one page", args: map[string]string{"thread": "s5"}, files: []string{"/p/notes.html"},
			wantAsk: plain("s5") + " The page notes.html is deleted too, with anything saved in it.", wantGone: "s5"},
		{name: "one document", args: map[string]string{"thread": "s5"}, files: []string{"/p/plan.md"},
			wantAsk: plain("s5") + " The document plan.md is deleted too.", wantGone: "s5"},
		{name: "several pages", args: map[string]string{"thread": "s5"}, files: []string{"/p/board.html", "/p/sub/todo.HTM"},
			wantAsk: plain("s5") + " 2 pages are deleted too, with anything saved in them: board.html, todo.HTM.", wantGone: "s5"},
		{name: "several images", args: map[string]string{"thread": "s5"}, files: []string{"/p/a.png", "/p/b.png"},
			wantAsk: plain("s5") + " 2 images are deleted too: a.png, b.png.", wantGone: "s5"},
		{name: "of several kinds", args: map[string]string{"thread": "s5"}, files: []string{"/p/a.md", "/p/b.md", "/p/c.html", "/p/d.md"},
			wantAsk: plain("s5") + " 4 files are deleted too, with anything saved in them: a.md, b.md, c.html, d.md.", wantGone: "s5"},
		{name: "a hidden child's", args: map[string]string{"thread": "s7"}, cascade: kid, files: []string{"/p/report.html"},
			wantAsk: plain("s7") + " The page report.html is deleted too, with anything saved in it." +
				" 1 hidden child thread below it is removed too. To keep its work, fork it first (Fork Thread).", wantGone: "s7 k1"},
		{name: "several threads", args: map[string]string{"thread": "s5,s6"}, files: []string{"/p/a.html"},
			wantAsk: "Remove 2 threads? Claude stops in each that runs; they are deleted with their conversations and terminals: s5, s6." +
				" The page a.html is deleted too, with anything saved in it.", wantGone: "s5 s6"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg := command.NewRegistry()
			b := &commandtest.Thread{Cascade: tt.cascade}
			gone := ""
			deletedWith := func(threads []string) []string {
				gone = strings.Join(threads, " ")
				return tt.files
			}
			if err := command.RegisterThreadLifecycle(reg, b, &commandtest.Emitter{Delivered: 1, OpenWindows: 1}, command.WithDeletedFiles(deletedWith)); err != nil {
				t.Fatal(err)
			}
			_, err := reg.Invoke(context.Background(), command.Context{}, "thread.remove", tt.args)
			var ce *command.ConfirmError
			if !errors.As(err, &ce) || ce.Message != tt.wantAsk {
				t.Fatalf("err = %v,\nwant the confirmation %q", err, tt.wantAsk)
			}
			if gone != tt.wantGone {
				t.Errorf("asked for the files of %q, want %q", gone, tt.wantGone)
			}
		})
	}
}

package command_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"google.golang.org/protobuf/proto"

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
		{name: "unarchiving never asks", args: map[string]string{"id": "s5", "archived": "false"}, current: idleRoot,
			cascade: map[string][]*v1.Thread{"s5": {busyKid}}},
		{name: "ids: a working child of one asks", args: map[string]string{"ids": "s5,s6"},
			others:  []*v1.Thread{{Id: "s5", Name: "lead", State: connected}, {Id: "s6", State: connected}},
			cascade: map[string][]*v1.Thread{"s6": {busyKid}},
			wantAsk: "Archive 2 threads? 1 hidden child thread is still working; archiving ends its turn and archives it too. " + keep1},
		{name: "ids: a child listed itself is counted as a listed thread", args: map[string]string{"ids": "s5,k1"},
			others:  []*v1.Thread{{Id: "s5", State: connected}, busyKid},
			cascade: map[string][]*v1.Thread{"s5": {busyKid}},
			wantAsk: "Archive 2 threads? 1 of them is busy: k1 (Claude is still working). Archiving ends its turn or stops its background work."},
		{name: "ids: one id is the single-thread question", args: map[string]string{"ids": "s5"},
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
				args = map[string]string{"id": "s5", "archived": "true"}
			}
			_, err := reg.Invoke(context.Background(), command.Context{}, "thread.archive", args)
			var ce *command.ConfirmError
			switch {
			case tt.wantAsk == "" && err != nil:
				t.Fatalf("err = %v, want it to run", err)
			case tt.wantAsk != "" && (!errors.As(err, &ce) || ce.Message != tt.wantAsk):
				t.Fatalf("err = %v,\nwant the confirmation %q", err, tt.wantAsk)
			}
			archived := slices.ContainsFunc(b.Requests(), func(m proto.Message) bool { _, ok := m.(*v1.ArchiveThreadRequest); return ok })
			if archived != (tt.wantAsk == "") {
				t.Errorf("archive requested = %v, want %v", archived, tt.wantAsk == "")
			}
			// The command archives the root (or the ids) only: the daemon cascades.
			for _, m := range b.Requests() {
				if r, ok := m.(*v1.ArchiveThreadRequest); ok && strings.HasPrefix(r.GetId(), "k") && !strings.Contains(args["ids"], r.GetId()) {
					t.Errorf("the command archived the hidden child %s itself", r.GetId())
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
		{name: "ids: a listed child is not counted", args: map[string]string{"ids": "s5,k1"},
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
				args = map[string]string{"id": "s5"}
			}
			_, err := reg.Invoke(context.Background(), command.Context{}, "thread.remove", args)
			var ce *command.ConfirmError
			if !errors.As(err, &ce) || ce.Message != tt.wantAsk {
				t.Fatalf("err = %v,\nwant the confirmation %q", err, tt.wantAsk)
			}
		})
	}
}

// TestThreadRemovePages: thread.remove names the pages in the pages directories of the threads
// it removes, the hidden children's too, since they go with what the user saved in them; a
// thread without pages says nothing of them.
func TestThreadRemovePages(t *testing.T) {
	root := t.TempDir()
	for _, f := range []string{"s5/notes.html", "s6/sub/todo.HTM", "s6/board.html", "s6/data.json", "k1/report.html", "s8/data.json"} {
		p := filepath.Join(root, f)
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	plain := func(id string) string {
		return "Remove thread " + id + "? Claude stops if it runs; the thread is deleted with its conversation and terminals."
	}
	tests := []struct {
		name    string
		args    map[string]string
		cascade map[string][]*v1.Thread
		wantAsk string
	}{
		{name: "one page", args: map[string]string{"id": "s5"},
			wantAsk: plain("s5") + " The page notes.html is deleted too, with anything saved in it."},
		{name: "several, other files aside", args: map[string]string{"id": "s6"},
			wantAsk: plain("s6") + " 2 pages are deleted too, with anything saved in them: board.html, todo.HTM."},
		{name: "no pages directory", args: map[string]string{"id": "s7"}, wantAsk: plain("s7")},
		{name: "no page in it", args: map[string]string{"id": "s8"}, wantAsk: plain("s8")},
		{name: "a hidden child's", args: map[string]string{"id": "s7"}, cascade: map[string][]*v1.Thread{"s7": {{Id: "k1", CreatedBy: "s7"}}},
			wantAsk: plain("s7") + " The page report.html is deleted too, with anything saved in it." +
				" 1 hidden child thread below it is removed too. To keep its work, fork it first (Fork Thread)."},
		{name: "several threads", args: map[string]string{"ids": "s5,s6,s7"},
			wantAsk: "Remove 3 threads? Claude stops in each that runs; they are deleted with their conversations and terminals: s5, s6, s7." +
				" 3 pages are deleted too, with anything saved in them: notes.html, board.html, todo.HTM."},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg := command.NewRegistry()
			b := &commandtest.Thread{Cascade: tt.cascade}
			if err := command.RegisterThreadLifecycle(reg, b, &commandtest.Emitter{Delivered: 1, OpenWindows: 1}, command.WithPagesRoot(root)); err != nil {
				t.Fatal(err)
			}
			_, err := reg.Invoke(context.Background(), command.Context{}, "thread.remove", tt.args)
			var ce *command.ConfirmError
			if !errors.As(err, &ce) || ce.Message != tt.wantAsk {
				t.Fatalf("err = %v,\nwant the confirmation %q", err, tt.wantAsk)
			}
		})
	}
}

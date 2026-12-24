package command_test

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/pageop/pageoptest"
	"github.com/alexwaumann/code-foundry/internal/store/memory"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// memoryT0 is the memory stores' clock in these tests: every add is at it, so entries
// are a millisecond apart (the store keeps them in order).
var memoryT0 = time.Date(2026, 10, 22, 14, 3, 11, 0, time.UTC)

func newMemoryStore(t *testing.T, log *slog.Logger) *memory.Store {
	t.Helper()
	return memory.New(memory.Options{Dir: filepath.Join(t.TempDir(), "memory"), Log: log, Now: func() time.Time { return memoryT0 }})
}

func newMemoryRegistry(t *testing.T) (*command.Registry, *memory.Store) {
	t.Helper()
	s := newMemoryStore(t, slog.New(slog.DiscardHandler))
	r := command.NewRegistry()
	if err := command.RegisterMemory(r, command.MemoryDeps{Memory: s}); err != nil {
		t.Fatal(err)
	}
	// memory.list prints the read of that name, over the same store as the daemon reads it.
	d := pageoptest.Deps()
	d.Memory = s
	r.SetData(pageData(t, d))
	return r, s
}

func TestMemoryCommands(t *testing.T) {
	r, s := newMemoryRegistry(t)
	ctx := context.Background()
	// Steps run in order against one memory.
	for _, tt := range []struct {
		name     string
		cmd      string
		args     map[string]string
		yes      bool
		wantMsg  string
		wantErr  func(error) bool
		errHas   string
		wantJSON string
	}{
		{name: "show empty", cmd: "memory.list", wantMsg: "No preferences remembered"},
		{name: "add", cmd: "memory.add", args: map[string]string{"text": "  Always open PRs as drafts "},
			wantMsg:  `Remembered: "Always open PRs as drafts". New threads will follow it; threads already open get it on their next message after a restart.`,
			wantJSON: `{"entry":{"id":"always-open-prs-as-drafts","index":1,"text":"Always open PRs as drafts","file":"always-open-prs-as-drafts.md","createdAt":"2026-10-22T14:03:11Z","injected":true},"added":true}`},
		{name: "add another", cmd: "memory.add", args: map[string]string{"text": "Draft commit messages before committing"},
			wantMsg: `Remembered: "Draft commit messages before committing". New threads`},
		{name: "add a third", cmd: "memory.add", args: map[string]string{"text": "Never open the side panel on your own"},
			wantMsg: `Remembered: "Never open the side panel on your own"`},
		{name: "duplicate is a no-op", cmd: "memory.add", args: map[string]string{"text": "always open PRs as drafts"},
			wantMsg:  `Already remembered: "Always open PRs as drafts" (nothing changed).`,
			wantJSON: `{"entry":{"id":"always-open-prs-as-drafts","index":1,"text":"Always open PRs as drafts","file":"always-open-prs-as-drafts.md","createdAt":"2026-10-22T14:03:11Z","injected":true},"added":false}`},
		{name: "empty", cmd: "memory.add", args: map[string]string{"text": "   "},
			wantErr: func(err error) bool { return errors.Is(err, command.ErrInvalidArgs) }, errHas: "an empty entry"},
		{name: "multi-line", cmd: "memory.add", args: map[string]string{"text": "one\ntwo"},
			wantErr: func(err error) bool { return errors.Is(err, command.ErrInvalidArgs) }, errHas: "one line"},
		{name: "missing text", cmd: "memory.add",
			wantErr: func(err error) bool { return errors.Is(err, command.ErrInvalidArgs) }},
		{name: "show", cmd: "memory.list",
			wantMsg: "1. Always open PRs as drafts\n2. Draft commit messages before committing\n3. Never open the side panel on your own"},
		{name: "remove needs entry or id", cmd: "memory.remove",
			wantErr: func(err error) bool { return errors.Is(err, command.ErrInvalidArgs) }, errHas: "give an entry's number, its text, --id, or --all"},
		{name: "remove takes an entry or all", cmd: "memory.remove", args: map[string]string{"entry": "1", "all": "true"},
			wantErr: func(err error) bool { return errors.Is(err, command.ErrInvalidArgs) }, errHas: "one of them"},
		{name: "remove takes not both", cmd: "memory.remove", args: map[string]string{"entry": "1", "id": "x"},
			wantErr: func(err error) bool { return errors.Is(err, command.ErrInvalidArgs) }, errHas: "not both"},
		{name: "remove by an id that is gone", cmd: "memory.remove", args: map[string]string{"id": "use-tabs"},
			wantErr: func(err error) bool { return connect.CodeOf(err) == connect.CodeNotFound }, errHas: "there is no entry use-tabs now"},
		{name: "remove by id", cmd: "memory.remove", args: map[string]string{"id": "draft-commit-messages-before-committing"},
			wantMsg: `Forgot: "Draft commit messages before committing".`},
		{name: "add it back", cmd: "memory.add", args: map[string]string{"text": "Draft commit messages before committing"},
			wantMsg: `Remembered: "Draft commit messages before committing"`},
		{name: "no letter or digit", cmd: "memory.add", args: map[string]string{"text": "* ---"},
			wantErr: func(err error) bool { return errors.Is(err, command.ErrInvalidArgs) }, errHas: memory.NoLetter},
		{name: "ambiguous substring", cmd: "memory.remove", args: map[string]string{"entry": "draft"},
			wantErr: func(err error) bool { return errors.Is(err, command.ErrInvalidArgs) },
			errHas:  "\"draft\" is in 2 entries; give the number of one:\n  1. Always open PRs as drafts\n  3. Draft commit messages"},
		{name: "no match", cmd: "memory.remove", args: map[string]string{"entry": "rebase"},
			wantErr: func(err error) bool { return connect.CodeOf(err) == connect.CodeNotFound }, errHas: `no entry contains "rebase"`},
		{name: "index out of range", cmd: "memory.remove", args: map[string]string{"entry": "9"},
			wantErr: func(err error) bool { return errors.Is(err, command.ErrInvalidArgs) }, errHas: "there is no entry 9: the entries are 1 to 3"},
		{name: "remove by id as the entry", cmd: "memory.remove", args: map[string]string{"entry": "always-open-prs-as-drafts"},
			wantMsg: `Forgot: "Always open PRs as drafts".`},
		{name: "add it again", cmd: "memory.add", args: map[string]string{"text": "Always open PRs as drafts"},
			wantMsg: `Remembered: "Always open PRs as drafts"`},
		{name: "remove by unique substring", cmd: "memory.remove", args: map[string]string{"entry": "side panel"},
			wantMsg:  `Forgot: "Never open the side panel on your own".`,
			wantJSON: `{"items":[{"id":"never-open-the-side-panel-on-your-own","index":1,"text":"Never open the side panel on your own","file":"never-open-the-side-panel-on-your-own.md","createdAt":"2026-10-22T14:03:11.002Z","injected":true}]}`},
		{name: "remove by index", cmd: "memory.remove", args: map[string]string{"entry": "1"},
			wantMsg: `Forgot: "Draft commit messages before committing".`},
		{name: "all needs confirmation", cmd: "memory.remove", args: map[string]string{"all": "true"},
			wantErr: func(err error) bool { return errors.As(err, new(*command.ConfirmError)) }, errHas: "Forget every remembered preference?"},
		{name: "all", cmd: "memory.remove", args: map[string]string{"all": "true"}, yes: true,
			wantMsg: "Forgot 1 preference.", wantJSON: `{"items":[{"id":"always-open-prs-as-drafts","index":1,"text":"Always open PRs as drafts","file":"always-open-prs-as-drafts.md","createdAt":"2026-10-22T14:03:11.004Z","injected":true}]}`},
		{name: "all of none", cmd: "memory.remove", args: map[string]string{"all": "true"}, yes: true, wantMsg: "No preferences to forget.", wantJSON: `{"items":[]}`},
	} {
		t.Run(tt.name, func(t *testing.T) {
			res, err := r.Invoke(ctx, command.Context{}, tt.cmd, tt.args, command.Confirmed(tt.yes))
			if tt.wantErr != nil {
				if err == nil || !tt.wantErr(err) {
					t.Fatalf("err = %v (%T)", err, err)
				}
				if !strings.Contains(err.Error(), tt.errHas) {
					t.Errorf("err = %q, want containing %q", err, tt.errHas)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if !strings.Contains(res.Message, tt.wantMsg) {
				t.Errorf("message = %q, want containing %q", res.Message, tt.wantMsg)
			}
			if got, err := res.EncodeJSON(); tt.wantJSON != "" && (err != nil || got != tt.wantJSON) {
				t.Errorf("JSON = %s, %v, want %s", got, err, tt.wantJSON)
			}
		})
	}
	if des, err := os.ReadDir(s.Dir()); err != nil || len(des) != 1 || des[0].Name() != memory.IndexFile {
		t.Errorf("memory directory after clear: %v, %v", des, err)
	}
}

// The caps refuse as the command's own failure (FailedPrecondition with CommandFailed
// over the wire: exit 1, no usage hint) and name the cap.
func TestMemoryAddCap(t *testing.T) {
	r, _ := newMemoryRegistry(t)
	for i := range memory.MaxEntries {
		if _, err := r.Invoke(context.Background(), command.Context{}, "memory.add", map[string]string{"text": fmt.Sprintf("preference %d", i)}); err != nil {
			t.Fatal(err)
		}
	}
	_, err := r.Invoke(context.Background(), command.Context{}, "memory.add", map[string]string{"text": "one too many"})
	if !command.IsFailed(err) || errors.Is(err, command.ErrInvalidArgs) || !strings.Contains(err.Error(), "at most 40 entries") {
		t.Errorf("41st add = %v", err)
	}
}

// memory list marks an entry threads do not get.
func TestMemoryShowMarksLeftOut(t *testing.T) {
	r, s := newMemoryRegistry(t)
	if _, err := s.Add("Use tabs", memory.Origin{}); err != nil {
		t.Fatal(err)
	}
	long := strings.Repeat("word ", 140) // 699 characters
	if err := os.WriteFile(filepath.Join(s.Dir(), "long.md"), []byte(long+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	res, err := r.Invoke(context.Background(), command.Context{}, "memory.list", nil)
	if err != nil {
		t.Fatal(err)
	}
	if want := "\n2. " + strings.TrimSpace(long) + " [not given to threads: longer than 500 characters; remove it and say it shorter]"; !strings.HasSuffix(res.Message, want) {
		t.Errorf("message = %q", res.Message)
	}
}

func TestMemoryCommandsWithoutStore(t *testing.T) {
	r := command.NewRegistry()
	if err := command.RegisterMemory(r, command.MemoryDeps{}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.Invoke(context.Background(), command.Context{}, "memory.add", map[string]string{"text": "x"}); connect.CodeOf(err) != connect.CodeUnimplemented {
		t.Errorf("add without a store = %v", err)
	}
}

// memory.list reads once, and its text and --json are that answer; a folder that
// could not be read is the command's failure.
func TestMemoryShowReadsOnce(t *testing.T) {
	r := command.NewRegistry()
	if err := command.RegisterMemory(r, command.MemoryDeps{}); err != nil {
		t.Fatal(err)
	}
	data := changingData(r, "memory.list", func(n int) any {
		return pageapi.AppMemory{Items: []pageapi.MemoryEntry{{ID: "a", Index: 1, Text: fmt.Sprintf("answer %d", n), LeftOut: "too-long"}}}
	})
	res, err := r.Invoke(context.Background(), command.Context{}, "memory.list", nil)
	if err != nil {
		t.Fatal(err)
	}
	readOnce(t, data, res, "1. answer 1 [not given to threads: longer than 500 characters")
	commandtest.WithData(r).Answer("memory.list", pageapi.AppMemory{Error: "permission denied", Items: []pageapi.MemoryEntry{}})
	if _, err := r.Invoke(context.Background(), command.Context{}, "memory.list", nil); !command.IsFailed(err) || !strings.Contains(err.Error(), "permission denied") {
		t.Errorf("show of a folder that cannot be read = %v", err)
	}
}

// memoryThreads is a fake MemoryThreads: the threads by id, else err (NotFound when nil).
type memoryThreads struct {
	threads map[string]*v1.Thread
	err     error
}

func (f memoryThreads) Get(_ context.Context, id string, withDetail bool) (*v1.Thread, error) {
	if s, ok := f.threads[id]; ok {
		return s, nil
	}
	if f.err != nil {
		return nil, f.err
	}
	return nil, connect.NewError(connect.CodeNotFound, fmt.Errorf("thread %s not found", id))
}

// A change from a thread another thread started is refused; one from the user's own
// thread goes through, is logged with the thread's id and shown in every window; the
// GUI and the user's own terminal change it silently.
func TestMemoryCaller(t *testing.T) {
	threads := map[string]*v1.Thread{
		"s-user":  {Id: "s-user", Name: "Fix login"},
		"s-child": {Id: "s-child", Name: "worker", CreatedBy: "s-user"},
		"s-plain": {Id: "s-plain"},
	}
	cli := func(id string) command.Context { return command.Context{ActiveThreadID: id} }
	for _, tt := range []struct {
		name      string
		lookupErr error
		uctx      command.Context
		cmd       string
		args      map[string]string
		wantCode  connect.Code
		errHas    string
		wantLog   string // in the memory store's log
		wantTitle string // the notification's; "" for none
		wantBody  string
		wantLeft  []string
		// The last entry's provenance after an add.
		wantOrigin memory.Origin
	}{
		{name: "the user's thread adds", uctx: cli("s-user"), cmd: "memory.add", args: map[string]string{"text": "Use tabs"},
			wantLog: "by=s-user", wantTitle: "Remembered: Use tabs", wantBody: `By thread "Fix login".`, wantLeft: []string{"Keep it short", "Use tabs"},
			wantOrigin: memory.Origin{ThreadID: "s-user", ThreadName: "Fix login"}},
		{name: "an unnamed thread records no name", uctx: cli("s-plain"), cmd: "memory.add", args: map[string]string{"text": "Use tabs"},
			wantLog: "by=s-plain", wantTitle: "Remembered: Use tabs", wantBody: `By thread "s-plain".`, wantLeft: []string{"Keep it short", "Use tabs"},
			wantOrigin: memory.Origin{ThreadID: "s-plain"}},
		{name: "an unnamed thread is named by id", uctx: cli("s-plain"), cmd: "memory.remove", args: map[string]string{"entry": "1"},
			wantLog: "by=s-plain", wantTitle: "Forgot: Keep it short", wantBody: `By thread "s-plain".`, wantLeft: nil},
		{name: "a duplicate shows nothing", uctx: cli("s-user"), cmd: "memory.add", args: map[string]string{"text": "keep it short."},
			wantLeft: []string{"Keep it short"}},
		{name: "a child thread cannot add", uctx: cli("s-child"), cmd: "memory.add", args: map[string]string{"text": "Use tabs"},
			wantCode: connect.CodePermissionDenied, errHas: "memory is written from the user's own threads only: thread s-child was started by thread s-user; put the preference in your reply to it instead",
			wantLeft: []string{"Keep it short"}},
		{name: "a child thread cannot remove", uctx: cli("s-child"), cmd: "memory.remove", args: map[string]string{"entry": "1"},
			wantCode: connect.CodePermissionDenied, errHas: "the user's own threads only", wantLeft: []string{"Keep it short"}},
		{name: "a child thread cannot clear", uctx: cli("s-child"), cmd: "memory.remove", args: map[string]string{"all": "true"},
			wantCode: connect.CodePermissionDenied, errHas: "the user's own threads only", wantLeft: []string{"Keep it short"}},
		{name: "a child thread can read", uctx: cli("s-child"), cmd: "memory.list", wantLeft: []string{"Keep it short"}},
		{name: "a thread gone from the store counts as the user's", uctx: cli("s-gone"), cmd: "memory.add", args: map[string]string{"text": "Use tabs"},
			wantLog: "by=s-gone", wantTitle: "Remembered: Use tabs", wantBody: `By thread "s-gone".`, wantLeft: []string{"Keep it short", "Use tabs"},
			wantOrigin: memory.Origin{ThreadID: "s-gone"}},
		{name: "a failed lookup changes nothing", lookupErr: errors.New("database is locked"), uctx: cli("s-other"), cmd: "memory.add",
			args: map[string]string{"text": "Use tabs"}, wantCode: connect.CodeUnknown, errHas: "look up the calling thread s-other", wantLeft: []string{"Keep it short"}},
		{name: "the user's terminal", cmd: "memory.add", args: map[string]string{"text": "Use tabs"},
			wantLog: "by=\"\"", wantLeft: []string{"Keep it short", "Use tabs"}},
		{name: "the GUI viewing a child thread", uctx: command.Context{ActiveThreadID: "s-child", Window: true, ActiveView: "thread"}, cmd: "memory.remove", args: map[string]string{"all": "true"},
			wantLog: "by=\"\"", wantLeft: nil},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var logs bytes.Buffer
			s := newMemoryStore(t, slog.New(slog.NewTextHandler(&logs, nil)))
			if _, err := s.Add("Keep it short", memory.Origin{}); err != nil {
				t.Fatal(err)
			}
			logs.Reset()
			em := &commandtest.Emitter{}
			r := command.NewRegistry()
			if err := command.RegisterMemory(r, command.MemoryDeps{Memory: s, Threads: memoryThreads{threads, tt.lookupErr}, Emitter: em}); err != nil {
				t.Fatal(err)
			}
			d := pageoptest.Deps()
			d.Memory = s
			r.SetData(pageData(t, d))
			_, err := r.Invoke(context.Background(), tt.uctx, tt.cmd, tt.args, command.Confirmed(true))
			switch {
			case tt.errHas != "":
				if err == nil || connect.CodeOf(err) != tt.wantCode || !strings.Contains(err.Error(), tt.errHas) {
					t.Errorf("err = %v (%v), want %v containing %q", err, connect.CodeOf(err), tt.wantCode, tt.errHas)
				}
			case err != nil:
				t.Fatal(err)
			}
			if tt.wantLog != "" && !strings.Contains(logs.String(), tt.wantLog) {
				t.Errorf("log = %q, want %q", logs.String(), tt.wantLog)
			}
			intents := em.Intents()
			switch {
			case tt.wantTitle == "" && len(intents) > 0:
				t.Errorf("notified %v", intents)
			case tt.wantTitle != "":
				if len(intents) != 1 || intents[0].GetNotify().GetTitle() != tt.wantTitle || intents[0].GetNotify().GetBody() != tt.wantBody {
					t.Errorf("intents = %v, want %q / %q", intents, tt.wantTitle, tt.wantBody)
				}
				if n := intents[0].GetNotify(); n.GetLevel() != v1.UiIntent_Notify_LEVEL_SUCCESS {
					t.Errorf("level = %v, want success", n.GetLevel())
				}
				if n := intents[0].GetNotify(); n.GetLink() != "settings:memory" || n.GetLinkLabel() != "Show in Settings" {
					t.Errorf("link = %q / %q, want settings:memory / Show in Settings", n.GetLink(), n.GetLinkLabel())
				}
			}
			if left, err := s.Texts(); err != nil || !slices.Equal(left, tt.wantLeft) {
				t.Errorf("memory = %q, %v; want %q", left, err, tt.wantLeft)
			}
			if tt.cmd == "memory.add" && err == nil && len(tt.wantLeft) > 1 {
				entries, _ := s.Entries()
				last := entries[len(entries)-1]
				if got := (memory.Origin{ThreadID: last.ThreadID, ThreadName: last.ThreadName}); got != tt.wantOrigin {
					t.Errorf("recorded %+v, want %+v", got, tt.wantOrigin)
				}
			}
		})
	}
}

// Several words given as positionals are one entry: `memory add use tabs` needs no
// quotes (ArgSpec.Rest).
func TestMemoryArgsTakeTheRest(t *testing.T) {
	r, _ := newMemoryRegistry(t)
	for _, name := range []string{"memory.add", "memory.remove"} {
		c, ok := r.Get(name)
		if !ok {
			t.Fatalf("%s not registered", name)
		}
		if a := c.Args[0]; !a.Positional || !a.Rest {
			t.Errorf("%s's %s: positional %v, rest %v", name, a.Name, a.Positional, a.Rest)
		}
	}
}

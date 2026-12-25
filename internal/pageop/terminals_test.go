package pageop_test

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"testing"
	"testing/synctest"
	"time"
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/store/terminal/terminaltest"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A page follows the terminals, one of them and what it shows, and leaves them as they are.
func TestTerminalsAreFollowed(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := deps()
		terms := terminaltest.New(d.Bus)
		d.Terminals = terms
		create := func(labels map[string]string) terminal.Terminal {
			term, err := terms.Create(t.Context(), terminal.Spec{Argv: []string{"/bin/zsh", "-l"}, Cwd: "/w", Cols: 80, Rows: 2, Labels: labels})
			if err != nil {
				t.Fatal(err)
			}
			return term
		}
		one, other := create(termlabel.QuickShell("t-1", "p", "/w")), create(map[string]string{"mine": "x"})
		f := follow(t, d, map[string]string{
			"terminal.list": `{}`, "terminal.list#one": `{"terminal":"` + one.ID + `"}`, "terminal.text": `{"terminal":"` + one.ID + `"}`,
		})
		f.want("at first", map[string][]string{
			"terminal.list":     {`"id":"` + one.ID + `"`, `"kind":"other"`, `"labels":[{"name":"mine","value":"x"}]`},
			"terminal.list#one": {`"kind":"shell","threadId":"t-1","projectId":"p","worktreePath":"/w","quick":true`, `"state":"running"`, `"argv":["/bin/zsh","-l"]`},
			"terminal.text":     {`{"text":"","start":0,"end":1,"total":1}`},
		})

		_ = terms.Emit(one.ID, []byte("a\r\nb\r\nc"))
		f.want("output", map[string][]string{"terminal.text": {`{"text":"b\nc","start":1,"end":3,"before":1,"total":3}`}})
		_ = terms.Emit(other.ID, []byte("x"))
		f.want("another one's output", nil)
		_ = terms.SetFacts(one.ID, "/w/sub", "curl -H token=s3cret", "login --password s3cret")
		got := f.want("a command runs", map[string][]string{"terminal.list": {`"busy":true`}, "terminal.list#one": {`"liveCwd":"/w/sub"`, `"busy":true`}})
		if all := fmt.Sprint(got); strings.Contains(all, "s3cret") || strings.Contains(all, "curl") {
			t.Errorf("a command line got out: %s", all)
		}
		_ = terms.SetFacts(one.ID, "/w/sub", "other", "curl -H token=s3cret")
		f.want("another command runs", nil)
		if n := terms.Attached(one.ID); n != 0 {
			t.Errorf("%d attached for a page", n)
		}

		// A program that changes its title all the time is not a value each time.
		for i := range 50 {
			_ = terms.SetTitle(one.ID, fmt.Sprint("step ", i))
			time.Sleep(time.Millisecond)
		}
		f.want("titles", map[string][]string{"terminal.list": {`"title":"step 49"`}, "terminal.list#one": {`"title":"step 49"`}})

		_ = terms.Exit(one.ID, 3)
		f.want("it exited", map[string][]string{"terminal.list": {`"exitCode":3`}, "terminal.list#one": {`"state":"exited","exitCode":3`, `"endedAt":"`}})
		late, err := terms.Get(t.Context(), one.ID)
		if err != nil {
			t.Fatal(err)
		}
		_ = terms.Remove(t.Context(), one.ID)
		gone := f.want("it is removed", map[string][]string{
			"terminal.list": {other.ID}, "terminal.list#one": {"not-found: "}, "terminal.text": {"not-found: "},
		})
		if strings.Contains(gone["terminal.list"], one.ID) {
			t.Errorf("still listed: %s", gone["terminal.list"])
		}
		// Updates and removals are two topics, so one from before the removal can come now.
		bus.Publish(d.Bus, terminal.TerminalUpdated{Terminal: late})
		bus.Publish(d.Bus, terminal.TextChanged{ID: one.ID})
		f.want("an older update after the removal", nil)
		if got := told(f.m.ReadArtifactResource(t.Context(), "terminal.list", `{}`)); strings.Contains(got, one.ID) {
			t.Errorf("it came back: %s", got)
		}
	})
}

// A read further back ends where the last one began, and no read is of more than 5000 rows
// (TestTerminalTextCap: nor of more than 4,000 characters).
func TestTerminalTextWindow(t *testing.T) {
	d := deps()
	terms := terminaltest.New(d.Bus)
	d.Terminals = terms
	term, err := terms.Create(t.Context(), terminal.Spec{Argv: []string{"sh"}, Cols: 80, Rows: 2})
	if err != nil {
		t.Fatal(err)
	}
	_ = terms.Emit(term.ID, []byte(strings.Repeat("x\n", 6000)+"end"))
	m := manager(t, d)
	for args, want := range map[string]string{
		`"rows":3`:                  `{"text":"x\nx\nend","start":5998,"end":6001,"before":5998,"total":6001}`,
		`"rows":2,"before":5998`:    `{"text":"x\nx","start":5996,"end":5998,"before":5996,"total":6001}`,
		`"rows":100000`:             `,"end":6001,"before":`,
		`"rows":1,"unwrap":true`:    `"text":"end"`,
		`"rows":100000,"before":10`: `"start":0,"end":10,"total"`,
	} {
		if got := told(m.ReadArtifactResource(t.Context(), "terminal.text", `{"terminal":"`+term.ID+`",`+args+`}`)); !strings.Contains(got, want) {
			t.Errorf("%s: %.200s, want %s", args, got, want)
		}
	}
}

// A read gives 4,000 characters at most: the newest rows that fit, and before reads the rows
// above them. One row that is longer keeps its end.
func TestTerminalTextCap(t *testing.T) {
	d := deps()
	terms := terminaltest.New(d.Bus)
	d.Terminals = terms
	term, err := terms.Create(t.Context(), terminal.Spec{Argv: []string{"sh"}, Cols: 100, Rows: 2})
	if err != nil {
		t.Fatal(err)
	}
	row := strings.Repeat("y", 99)
	_ = terms.Emit(term.ID, []byte(strings.Repeat(row+"\n", 200)+strings.Repeat("z", 9000)+"!"))
	m := manager(t, d)
	read := func(args string) pageapi.TerminalRows {
		t.Helper()
		var r pageapi.TerminalRows
		if err := json.Unmarshal([]byte(told(m.ReadArtifactResource(t.Context(), "terminal.text", `{"terminal":"`+term.ID+`",`+args+`}`))), &r); err != nil {
			t.Fatal(err)
		}
		if n := utf8.RuneCountInString(r.Text); n > pageop.MaxTerminalChars {
			t.Errorf("%s: %d characters", args, n)
		}
		return r
	}
	wide := read(`"rows":150,"before":200`)
	if wide.End != 200 || wide.Before != wide.Start || wide.End-wide.Start < 30 || !strings.HasPrefix(wide.Text, row) {
		t.Errorf("rows %d to %d, before %d", wide.Start, wide.End, wide.Before)
	}
	if back := read(`"rows":150,"before":` + strconv.Itoa(wide.Start)); back.End != wide.Start {
		t.Errorf("further back ends at %d, want %d", back.End, wide.Start)
	}
	if long := read(`"rows":1,"unwrap":true`); !strings.HasPrefix(long.Text, "…z") || !strings.HasSuffix(long.Text, "z!") {
		t.Errorf("one long row: %.20s…%s", long.Text, long.Text[max(0, len(long.Text)-10):])
	}
}

// A sandboxed thread, and a page of one, read by themselves only the terminals that the queue
// says they may: a watch and a page cannot ask the user. The user and a page of nobody's read
// all of them.
func TestTerminalTextReaders(t *testing.T) {
	d := deps()
	terms := terminaltest.New(d.Bus)
	d.Terminals = terms
	create := func(labels map[string]string) terminal.Terminal {
		term, err := terms.Create(t.Context(), terminal.Spec{Argv: []string{"/bin/zsh", "-l"}, Cwd: "/w", Labels: labels})
		if err != nil {
			t.Fatal(err)
		}
		_ = terms.Emit(term.ID, []byte("password: hunter2"))
		return term
	}
	users, own := create(termlabel.Shell("s-1", "p", "/w")), create(termlabel.CommandTerminal("s-1", "p", "/w", "rq-1", "make"))
	d.Requests = &queue{free: map[string]bool{"s-1 " + own.ID: true}}
	m := manager(t, d)
	args := func(term terminal.Terminal) string { return `{"terminal":"` + term.ID + `"}` }
	refused := func(err error) bool { return err != nil && strings.Contains(err.Error(), "may read by itself") }
	agent := command.Asker{Agent: true, Thread: "s-1"}
	for _, tt := range []struct {
		name    string
		term    terminal.Terminal
		by      command.Asker
		refused bool
	}{
		{"its own command's", own, agent, false},
		{"the user's", users, agent, true},
		{"an agent of no thread", own, command.Asker{Agent: true}, true},
		{"the user at the command line", users, command.Asker{Thread: "s-1"}, false},
	} {
		if got := m.ReadData(t.Context(), plugin.DataCall{Resource: "terminal.text", Args: args(tt.term), By: tt.by}); refused(got.Err) != tt.refused {
			t.Errorf("%s: read %s, %v", tt.name, got.Data, got.Err)
		}
		ctx, cancel := context.WithCancel(t.Context())
		_, err := m.WatchData(ctx, plugin.DataCall{Resource: "terminal.text", Args: args(tt.term), By: tt.by})
		cancel()
		if refused(err) != tt.refused {
			t.Errorf("%s: watch: %v", tt.name, err)
		}
	}
	for _, tt := range []struct {
		name    string
		owners  []string
		term    terminal.Terminal
		refused bool
	}{
		{"a page of nobody's", nil, users, false},
		{"its thread's own command", []string{"s-1"}, own, false},
		{"the user's terminal", []string{"s-1"}, users, true},
		{"another owner may not", []string{"s-1", "s-2"}, own, true},
	} {
		ctx := plugin.WithPageOwners(t.Context(), tt.owners)
		if got := m.ReadArtifactResource(ctx, "terminal.text", args(tt.term)); refused(got.Err) != tt.refused {
			t.Errorf("page, %s: %s, %v", tt.name, got.Data, got.Err)
		}
	}
}

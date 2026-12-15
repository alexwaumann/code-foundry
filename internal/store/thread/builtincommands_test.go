package thread

import (
	"encoding/json"
	"os"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/claudestream"
)

func TestBuiltinSlashCommandsFilter(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		in   []claudestream.SlashCommand
		want []string
	}{
		{"none", nil, []string{}},
		{"only built-ins are kept", []claudestream.SlashCommand{
			{Name: "deploy", Description: "Deploy it (project)"},
			{Name: "compact", Builtin: true},
			{Name: "probe:hello (MCP)"},
			{Name: "usage", Builtin: true, Aliases: []string{"cost"}},
		}, []string{"compact", "usage"}},
		{"the deny table applies", []claudestream.SlashCommand{
			{Name: "model", Builtin: true}, {Name: "clear", Builtin: true}, {Name: "context", Builtin: true},
		}, []string{"context"}},
		{"a skill named like a built-in is not offered for it", []claudestream.SlashCommand{
			{Name: "compact", Description: "mine (user)"}, {Name: "compact", Builtin: true},
		}, []string{"compact"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := builtinSlashCommands(c.in)
			if got == nil || !slices.Equal(names(got), c.want) {
				t.Fatalf("got %q, want %q", names(got), c.want)
			}
			for _, g := range got {
				if !g.Builtin {
					t.Errorf("%s is not a built-in", g.Name)
				}
			}
		})
	}
}

// lastArgv is the argv of the fake claude started last.
func (e *env) lastArgv() []string {
	e.t.Helper()
	data, err := os.ReadFile(e.argv)
	if err != nil {
		e.t.Fatal(err)
	}
	var argv []string
	if err := json.Unmarshal(data, &argv); err != nil {
		e.t.Fatal(err)
	}
	return argv
}

// The first request reads the list from a Claude started for it (safe mode, no
// transcript, the flag every thread passes); later ones start nothing. A thread
// reporting another version reads it again, once per version.
func TestBuiltinSlashCommands(t *testing.T) {
	t.Parallel()
	re := newFixtureEnvAt(t, writeCommandsTurn(t), []string{"CF_FAKE_CLAUDE_COMMANDS=" + fixturePath("commands"), "CF_FAKE_CLAUDE_VERSION=2.1.300"})
	// Nothing was read: a handshake's version has nothing to refresh.
	re.m.sawClaudeVersion("2.1.300")
	if n := re.spawnCount(); n != 0 {
		t.Fatalf("%d processes before anyone asked", n)
	}
	got, err := re.m.BuiltinSlashCommands(re.ctx())
	if err != nil || got.Version != "2.1.300" {
		t.Fatalf("BuiltinSlashCommands = %+v, %v", got, err)
	}
	if len(got.Commands) == 0 || !slices.Contains(names(got.Commands), "compact") || slices.Contains(names(got.Commands), "model") {
		t.Fatalf("commands %q", names(got.Commands))
	}
	for _, c := range got.Commands {
		if !c.Builtin {
			t.Errorf("%s is not a built-in", c.Name)
		}
	}
	argv := re.lastArgv()
	for _, flag := range []string{"-p", "--safe-mode", "--no-session-persistence", "--permission-prompt-tool"} {
		if !slices.Contains(argv, flag) {
			t.Errorf("argv %q lacks %s", argv, flag)
		}
	}
	if slices.Contains(argv, "--session-id") || slices.Contains(argv, "--resume") {
		t.Errorf("argv %q names a session", argv)
	}

	again, err := re.m.BuiltinSlashCommands(re.ctx())
	if err != nil || len(again.Commands) != len(got.Commands) || re.spawnCount() != 1 {
		t.Fatalf("second read: %d commands, %v, %d processes", len(again.Commands), err, re.spawnCount())
	}

	re.m.sawClaudeVersion("2.1.300") // the version it was read from
	re.m.sawClaudeVersion("")        // a Claude that reports none
	if n := re.spawnCount(); n != 1 {
		t.Fatalf("%d processes after the same version", n)
	}
	re.m.sawClaudeVersion("2.2.0")
	re.m.sawClaudeVersion("2.2.0") // every thread reports it
	waitSpawns(t, re, 2)
	if _, err := re.m.BuiltinSlashCommands(re.ctx()); err != nil {
		t.Fatal(err)
	}
	// The fake still answers 2.1.300: the mismatch stays, and is not probed for again.
	re.m.sawClaudeVersion("2.2.0")
	time.Sleep(50 * time.Millisecond)
	if n := re.spawnCount(); n != 2 {
		t.Fatalf("%d processes after the same new version twice", n)
	}
}

func waitSpawns(t *testing.T, e *env, n int) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for e.spawnCount() < n {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %d processes; have %d", n, e.spawnCount())
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// A Claude that refuses --safe-mode is asked without it, and its skills are left out.
func TestBuiltinSlashCommandsWithoutSafeMode(t *testing.T) {
	t.Parallel()
	re := newFixtureEnvAt(t, writeCommandsTurn(t), []string{"CF_FAKE_CLAUDE_COMMANDS=" + fixturePath("commands"), "CF_FAKE_CLAUDE_REFUSE_FLAG=--safe-mode"})
	got, err := re.m.BuiltinSlashCommands(re.ctx())
	if err != nil || len(got.Commands) == 0 {
		t.Fatalf("BuiltinSlashCommands = %+v, %v", got, err)
	}
	for _, c := range got.Commands {
		if !c.Builtin {
			t.Errorf("%s is not a built-in", c.Name)
		}
	}
	if argv := re.lastArgv(); slices.Contains(argv, "--safe-mode") {
		t.Errorf("argv %q", argv)
	}
	if n := re.spawnCount(); n != 2 {
		t.Errorf("%d processes, want the refused one and the plain one", n)
	}
}

// A probe that fails answers with nothing and is not repeated by every request, only
// after a while.
func TestBuiltinSlashCommandsFailure(t *testing.T) {
	t.Parallel()
	var clock atomic.Int64
	clock.Store(time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC).UnixNano())
	re := newFixtureEnvAt(t, writeCommandsTurn(t), []string{"CF_FAKE_CLAUDE_REFUSE_FLAG=-p"},
		func(o *Options) { o.Now = func() time.Time { return time.Unix(0, clock.Load()).UTC() } })
	for range 2 {
		got, err := re.m.BuiltinSlashCommands(re.ctx())
		if err != nil || got.Commands != nil || got.Version != "" {
			t.Fatalf("BuiltinSlashCommands = %+v, %v", got, err)
		}
	}
	if n := re.spawnCount(); n != 2 {
		t.Fatalf("%d processes, want one probe's two attempts", n)
	}
	clock.Add(int64(builtinRetry))
	if _, err := re.m.BuiltinSlashCommands(re.ctx()); err != nil {
		t.Fatal(err)
	}
	if n := re.spawnCount(); n != 4 {
		t.Fatalf("%d processes after the retry delay, want 4", n)
	}
}

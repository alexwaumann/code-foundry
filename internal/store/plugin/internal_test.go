package plugin

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/registry"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/registry/registrytest"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

func TestBackoff(t *testing.T) {
	tests := []struct {
		n    int
		want time.Duration
	}{{1, time.Second}, {2, 2 * time.Second}, {3, 4 * time.Second}, {6, 32 * time.Second}, {7, 60 * time.Second}, {40, 60 * time.Second}}
	for _, tt := range tests {
		if got := backoff(tt.n, time.Second, time.Minute); got != tt.want {
			t.Errorf("backoff(%d) = %s, want %s", tt.n, got, tt.want)
		}
	}
}

func TestParsePasswordLine(t *testing.T) {
	tests := []struct {
		out  string
		want string
		ok   bool
	}{
		{`password: "plain value"`, "plain value", true},
		{"keychain: \"/x\"\npassword: 0x706C2261696E5C78  \"pl\"ain\\134x\"\n", `pl"ain\x`, true},
		{`password: 0x6C310A6C32  "l1\012l2"`, "l1\nl2", true},
		{`password: 0xZZ  "x"`, "", false},
		{"no password line", "", false},
	}
	for _, tt := range tests {
		got, ok := parsePasswordLine(tt.out)
		if got != tt.want || ok != tt.ok {
			t.Errorf("parsePasswordLine(%q) = %q %v, want %q %v", tt.out, got, ok, tt.want, tt.ok)
		}
	}
}

func TestLogBufferRotatesAndTails(t *testing.T) {
	path := filepath.Join(t.TempDir(), "logs", "p.log")
	now := func() time.Time { return time.Date(2026, 10, 18, 9, 0, 0, 0, time.UTC) }
	b := newLogBuffer(path, 200, 3, now)
	defer b.close()
	tail, ch, cancel := b.subscribe(0)
	if len(tail) != 0 {
		t.Fatalf("tail %v", tail)
	}
	for i := range 10 {
		b.add("stderr", "", strings.Repeat("x", 30)+string(rune('a'+i)))
	}
	b.add("log", "warning", "careful\n")
	got := b.tail(0)
	if len(got) != 3 || got[2].Text != "careful" || got[2].Seq != 11 || got[2].Level != "warning" {
		t.Fatalf("tail %+v", got)
	}
	if len(b.tail(2)) != 2 {
		t.Error("tail(2)")
	}
	if first := <-ch; first.Seq != 1 {
		t.Errorf("follower got %+v first", first)
	}
	cancel()
	cancel()
	cur, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	old, err := os.ReadFile(path + ".1")
	if err != nil {
		t.Fatal("no rotation:", err)
	}
	if len(cur) > 200 || len(old) > 200 {
		t.Errorf("sizes %d %d", len(cur), len(old))
	}
	if !strings.HasSuffix(string(cur), "2026-10-18T09:00:00.000Z log warning careful\n") {
		t.Errorf("format: %q", cur)
	}
}

// A line after close (a plugin's reader draining what the process wrote, after the store
// closed or the plugin was removed) reaches the tail and leaves the file and its
// directory alone: it used to open the file again, which recreated the log directory
// while the test's TempDir cleanup removed it (TestMisbehavingPlugins/flood on CI).
func TestLogBufferAfterClose(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "logs")
	b := newLogBuffer(filepath.Join(dir, "p.log"), 1<<20, 10, time.Now)
	b.add("host", "", "before")
	b.close()
	if err := os.RemoveAll(dir); err != nil {
		t.Fatal(err)
	}
	b.add("host", "", "protocol: late")
	if _, err := os.Stat(dir); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("a line after close recreated the log: %v", err)
	}
	if got := b.tail(0); len(got) != 2 || got[1].Text != "protocol: late" {
		t.Errorf("tail %+v", got)
	}
}

func TestManagementVerb(t *testing.T) {
	tests := map[string]bool{
		"plugin.enable": true, "plugin.secrets.list": true, "plugin.install": true,
		"plugin.check": true, "plugin.open": true, "plugin.copycat.show.board": false,
		"plugin.hello.greet": false, "thread.send": false, "pluginx.enable": false,
	}
	for name, want := range tests {
		if got := managementVerb(name); got != want {
			t.Errorf("managementVerb(%q) = %v", name, got)
		}
	}
}

// TestInstallRefusedWhileBusyEndsItsProgress: a second install of a name already being
// installed ends the "resolving" step it published with a failure.
func TestInstallRefusedWhileBusyEndsItsProgress(t *testing.T) {
	gh := registrytest.NewGh()
	asset := "hello-0.2.0-" + strings.ReplaceAll(registry.Platform(), "/", "-") + ".tar.gz"
	gh.Releases["o/hello@"] = `{"tagName":"v0.2.0","assets":[{"name":"` + asset + `","url":"https://github.com/o/hello/releases/download/v0.2.0/` + asset + `"},{"name":"checksums.txt","url":"https://github.com/o/hello/releases/download/v0.2.0/checksums.txt"}]}`
	dir := t.TempDir()
	sums := filepath.Join(t.TempDir(), "checksums.txt")
	if err := os.WriteFile(sums, []byte(strings.Repeat("a", 64)+"  "+asset+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	gh.Assets["o/hello/v0.2.0/checksums.txt"] = sums
	m := &Manager{log: slog.New(slog.DiscardHandler), opts: Options{
		Dir: dir,
		Bus: bus.New(), Now: time.Now,
		Registry: registry.NewClient(registry.Options{
			CacheDir: filepath.Join(dir, RegistryCacheDir),
			Fetcher:  registry.Fetcher{Gh: gh},
			Log:      slog.New(slog.DiscardHandler),
		}),
	}}
	if !m.inst.begin("hello") {
		t.Fatal("begin")
	}
	sub := bus.Subscribe[Event](m.opts.Bus, 16)
	defer sub.Close()
	_, err := m.Install(context.Background(), InstallRequest{Ref: "o/hello"})
	if !errors.Is(err, ErrFailedPrecondition) || !strings.Contains(err.Error(), "being installed already") {
		t.Fatalf("err = %v", err)
	}
	var phases []string
	for len(phases) < 2 {
		select {
		case ev := <-sub.C():
			if p, ok := ev.(InstallProgress); ok && p.Ref == "o/hello" {
				phases = append(phases, p.Phase.String())
			}
		case <-time.After(time.Second):
			t.Fatalf("phases = %v, want resolving then failed", phases)
		}
	}
	if got := strings.Join(phases, " "); got != "resolving failed" {
		t.Errorf("phases = %q", got)
	}
}

// No plugin can have a name that is the first part of a fact of the host: its own facts could not
// be read.
func TestFactRootsAreReserved(t *testing.T) {
	for name := range hostFacts {
		if root, _, _ := strings.Cut(name, "."); !hostkit.ReservedName(root) {
			t.Errorf("the fact %s: a plugin may be named %q; add it to reservedNames of pluginsdk/unstable/hostkit", name, root)
		}
	}
}

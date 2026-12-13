package thread

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/claudestream"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/store/page"
)

func TestLiveHTMLArtifact(t *testing.T) {
	ctx := t.Context()
	home := t.TempDir()
	pages, err := page.New(ctx, page.Options{DB: dbtest.Open(t), Home: home, StorageRoot: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(home, "report.html")
	p := newProjector(itemWriter{log: newThreadLog("s", bus.New(), time.Now, nil), save: func(Item) {}}, runningTotals{known: true})
	p.artifacts = &artifactWrites{recorder: pages, log: slog.Default()}
	tool := func(id, name, input string) {
		p.event(claudestream.Parse(fmt.Appendf(nil, `{"type":"assistant","message":{"id":"m-%s","role":"assistant","content":[{"type":"tool_use","id":%q,"name":%q,"input":{"file_path":%q,%s}}]}}`, id, id, name, path, input)))
	}
	result := func(id, extra, out string) {
		p.event(claudestream.Parse(fmt.Appendf(nil, `{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":%q,"content":"ok"}]},%s"tool_use_result":%s}`, id, extra, out)))
	}
	replace := func(value string) {
		tmp := filepath.Join(home, "temp")
		if err := os.WriteFile(tmp, []byte(value), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(tmp, path); err != nil {
			t.Fatal(err)
		}
	}
	first := strings.Repeat("x", maxResultJSON+1) + "here"
	in := fmt.Sprintf(`"content":%q`, first)
	out := fmt.Sprintf(`{"filePath":%q,"type":"create","content":%q,"originalFile":null}`, path, first)
	replace(first)
	for _, tt := range []struct{ id, extra, result string }{
		{"replay", `"isReplay":true,`, out},
		{"synthetic", `"isSynthetic":true,`, out},
		{"no-evidence", "", "null"},
		{"update", "", strings.Replace(out, `"create"`, `"update"`, 1)},
		{"wrong-path", "", strings.Replace(out, path, path+".html", 1)},
		{"wrong-bytes", "", strings.Replace(out, "here", "else", 1)},
	} {
		tool(tt.id, "Write", in)
		result(tt.id, tt.extra, tt.result)
		if got := pages.GeneratedID(ctx, path); got != "" {
			t.Fatalf("%s produced %q", tt.id, got)
		}
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	tool("create", "Write", in)
	replace(first)
	result("create", "", out)
	id := pages.GeneratedID(ctx, path)
	if id == "" {
		t.Fatal("live creation did not survive the transcript size cap")
	}
	tool("change", "Edit", `"old_string":"here","new_string":"there"`)
	replace(strings.TrimSuffix(first, "here") + "there")
	result("change", "", fmt.Sprintf(`{"filePath":%q,"originalFile":%q}`, path, first))
	if got := pages.GeneratedID(ctx, path); got != id {
		t.Fatalf("atomic edit: %q, want %q", got, id)
	}
	// A replacement with the same bytes before tool start breaks the chain.
	previous := strings.TrimSuffix(first, "here") + "there"
	replace(previous)
	tool("unrelated", "Write", `"content":"unrelated"`)
	replace("unrelated")
	result("unrelated", "", fmt.Sprintf(`{"filePath":%q,"type":"update","originalFile":%q,"content":"unrelated"}`, path, previous))
	if got := pages.GeneratedID(ctx, path); got != "" {
		t.Fatal("adopted a replacement on update")
	}
	if len(p.artifacts.pending) != 0 {
		t.Fatal("left tool calls in flight")
	}
}

func TestEditedHTML(t *testing.T) {
	for _, tt := range []struct {
		name, input, want string
		ok                bool
	}{
		{"Edit", `{"old_string":"a","new_string":"b","replace_all":true}`, "bb", true},
		{"Edit", `{"old_string":"a","new_string":"b"}`, "", false},
		{"Edit", `{"old_string":"z","new_string":"b"}`, "", false},
		{"Edit", `{"old_string":"aa","new_string":""}`, "", true},
		{"Edit", `{"old_string":"aa"}`, "", false},
		{"MultiEdit", `{"edits":[{"old_string":"aa","new_string":"b"},{"old_string":"b","new_string":"c"}]}`, "c", true},
	} {
		if !json.Valid([]byte(tt.input)) {
			t.Fatal(tt.input)
		}
		got, ok := editedHTML(&ToolCall{Name: tt.name, InputJSON: tt.input}, "aa")
		if got != tt.want || ok != tt.ok {
			t.Errorf("%s: got %q, %t", tt.input, got, ok)
		}
	}
}

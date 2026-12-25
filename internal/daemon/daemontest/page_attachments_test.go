package daemontest

import (
	"os"
	"strings"
	"testing"
)

// A page attaches a file as it reads one with file.read: a key is refused in each way to attach
// one, and a file that it may read comes into the composer.
func TestAPagesAttachments(t *testing.T) {
	d := Start(t, nil)
	w := &world{Daemon: d, t: t, ids: map[string]string{"Root": d.Root}}
	repo("app")(t, w)
	project := at(t, d.command(t, true, "project.add", map[string]any{"path": d.Root + "/app"}), "id")
	claude("text-table.jsonl")(t, w)
	thread := at(t, d.command(t, true, "thread.new", map[string]any{"project": project, "prompt": "Hello", "name": "Worker"}), "thread.id")
	key := d.Root + "/.ssh/id_test"
	if err := os.MkdirAll(d.Root+"/.ssh", 0o700); err != nil {
		t.Fatal(err)
	}
	shot := d.Root + "/shot.gif"
	for path, text := range map[string]string{key: "secret", shot: "GIF89a\x01\x00\x01\x00\x00\x00\x00;"} {
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	p := openPage(t, d)
	for name, args := range map[string]map[string]any{
		"composer.open":  {"attachments": []any{key}},
		"composer.stage": {"thread": thread, "attachments": []any{key}},
	} {
		if res, err := p.act(t, name, args); err == nil || !strings.Contains(err.Error(), "keys and Code Foundry's own data may not be read") {
			t.Errorf("%s of a key: %q, %v, want it refused", name, res, err)
		}
	}
	if res, err := p.act(t, "composer.stage", map[string]any{"thread": thread, "attachments": []any{shot}}); err != nil || !strings.Contains(res, thread) {
		t.Errorf("composer.stage of a file the page reads: %q, %v", res, err)
	}
	if res, err := p.act(t, "composer.open", map[string]any{"attachments": []any{shot}, "focus": false}); err != nil || res != `{"existing":false,"focused":false}` {
		t.Errorf("composer.open with a file the page reads: %q, %v", res, err)
	}
}

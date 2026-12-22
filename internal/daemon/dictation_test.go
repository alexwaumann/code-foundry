package daemon

import (
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
)

func TestPasteLastChord(t *testing.T) {
	key := settings.KeybindingKey(command.DictationPasteLast)
	for _, tt := range []struct {
		name   string
		values map[string]string
		want   string
	}{
		{"before the commands are known", nil, ""},
		{"the default", map[string]string{key: "alt+shift+v"}, "alt+shift+v"},
		{"turned off, or given to another command", map[string]string{key: settings.KeybindingNone}, ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if got := pasteLastChord(tt.values); got != tt.want {
				t.Errorf("got %q, want %q", got, tt.want)
			}
		})
	}
}

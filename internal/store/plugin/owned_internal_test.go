package plugin

import (
	"context"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// ownersOnly answers Owner from a map; the rest is unused here.
type ownersOnly map[string]string

func (o ownersOnly) Owner(id string) (string, bool) { v, ok := o[id]; return v, ok }
func (ownersOnly) Create(context.Context, string, ThreadSpec) (pluginsdk.PluginThread, error) {
	return pluginsdk.PluginThread{}, nil
}
func (ownersOnly) Send(context.Context, string, string) error { return nil }
func (ownersOnly) Archive(context.Context, string) error      { return nil }
func (ownersOnly) Remove(context.Context, string) error       { return nil }
func (ownersOnly) Owned(string) []pluginsdk.PluginThread      { return nil }
func (ownersOnly) LiveOwners() []string                       { return nil }

type termOwners map[string]string

func (o termOwners) Owner(id string) (string, bool) { v, ok := o[id]; return v, ok }
func (termOwners) Create(context.Context, string, TerminalSpec) (pluginsdk.PluginTerminal, error) {
	return pluginsdk.PluginTerminal{}, nil
}
func (termOwners) Close(context.Context, string) error          { return nil }
func (termOwners) Owned(string) []pluginsdk.PluginTerminal      { return nil }
func (termOwners) Text(context.Context, string) (string, error) { return "", nil }
func (termOwners) Scrollback(context.Context, string) (string, error) {
	return "", nil
}

func TestTailText(t *testing.T) {
	tests := []struct {
		s     string
		limit int
		want  string
		cut   bool
	}{
		{"short", 10, "short", false},
		{"line one\nline two\nline three", 14, "line three", true},
		{"no newline at all", 7, " at all", true}, // no line start in it: the last 7 bytes
		{"ab\u00e9cd", 4, "\u00e9cd", true},
		{"ab\u00e9cd", 3, "cd", true},
	}
	for _, tt := range tests {
		got, cut := tailText(tt.s, tt.limit)
		if got != tt.want || cut != tt.cut {
			t.Errorf("tailText(%q, %d) = %q, %v; want %q, %v", tt.s, tt.limit, got, cut, tt.want, tt.cut)
		}
	}
}

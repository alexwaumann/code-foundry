package command_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	core "github.com/alexwaumann/code-foundry/internal/layout"
)

// settings.set asks a page before it switches layout.threads_open_as when that closes or moves
// tabs, with what it would close and move; without the yes it changes nothing. The window's own
// switch is not asked: the setting is the way back.
func TestThreadsOpenAsQuestion(t *testing.T) {
	tests := []struct {
		to    string
		label string // "" when it asks nothing
		msg   string
	}{
		{"panes", "Switch to Panes", "Each pane keeps the thread it is showing now. 1 other tab moves to a pane of its own."},
		{"single", "Switch to Single", "Each space keeps the thread pane you used last. 1 other tab moves to a pane of its own."},
		{"tabs", "", ""},
	}
	for _, tt := range tests {
		t.Run(tt.to, func(t *testing.T) {
			f := newLayoutFixture(t)
			settings := &oneSetting{key: "layout.threads_open_as", value: "tabs"}
			if err := command.RegisterSettings(f.reg, command.SettingsDeps{Settings: settings, Layout: f.store}); err != nil {
				t.Fatal(err)
			}
			before := f.store.Snapshot().Rev
			_, err := f.run(t, fromPage, "settings.set", map[string]string{"key": "layout.threads_open_as", "value": tt.to})
			ce, asked := errors.AsType[*command.ConfirmError](err)
			if (tt.label != "") != asked {
				t.Fatalf("err %v, want a question: %v", err, tt.label != "")
			}
			if !asked {
				return
			}
			if ce.Label != tt.label || ce.Tone != command.ConfirmToneNeutral || ce.Message != tt.msg {
				t.Errorf("asked %+v", ce)
			}
			if f.store.Snapshot().Rev != before || settings.updated != nil {
				t.Error("the question changed something")
			}
			if _, err := f.run(t, inWindow, "settings.set", map[string]string{"key": "layout.threads_open_as", "value": tt.to}); err != nil || settings.updated == nil {
				t.Errorf("the window's own switch: %v, wrote %v", err, settings.updated)
			}
		})
	}
}

// oneSetting is the settings of a single enum setting, which records what is written.
type oneSetting struct {
	key, value string
	updated    map[string]string
}

func (s *oneSetting) Schema(context.Context) *v1.SettingsSchema {
	return &v1.SettingsSchema{Fields: []*v1.SettingField{{Key: s.key, Type: v1.SettingType_SETTING_TYPE_ENUM}}}
}

func (s *oneSetting) Get(context.Context) (*v1.SettingsSnapshot, error) {
	return &v1.SettingsSnapshot{Values: map[string]string{s.key: s.value}}, nil
}

func (s *oneSetting) Update(_ context.Context, values map[string]string) (*v1.SettingsSnapshot, error) {
	s.updated = values
	return &v1.SettingsSnapshot{Values: s.updated}, nil
}

func (s *oneSetting) UpdateIf(ctx context.Context, key, _, value string) (*v1.SettingsSnapshot, error) {
	return s.Update(ctx, map[string]string{key: value})
}

// thread.open under the three settings: tabs adds a tab, panes replaces the thread shown or
// opens beside with --beside or from a parent with --from, single replaces always and refuses
// --beside with an error that names the setting and what to do.
func TestThreadOpenThreadsOpenAs(t *testing.T) {
	const lead, child, other = "s-aaaa00000001", "s-chld00000001", "s-othr00000001"
	tests := []struct {
		name   string
		mode   core.Mode
		args   map[string]string
		panes  int // panes holding a thread after
		tabs   int // thread tabs after
		msg    string
		refuse string
	}{
		{"tabs: a tab beside the other", core.ModeTabs, map[string]string{"thread": other}, 1, 2, "opened thread", ""},
		{"panes: replaces the thread shown", core.ModePanes, map[string]string{"thread": other}, 1, 1, "thread " + lead + "'s tab closed", ""},
		{"panes: --beside the lead", core.ModePanes, map[string]string{"thread": other, "beside": lead}, 2, 2, "opened thread", ""},
		{"panes: --from the child's lead opens beside it", core.ModePanes, map[string]string{"thread": child, "from": lead}, 2, 2, "", ""},
		{"panes: --from a thread that did not create it replaces", core.ModePanes, map[string]string{"thread": other, "from": child}, 1, 1, "", ""},
		{"single: replaces", core.ModeSingle, map[string]string{"thread": child, "from": lead}, 1, 1, "", ""},
		{"single: --beside refused", core.ModeSingle, map[string]string{"thread": other, "beside": lead}, 0, 0, "", "threads open as single"},
		{"--beside with --pane refused", core.ModePanes, map[string]string{"thread": other, "beside": lead, "pane": "p-left"}, 0, 0, "", "give one of --pane, --beside"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newLayoutFixture(t).wide(t)
			f.store.Mode = tt.mode
			f.thread.Others = []*v1.Thread{{Id: child, CreatedBy: lead}, {Id: other}}
			from := fromCLI
			if tt.args["from"] != "" {
				from = inWindow // the window alone sets it, and gets no message
			}
			res, err := f.run(t, from, "thread.open", tt.args)
			if tt.refuse != "" {
				if err == nil || !strings.Contains(err.Error(), tt.refuse) {
					t.Fatalf("err %v, want %q in it", err, tt.refuse)
				}
				if tt.mode == core.ModeSingle && connect.CodeOf(err) != connect.CodeFailedPrecondition {
					t.Errorf("code %v, want failed_precondition", connect.CodeOf(err))
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if !strings.Contains(res.Message, tt.msg) {
				t.Errorf("message %q, want %q in it", res.Message, tt.msg)
			}
			panes, tabs := 0, 0
			for _, p := range core.Panes(f.state().Space("sp-main").Root) {
				n := 0
				for _, tb := range p.Tabs {
					if tb.Kind == "thread" {
						n++
					}
				}
				if n > 0 {
					panes++
				}
				tabs += n
				if tt.mode.Panes() && n > 0 && len(p.Tabs) != 1 {
					t.Errorf("thread pane %s holds %d tabs", p.ID, len(p.Tabs))
				}
			}
			if panes != tt.panes || tabs != tt.tabs {
				t.Errorf("%d thread tabs in %d panes, want %d in %d", tabs, panes, tt.tabs, tt.panes)
			}
		})
	}
}

// composer.open --beside (a thread pane's "+", New thread beside): a composer in a new pane on
// the right of the thread's pane, which keeps its thread; refused under single as
// thread.open --beside is, and with --pane.
func TestComposerOpenBeside(t *testing.T) {
	const lead = "s-aaaa00000001"
	tests := []struct {
		name   string
		mode   core.Mode
		args   map[string]string
		refuse string
	}{
		{"panes: beside the thread's pane", core.ModePanes, map[string]string{"beside": lead}, ""},
		{"tabs: beside too", core.ModeTabs, map[string]string{"beside": lead}, ""},
		{"single: refused", core.ModeSingle, map[string]string{"beside": lead}, "threads open as single"},
		{"with --pane: refused", core.ModePanes, map[string]string{"beside": lead, "pane": "p-left"}, "give one of --pane, --beside (with --edge) or --outer"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newLayoutFixture(t).wide(t)
			f.store.Mode = tt.mode
			before := core.PaneIDs(f.state().Space("sp-main").Root)
			res, err := f.run(t, fromApp, "composer.open", tt.args)
			if tt.refuse != "" {
				if err == nil || !strings.Contains(err.Error(), tt.refuse) {
					t.Fatalf("err %v, want %q in it", err, tt.refuse)
				}
				if tt.mode == core.ModeSingle && connect.CodeOf(err) != connect.CodeFailedPrecondition {
					t.Errorf("code %v, want failed_precondition", connect.CodeOf(err))
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			sp := f.state().Space("sp-main")
			_, pane, _ := f.state().FindTab(res.LayoutTab)
			if pane == nil {
				t.Fatalf("no tab %q", res.LayoutTab)
			}
			if slices.Contains(before, pane.ID) {
				t.Errorf("the composer opened in pane %s, which was there before; want a new pane", pane.ID)
			}
			if sp.Focus != pane.ID {
				t.Errorf("focus %s, want the composer's pane %s", sp.Focus, pane.ID)
			}
			threadOpen := false
			for _, p := range core.Panes(sp.Root) {
				for _, tb := range p.Tabs {
					threadOpen = threadOpen || (tb.Kind == "thread" && tb.Thread == lead)
				}
			}
			if !threadOpen {
				t.Errorf("thread %s's tab closed; New thread beside keeps it", lead)
			}
		})
	}
}

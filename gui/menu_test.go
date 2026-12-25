package main

import (
	"slices"
	"testing"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func TestMenuCommands(t *testing.T) {
	items := make(commandItems)
	for _, tc := range []struct {
		title  string
		groups [][]menuCommand
		names  []string
	}{
		{"App", [][]menuCommand{{settingsItem}}, []string{"settings.open"}},
		{"File", fileMenu, []string{"thread.new", "project.add", "file.goto", "file.save", "tab.reopen", "tab.close", "pane.close"}},
		{"View", viewMenu, []string{"palette.open", "view.sidebar", "view.zoom.in", "view.zoom.out", "view.zoom.reset", "pane.fullscreen"}},
		{"Thread", threadMenu, []string{"thread.rename", "thread.fork", "thread.snooze", "thread.archive", "thread.needs.next", "thread.finished.next"}},
		{"Terminal", terminalMenu, []string{"terminal.new", "terminal.new --no-thread", "terminal.quick", "terminal.cycle"}},
		{"Help", helpMenu, []string{"help.guide", "help.shortcuts"}},
	} {
		var names []string
		for _, group := range tc.groups {
			for _, item := range group {
				if items[item.command] != nil {
					t.Errorf("duplicate menu command %s", item.command)
				}
				names = append(names, item.command)
			}
		}
		if !slices.Equal(names, tc.names) {
			t.Errorf("%s commands %v, want %v", tc.title, names, tc.names)
		}
		items.add(application.NewMenu(), tc.groups, func(string) {})
	}
	for name, item := range items {
		if item.Enabled() {
			t.Errorf("enabled before window ready: %s", name)
		}
	}
	for _, tc := range []struct {
		archived, snoozed bool
		archive, snooze   string
		enabled           []string
	}{
		{true, false, "Unarchive", "Snooze…", []string{"thread.archive"}},
		{false, true, "Archive", "Unsnooze", []string{"thread.snooze", "view.zoom.in"}},
		{false, false, "Archive", "Snooze…", nil},
	} {
		items.update(tc.enabled, tc.archived, tc.snoozed)
		for name, item := range items {
			if item.Enabled() != slices.Contains(tc.enabled, name) {
				t.Errorf("%s enabled=%v for %v", name, item.Enabled(), tc.enabled)
			}
		}
		if items["thread.archive"].Label() != tc.archive || items["thread.snooze"].Label() != tc.snooze {
			t.Errorf("stale toggle labels for %+v", tc)
		}
	}
}

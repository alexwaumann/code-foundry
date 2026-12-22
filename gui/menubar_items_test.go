package main

import (
	"strings"
	"testing"
)

// menuText is the menu as text, one line per item, for tables: "> " is a submenu's line, "✓" a check,
// "(off)" disabled, "---" a separator.
func menuText(items []menuItem) string {
	var b strings.Builder
	for _, it := range items {
		if it.separator {
			b.WriteString("---\n")
			continue
		}
		if it.checked {
			b.WriteString("✓ ")
		}
		b.WriteString(it.title)
		if it.chord != "" {
			b.WriteString(" [" + it.chord + "]")
		}
		if it.disabled {
			b.WriteString(" (off)")
		}
		b.WriteString("\n")
		for line := range strings.Lines(menuText(it.submenu)) {
			b.WriteString("> " + line)
		}
	}
	return b.String()
}

func TestBarMenuBuild(t *testing.T) {
	var ran = make(chan string, 1)
	item := func(name string) menuItem { return menuItem{title: name, do: func() { ran <- name }} }
	section := func(items ...menuItem) menuSection { return func() []menuItem { return items } }
	m := &barMenu{sections: []menuSection{section(), section(item("a"), item("b")), section(), section(item("c")), section()}}
	items := m.build()
	if got, want := menuText(items), "a\nb\n---\nc\n"; got != want {
		t.Errorf("menu\n%s\nwant\n%s", got, want)
	}
	var tags []int
	for _, it := range items {
		if !it.separator {
			tags = append(tags, m.number(it.do))
		}
	}
	m.picked(tags[2])
	if got := <-ran; got != "c" {
		t.Errorf("picked c, ran %s", got)
	}
	m.picked(99) // a tag of nothing
	m.picked(-1)
	m.opened(true) // nobody asked to be told
}

func TestAppSection(t *testing.T) {
	if got, want := menuText(appSection(nil, nil)()), "Open Code Foundry\nQuit Code Foundry\n"; got != want {
		t.Errorf("menu\n%s", got)
	}
}

func TestMenuLine(t *testing.T) {
	for _, tc := range []struct{ text, want string }{
		{"short", "short"},
		{" two\nlines\t here ", "two lines here"},
		{"exactly twenty chars", "exactly twenty chars"},
		{"exactly twenty chars.", "exactly twenty char…"},
		{"cut at a full stop. And on", "cut at a full stop…"},
		{"ééééééééééééééééééééé", "ééééééééééééééééééé…"},
		{"bad \xff byte", "bad byte"},
	} {
		if got := menuLine(tc.text, 20); got != tc.want {
			t.Errorf("menuLine(%q) = %q, want %q", tc.text, got, tc.want)
		}
	}
}

func TestMenuKeyEquivalent(t *testing.T) {
	for _, tc := range []struct {
		chord, key string
		modifiers  uint
	}{
		{"alt+shift+v", "v", keyMaskOption | keyMaskShift},
		{"cmd+ctrl+arrowleft", "\uf702", keyMaskCommand | keyMaskControl},
		{"cmd+enter", "\r", keyMaskCommand},
		{"cmd+f5", "\uf708", keyMaskCommand},
		{"cmd+/", "/", keyMaskCommand},
		{"", "", 0},
		{"none", "", 0},
		{"v", "", 0},
	} {
		if key, modifiers := menuKeyEquivalent(tc.chord); key != tc.key || modifiers != tc.modifiers {
			t.Errorf("%q = %q %x, want %q %x", tc.chord, key, modifiers, tc.key, tc.modifiers)
		}
	}
	for key := range chordKeyCodes {
		if k, _ := menuKeyEquivalent("cmd+" + key); k == "" || len(key) > 1 && k == key {
			t.Errorf("no character for the key %q: %q", key, k)
		}
	}
}

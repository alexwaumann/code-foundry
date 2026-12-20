//go:build mcp

package main

import (
	"strings"
	"testing"
)

// line writes events as "type code flags chars plain".
func driveLine(events []driveEvent) string {
	names := map[uint]string{1 << 17: "shift", 1 << 18: "ctrl", 1 << 19: "alt", 1 << 20: "cmd", driveFunctionKey: "fn"}
	var out []string
	for _, e := range events {
		var flags []string
		for bit := uint(1); bit <= driveFunctionKey; bit <<= 1 {
			if e.Flags&bit != 0 {
				flags = append(flags, names[bit])
			}
		}
		out = append(out, strings.TrimRight(strings.Join([]string{e.Type, string(rune('0' + e.Code/100)), string(rune('0' + e.Code/10%10)), string(rune('0' + e.Code%10)), "[" + strings.Join(flags, " ") + "]", e.Chars, e.Plain}, " "), " ")+map[bool]string{true: " held"}[e.Repeat])
	}
	return strings.Join(out, "\n")
}

func TestDriveChord(t *testing.T) {
	for _, tc := range []struct{ chord, want string }{
		{"a", "keyDown 0 0 0 [] a a\nkeyUp 0 0 0 [] a a"},
		{"a*3", "keyDown 0 0 0 [] a a\nkeyDown 0 0 0 [] a a held\nkeyDown 0 0 0 [] a a held\nkeyUp 0 0 0 [] a a"},
		{"escape", "keyDown 0 5 3 [] \x1b \x1b\nkeyUp 0 5 3 [] \x1b \x1b"},
		{"down", "keyDown 1 2 5 [fn] \uf701 \uf701\nkeyUp 1 2 5 [fn] \uf701 \uf701"},
		{"cmd+k", "flags 0 5 5 [cmd]\nkeyDown 0 4 0 [cmd] k k\nkeyUp 0 4 0 [cmd] k k\nflags 0 5 5 []"},
		{"cmd+shift+k", "flags 0 5 5 [cmd]\nflags 0 5 6 [shift cmd]\nkeyDown 0 4 0 [shift cmd] k K\nkeyUp 0 4 0 [shift cmd] k K\nflags 0 5 6 [cmd]\nflags 0 5 5 []"},
		{"ctrl+c", "flags 0 5 9 [ctrl]\nkeyDown 0 0 8 [ctrl] \x03 c\nkeyUp 0 0 8 [ctrl] \x03 c\nflags 0 5 9 []"},
		{"cmd++", "flags 0 5 5 [cmd]\nkeyDown 0 2 4 [shift cmd] + +\nkeyUp 0 2 4 [shift cmd] + +\nflags 0 5 5 []"},
		{"cmd+`", "flags 0 5 5 [cmd]\nkeyDown 0 5 0 [cmd] ` `\nkeyUp 0 5 0 [cmd] ` `\nflags 0 5 5 []"},
	} {
		got, err := driveChord(tc.chord)
		if err != nil || driveLine(got) != tc.want {
			t.Errorf("%s: %v\n%s\nwant\n%s", tc.chord, err, driveLine(got), tc.want)
		}
	}
	for _, bad := range []string{"", "hyper+k", "cmd+nokey", "cmd"} {
		if _, err := driveChord(bad); err == nil {
			t.Errorf("%q was taken", bad)
		}
	}
}

func TestDriveText(t *testing.T) {
	got := driveLine(driveText("aB é\n"))
	want := "keyDown 0 0 0 [] a a\nkeyUp 0 0 0 [] a a\nkeyDown 0 1 1 [shift] B B\nkeyUp 0 1 1 [shift] B B\n" +
		"keyDown 0 4 9 []\nkeyUp 0 4 9 []\nkeyDown 0 0 0 [] é é\nkeyUp 0 0 0 [] é é\nkeyDown 0 3 6 [] \r \r\nkeyUp 0 3 6 [] \r \r"
	if got != want {
		t.Errorf("got\n%q\nwant\n%q", got, want)
	}
}

func TestDrivePage(t *testing.T) {
	w := DriveWindow{Pages: []DrivePage{{ID: "aaaa1", Name: "ok.html"}, {ID: "aaaa2", Hidden: true}, {ID: "bbbb1", Name: "long.go"}}}
	for which, want := range map[string]string{"aaaa1": "aaaa1", "bbbb": "bbbb1", "long.go": "bbbb1", "aaaa": "", "-": "", "bb": "", "gone": ""} {
		if p, err := w.page(which); p.ID != want || (err == nil) != (want != "") {
			t.Errorf("%q: %q, %v; want %q", which, p.ID, err, want)
		}
	}
	if p, err := (DriveWindow{Pages: w.Pages[:2]}).page("-"); err != nil || p.ID != "aaaa1" {
		t.Errorf("the one on screen: %q, %v", p.ID, err)
	}
}

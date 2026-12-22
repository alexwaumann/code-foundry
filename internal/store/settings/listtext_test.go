package settings

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A settings file from before lists had a type reads as it did then, without an issue, and
// only a change by the user rewrites it. What that writes is what an app from before reads.
func TestOldFilesOfTheLists(t *testing.T) {
	const byDefault = ""
	for _, tt := range []struct {
		key, file string // the setting, and its value in the file
		want      string // the value now, byDefault for the default
		saved     string // after a change of another setting; "" when the file no longer sets it
	}{
		{KeySnoozeEvents, `"checks_done review  merged"`, `["checks-done","review","merged"]`, `"checks-done review merged"`},
		{KeySnoozeEvents, `"comment plugin:hello/tick"`, `["comment","plugin:hello/tick"]`, `"comment plugin:hello/tick"`},
		{KeySnoozeEvents, `"none"`, `[]`, `"none"`},
		{KeySnoozeEvents, `""`, byDefault, ""},
		{KeyIncludeIgnored, `".env*,docs/my notes/, none"`, `[".env*","docs/my notes/","none"]`, `".env*, docs/my notes/, none"`},
		{KeyIncludeIgnored, `[".env*", "docs/scratch/"]`, `[".env*","docs/scratch/"]`, `".env*, docs/scratch/"`},
		{KeyIncludeIgnored, `" None "`, `[]`, `"none"`},
		{KeyIncludeIgnored, `[]`, byDefault, ""},
		{KeyFontFamily, `"Iosevka Term, SF Mono"`, `["Iosevka Term","SF Mono"]`, `"Iosevka Term, SF Mono"`},
		{KeyFontFamily, `["Iosevka Term", "SF Mono"]`, `["Iosevka Term","SF Mono"]`, `"Iosevka Term, SF Mono"`},
		{KeyFontFamily, `[]`, byDefault, ""},
		{KeyPluginRegistries, `"o/a https://x.example/index.json,\no/b"`, `["o/a","https://x.example/index.json","o/b"]`, `"o/a, https://x.example/index.json, o/b"`},
		{KeyPluginRegistries, `["o/a", "o/b"]`, `["o/a","o/b"]`, `"o/a, o/b"`},
		{KeyPluginRegistries, `"none"`, `[]`, `"none"`},
		{KeyPausedBackground, `"dashboard, none"`, `["dashboard","none"]`, `"dashboard, none"`},
		{KeyPausedBackground, `"none"`, `["none"]`, `"none"`},
		{KeyPausedBackground, `""`, `[]`, ""},
		{KeyEmberWorkerModels, `"claude-haiku-5-5[1m],claude-opus-5-5[1m]"`, `["claude-haiku-5-5[1m]","claude-opus-5-5[1m]"]`, `"claude-haiku-5-5[1m], claude-opus-5-5[1m]"`},
		{KeyDictationOtherAudio, `"do_nothing"`, "do-nothing", `"do-nothing"`},
		{KeyDictationOtherAudio, `"lower"`, "lower", `"lower"`},
		{KeyLogLevel, `"warn"`, "warning", `"warning"`},
	} {
		t.Run(tt.key+" "+tt.file, func(t *testing.T) {
			f := field(t, tt.key)
			path := filepath.Join(t.TempDir(), FileName)
			old := "[" + f.Group + "]\n" + f.Name() + " = " + tt.file + "\n"
			if err := os.WriteFile(path, []byte(old), 0o600); err != nil {
				t.Fatal(err)
			}
			s := reopen(t, path)
			defer func() { _ = s.Close() }()
			want := tt.want
			if want == byDefault {
				want = f.Default
			}
			if snap := s.Snapshot(); snap.Values[tt.key] != want || len(snap.Issues) > 0 {
				t.Errorf("reads as %s, issues %v; want %s", snap.Values[tt.key], snap.Issues, want)
			}
			if data, _ := os.ReadFile(path); string(data) != old {
				t.Errorf("reading rewrote the file:\n%s", data)
			}
			snap, err := s.Update(t.Context(), map[string]string{KeyFontSize: "15"})
			if err != nil {
				t.Fatal(err)
			}
			data, _ := os.ReadFile(path)
			line := "\n" + f.Name() + " = "
			_, saved, _ := strings.Cut(string(data), line)
			if saved, _, _ = strings.Cut(saved, "\n"); saved != tt.saved {
				t.Errorf("saved as %s, want %s", saved, tt.saved)
			}
			if got := Read(path); got.Appearance.FontSize != 15 {
				t.Errorf("the saved file does not read: %+v", got.Appearance)
			}
			s.reload()
			if got := s.Snapshot(); got.Values[tt.key] != want || got.Revision != snap.Revision {
				t.Errorf("the saved file reads as %s at revision %d, want %s", got.Values[tt.key], got.Revision, want)
			}
		})
	}
}

// A list that the file cannot say is refused, and an empty one resets nothing.
func TestSetLists(t *testing.T) {
	for _, tt := range []struct{ key, value, want, issue string }{
		{key: KeyIncludeIgnored, value: `[]`, want: `[]`},
		{key: KeySnoozeEvents, value: `[]`, want: `[]`},
		{key: KeyPluginRegistries, value: `[]`, want: `[]`},
		{key: KeyPausedBackground, value: `[]`, want: `[]`},
		{key: KeyFontFamily, value: `[]`, issue: "want at least one font"},
		{key: KeyEmberWorkerModels, value: `[]`, issue: "want at least one model id"},
		{key: KeyFontFamily, value: `["A, B"]`, issue: "an item has a comma, which separates items"},
		{key: KeyPluginRegistries, value: `["https://x.example/a b"]`, issue: "a comma or a space"},
		{key: KeyIncludeIgnored, value: `["none"]`, issue: `"none" cannot be the only item`},
		{key: KeyIncludeIgnored, value: `.env*`, issue: `want a list, got ".env*"`},
	} {
		t.Run(tt.key+" "+tt.value, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), FileName)
			s := reopen(t, path)
			defer func() { _ = s.Close() }()
			snap, err := s.Update(t.Context(), map[string]string{tt.key: tt.value})
			if tt.issue != "" {
				if err == nil || !strings.Contains(err.Error(), tt.issue) {
					t.Errorf("err = %v, want %q", err, tt.issue)
				}
				return
			}
			if err != nil || snap.Values[tt.key] != tt.want {
				t.Fatalf("%v, %v; want %s", snap, err, tt.want)
			}
			s.reload()
			if got := s.Snapshot(); got.Values[tt.key] != tt.want || got.Revision != snap.Revision {
				t.Errorf("reads back as %s at revision %d", got.Values[tt.key], got.Revision)
			}
		})
	}
}

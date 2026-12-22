package cleanup

import (
	"slices"
	"strings"
	"testing"
)

func joined(a atoms) string {
	var b strings.Builder
	b.WriteString(a.lead)
	for _, it := range a.items {
		b.WriteString(it.core + it.gap)
	}
	return b.String()
}

func TestCut(t *testing.T) {
	for text, want := range map[string][]string{
		"So—um—the":                        {"So", "um", "the"},
		"嗯，useState很好。":                    {"嗯", "，", "useState", "很", "好", "。"},
		"a--um–b":                          {"a", "um", "b"},
		"--no-verify follow-up":            {"--no-verify", "follow-up"},
		"https://x.test/a--b?q=中 a@b.test": {"https://x.test/a--b?q=中", "a@b.test"},
		"  “hello,”\tworld!  ":             {"“hello,”", "world!"},
		" \t ":                             {},
		"":                                 {},
	} {
		got := cut(text)
		if !slices.Equal(got.cores(), want) {
			t.Errorf("cut(%q) = %q, want %q", text, got.cores(), want)
		}
		if joined(got) != text {
			t.Errorf("cut(%q) loses something: %q", text, joined(got))
		}
	}
	if got := cut("So—um, — the").modelWords(); !slices.Equal(got, []string{"So—", "um, —", "the"}) {
		t.Errorf("model words %q", got)
	}
}

// Every character survives between multibyte neighbours and at each kind of boundary.
func TestCutLosesNothing(t *testing.T) {
	for r := rune(0); r <= 0x10ffff; r++ {
		if r >= 0xd800 && r <= 0xdfff {
			continue
		}
		text := " \t甲" + string(r) + "—x--" + string(r) + "\n"
		if got := joined(cut(text)); got != text {
			t.Fatalf("%U: %q became %q", r, text, got)
		}
	}
}

func TestStaysLower(t *testing.T) {
	for _, tc := range []struct {
		word, next string
		want       bool
	}{
		{"etc.", "", true}, {"npm", "install", true}, {"(kubectl", "", true}, {"git", "status.", true},
		{"git", "--version", true}, {"git", "history", false}, {"cargo", "", false}, {"look", "at", false},
	} {
		if got := staysLower(tc.word, tc.next); got != tc.want {
			t.Errorf("staysLower(%q, %q) = %v", tc.word, tc.next, got)
		}
	}
}

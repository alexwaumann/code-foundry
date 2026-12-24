package textend

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestOf(t *testing.T) {
	lines := func(n int, line string) string { return strings.TrimSuffix(strings.Repeat(line+"\n", n), "\n") }
	tests := []struct {
		name, text string
		want       End // Text only when it is set
		starts     string
		ends       string
	}{
		{name: "nothing", text: " \n\n", want: End{}},
		{name: "short", text: "a\nb\n\n", want: End{Text: "a\nb", Lines: 2, Chars: 3, Shown: 2}},
		{name: "many lines", text: lines(100, "x") + "\nlast", want: End{Lines: 101, Chars: 204, Shown: 40, Cut: true}, ends: "x\nlast"},
		{name: "forty lines", text: lines(40, "x"), want: End{Lines: 40, Chars: 79, Shown: 40}},
		{name: "the characters run out first", text: lines(100, strings.Repeat("y", 399)), want: End{Lines: 100, Chars: 39999, Shown: 10, Cut: true}, starts: "yyy"},
		{name: "a megabyte in one line", text: "{" + strings.Repeat("é", 1<<20) + "}", want: End{Lines: 1, Chars: 1<<20 + 2, Shown: 1, Cut: true}, starts: "{ééé", ends: "ééé}"},
		{name: "long lines", text: lines(20, strings.Repeat("z", 600)), want: End{Lines: 20, Chars: 12019, Shown: 8, Cut: true}, starts: "zzz"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := Of(tt.text)
			if tt.want.Text == "" && got.Lines > 0 {
				tt.want.Text = got.Text
			}
			if got != tt.want {
				t.Errorf("Of = %+v, want %+v", got, tt.want)
			}
			if !strings.HasPrefix(got.Text, tt.starts) || !strings.HasSuffix(got.Text, tt.ends) {
				t.Errorf("text = %.80q … %q", got.Text, got.Text[max(len(got.Text)-80, 0):])
			}
			if n := utf8.RuneCountInString(got.Text); n > MaxChars {
				t.Errorf("%d characters, more than %d", n, MaxChars)
			}
			for _, l := range strings.Split(got.Text, "\n") {
				if n := utf8.RuneCountInString(l); n > MaxLine {
					t.Errorf("a line of %d characters", n)
				}
			}
		})
	}
	if got := Of("a" + strings.Repeat("b", 1_048_575)).Text; !strings.Contains(got, " … [1,048,124 characters left out] … ") {
		t.Errorf("no count of what is left out: %q", got)
	}
}

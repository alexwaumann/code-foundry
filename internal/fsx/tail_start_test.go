package fsx

import (
	"strings"
	"testing"
	"unicode/utf8"
)

// Where the end of a text file begins, for a page's tail read (ReadSlice): at the first line
// that starts in its last bytes, else at the first whole character, never inside one.
func TestTailStart(t *testing.T) {
	tests := []struct {
		name, file string
		max        int
		want       string
	}{
		{name: "first line start in the window", file: "aaaa\nbbbb\ncccc\n", max: 8, want: "cccc\n"},
		{name: "window starts just after a break", file: "aaa\nbbb\n", max: 4, want: "bbb\n"},
		{name: "one byte over", file: "aaaa\nbbbb\ncccc\n", max: 14, want: "bbbb\ncccc\n"},
		{name: "no break: the window", file: "abcdefghij", max: 4, want: "ghij"},
		{name: "only a final break: the window", file: "abcdefghij\n", max: 4, want: "hij\n"},
		{name: "crlf", file: "line1\r\nline2\r\nline3\r\n", max: 9, want: "line3\r\n"},
		{name: "crlf cut between cr and lf", file: "line1\r\nline2\r\nline3\r\n", max: 8, want: "line3\r\n"},
		{name: "two-byte character at the cut", file: "ééééé", max: 5, want: "éé"},
		{name: "four-byte character at the cut", file: "😀😀😀", max: 5, want: "😀"},
		{name: "three-byte character at the cut", file: "x€€€", max: 4, want: "€"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			// The window and the byte before it, as ReadSlice reads them.
			b := []byte(tt.file[len(tt.file)-tt.max-1:])
			got := b[tailStart(b):]
			if string(got) != tt.want {
				t.Errorf("from %q, want %q", got, tt.want)
			}
			if at := len(tt.file) - len(got); tt.file[at-1] != '\n' && !utf8.RuneStart(tt.file[at]) {
				t.Errorf("starts inside a character, after %q", tt.file[at-1])
			}
		})
	}
}

// A read that stopped short is not edited.
func TestNotEditableCut(t *testing.T) {
	if why := notEditable(FileContents{Truncated: true}); !strings.Contains(why, "over 1 MiB") {
		t.Errorf("notEditable(cut) = %q", why)
	}
	if why := notEditable(FileContents{Media: true, Binary: true, MIMEType: "video/mp4"}); !strings.Contains(why, "video or audio") {
		t.Errorf("media: %q", why)
	}
}

func TestMediaType(t *testing.T) {
	media := map[string]string{
		"a.mp4": "video/mp4", "a.M4V": "video/mp4", "a.mov": "video/quicktime", "a.webm": "video/webm",
		"a.mp3": "audio/mpeg", "a.wav": "audio/wav", "a.m4a": "audio/mp4", "a.aac": "audio/aac",
		"a.ogg": "audio/ogg", "a.flac": "audio/flac",
	}
	for name, want := range media {
		if got, ok := MediaType(name); !ok || got != want {
			t.Errorf("MediaType(%q) = %q, %t", name, got, ok)
		}
		if got := DetectMIME(name, nil); got != want {
			t.Errorf("DetectMIME(%q) = %q", name, got)
		}
	}
	for _, name := range []string{"a.txt", "a.png", "mp4", "a.mp4.txt", "a.html"} {
		if _, ok := MediaType(name); ok {
			t.Errorf("MediaType(%q) is media", name)
		}
	}
	// The new text formats read as text.
	for _, name := range []string{"a.csv", "a.tsv", "a.jsonl", "a.ndjson", "a.mmd", "a.mermaid", "a.log", "a.patch", "a.diff"} {
		if got := DetectMIME(name, []byte("x")); !TextMIME(got) {
			t.Errorf("DetectMIME(%q) = %q, not text", name, got)
		}
	}
}

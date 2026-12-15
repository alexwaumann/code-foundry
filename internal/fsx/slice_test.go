package fsx_test

import (
	"bytes"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/internal/fsx"
)

// slices reads all of b from the Next of one slice to the next.
func slices(t *testing.T, name string, b []byte, r fsx.SliceRange) []fsx.Slice {
	t.Helper()
	var out []fsx.Slice
	for {
		s, err := fsx.ReadSlice(bytes.NewReader(b), name, int64(len(b)), r)
		if err != nil {
			t.Fatal(err)
		}
		out = append(out, s)
		if s.Next == 0 {
			return out
		}
		if len(s.Contents) == 0 || s.Next != s.Offset+int64(len(s.Contents)) {
			t.Fatalf("a slice of %d bytes at %d goes on at %d", len(s.Contents), s.Offset, s.Next)
		}
		r.Offset, r.Tail = s.Next, false
	}
}

func TestReadSlice(t *testing.T) {
	const roomy = 1 << 20
	tests := []struct {
		name, file, in string
		at             fsx.SliceRange
		offset, next   int64
		want           string
		binary, text   bool
	}{
		{"all", "a.txt", "hello", fsx.SliceRange{}, 0, 0, "hello", false, true},
		{"empty", "a.txt", "", fsx.SliceRange{}, 0, 0, "", false, true},
		{"empty, no extension", "a", "", fsx.SliceRange{}, 0, 0, "", false, true},
		{"empty image", "a.png", "", fsx.SliceRange{}, 0, 0, "", true, false},
		{"a part", "a.txt", "hello", fsx.SliceRange{Offset: 1, Length: 2}, 1, 3, "el", false, true},
		{"the last part", "a.txt", "hello", fsx.SliceRange{Offset: 3, Length: 2}, 3, 0, "lo", false, true},
		{"at the end", "a.txt", "hello", fsx.SliceRange{Offset: 5}, 5, 0, "", false, true},
		{"past the end", "a.txt", "hello", fsx.SliceRange{Offset: 50}, 5, 0, "", false, true},
		{"cut before a character", "a.txt", "aé€", fsx.SliceRange{Length: 2}, 0, 1, "a", false, true},
		{"cut after a character", "a.txt", "aé€", fsx.SliceRange{Length: 3}, 0, 3, "aé", false, true},
		{"a character longer than length", "a.txt", "€uro", fsx.SliceRange{Length: 1}, 0, 3, "€", false, true},
		{"from inside a character", "a.txt", "€uro", fsx.SliceRange{Offset: 1}, 1, 0, "\x82\xacuro", false, false},
		{"not UTF-8", "a.txt", "caf\xe9 noir", fsx.SliceRange{}, 0, 0, "caf\xe9 noir", false, false},
		{"not UTF-8 in another part", "a.txt", "caf\xe9 noir", fsx.SliceRange{Length: 3}, 0, 3, "caf", false, true},
		{"ends inside a character", "a.txt", "ab\xe2\x82", fsx.SliceRange{}, 0, 2, "ab", false, true},
		{"only the start of a character", "a.txt", "ab\xe2\x82", fsx.SliceRange{Offset: 2}, 2, 0, "\xe2\x82", false, false},
		{"a zero byte", "a.txt", "a\x00b", fsx.SliceRange{}, 0, 0, "a\x00b", true, false},
		{"a later part of a binary file", "a.txt", "\x00bcd", fsx.SliceRange{Offset: 1}, 1, 0, "bcd", true, false},
		{"a binary type", "a.pdf", "%PDF", fsx.SliceRange{Length: 2}, 0, 2, "%P", true, false},
		{"tail", "a.log", "one\ntwo\nthree\n", fsx.SliceRange{Length: 8, Tail: true}, 8, 0, "three\n", false, true},
		{"tail from a line's start", "a.log", "one\ntwo\nthree\n", fsx.SliceRange{Length: 10, Tail: true}, 4, 0, "two\nthree\n", false, true},
		{"tail of one long line", "a.log", "€€€", fsx.SliceRange{Length: 4, Tail: true}, 6, 0, "€", false, true},
		{"tail of a small file", "a.log", "one\ntwo\n", fsx.SliceRange{Length: 100, Tail: true}, 0, 0, "one\ntwo\n", false, true},
		{"tail of a binary file", "a.png", "ab\ncd", fsx.SliceRange{Length: 4, Tail: true}, 1, 0, "b\ncd", true, false},
		{"control characters", "a.txt", strings.Repeat("\x01", 10), fsx.SliceRange{MaxJSON: 32}, 0, 5, strings.Repeat("\x01", 5), false, true},
		{"quotes", "a.txt", strings.Repeat(`"`, 10), fsx.SliceRange{MaxJSON: 12}, 0, 5, strings.Repeat(`"`, 5), false, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if tt.at.MaxJSON == 0 {
				tt.at.MaxJSON = roomy
			}
			s, err := fsx.ReadSlice(strings.NewReader(tt.in), tt.file, int64(len(tt.in)), tt.at)
			if err != nil {
				t.Fatal(err)
			}
			if s.Offset != tt.offset || s.Next != tt.next || string(s.Contents) != tt.want || s.Binary != tt.binary || s.Text != tt.text || s.Size != int64(len(tt.in)) {
				t.Errorf("got %d to %d of %d: %q, binary %v, text %v", s.Offset, s.Next, s.Size, s.Contents, s.Binary, s.Text)
			}
		})
	}
	for _, r := range []fsx.SliceRange{{Offset: -1}, {Length: -1}, {Offset: 1, Tail: true}} {
		if _, err := fsx.ReadSlice(strings.NewReader("x"), "a", 1, r); !errors.Is(err, fsx.ErrInvalidArgument) {
			t.Errorf("%+v: %v", r, err)
		}
	}
}

// A file that changed size since it was opened: what was added is not read, and one that was
// cut ends where it ends.
func TestReadSliceOfAnotherSize(t *testing.T) {
	s, err := fsx.ReadSlice(strings.NewReader("one\ntwo\n"), "a.log", 4, fsx.SliceRange{Tail: true, MaxJSON: 100})
	if err != nil || string(s.Contents) != "one\n" || s.Next != 0 || s.Size != 4 {
		t.Errorf("grown: %+v, %v", s, err)
	}
	s, err = fsx.ReadSlice(strings.NewReader("one\n"), "a.log", 1000, fsx.SliceRange{MaxJSON: 100})
	if err != nil || string(s.Contents) != "one\n" || s.Next != 0 || s.Size != 4 {
		t.Errorf("cut: %+v, %v", s, err)
	}
}

// Whatever is in a file and however it is cut, its slices are its bytes, and each fits.
func TestSlicesAreTheFile(t *testing.T) {
	pieces := []string{"a", "é", "€", "😀", "\n", "\x01", `"`, `\`, " ", "�", "\x7f", "<"}
	rnd := rand.New(rand.NewPCG(1, 2))
	for _, broken := range []bool{false, true} {
		for range 300 {
			var b []byte
			for range rnd.IntN(60) {
				b = append(b, pieces[rnd.IntN(len(pieces))]...)
				if broken && rnd.IntN(8) == 0 {
					b = append(b, "\xff\xe2\x82\xc3"[rnd.IntN(4)])
				}
			}
			r := fsx.SliceRange{Length: int64(1 + rnd.IntN(9)), MaxJSON: 12 + rnd.IntN(30)}
			var got []byte
			for _, s := range slices(t, "a.txt", b, r) {
				got = append(got, s.Contents...)
				if !s.Text {
					if utf8.Valid(b) {
						t.Fatalf("%q at %d is not text", s.Contents, s.Offset)
					}
					continue
				}
				var j bytes.Buffer
				enc := json.NewEncoder(&j)
				enc.SetEscapeHTML(false)
				if err := enc.Encode(string(s.Contents)); err != nil || j.Len()-1 > r.MaxJSON && utf8.RuneCount(s.Contents) > 1 {
					t.Fatalf("%q takes %d bytes of %d, %v", s.Contents, j.Len()-1, r.MaxJSON, err)
				}
			}
			if !bytes.Equal(got, b) {
				t.Fatalf("%+v of %q gave %q", r, b, got)
			}
		}
	}
}

package fsx

import (
	"errors"
	"fmt"
	"io"
	"unicode/utf8"
)

// MaxSliceBytes is the most of a file that ReadSlice reads at once.
const MaxSliceBytes = 1 << 20

// SliceRange is the part of a file that ReadSlice is asked for.
type SliceRange struct {
	Offset int64
	// Length is the most bytes to read. Zero means MaxSliceBytes, which is also the most.
	Length int64
	// Tail: the last Length bytes, for text from a line start (tailStart), in place of Offset.
	Tail bool
	// MaxJSON is the most bytes that text may take as a JSON string. At least a few dozen.
	MaxJSON int
}

// Slice is a part of a file.
type Slice struct {
	Offset   int64
	Contents []byte
	// Next is where the part after this one begins: 0 when this one ends the file.
	Next int64
	// Size is the file's, as ReadSlice was told, or less if it was cut meanwhile.
	Size int64
	// Binary: the file is none a viewer shows as text, as ReadFile says it. It is the same for
	// every part of a file.
	Binary bool
	// Text: the file is text and Contents are valid UTF-8.
	Text bool
}

// ReadSlice reads a part of the file f, which is named name and has size bytes. What is
// beyond size, as it grew since, is not read. The slices from an offset on, each from the
// Next of the one before, are the file's bytes from there on, exactly: text is cut between
// two characters, and a part of a text file that is not valid UTF-8 comes as it is. A slice
// is empty only at the end of the file, or for a Tail without a whole character in it.
func ReadSlice(f io.ReaderAt, name string, size int64, r SliceRange) (Slice, error) {
	if r.Offset < 0 || r.Length < 0 || (r.Tail && r.Offset != 0) {
		return Slice{}, fmt.Errorf("%w: offset and length are not negative, and tail takes no offset", ErrInvalidArgument)
	}
	length := r.Length
	if length == 0 || length > MaxSliceBytes {
		length = MaxSliceBytes
	}
	head, err := readAt(f, 0, min(size, BinarySniff))
	if err != nil {
		return Slice{}, err
	}
	out := Slice{Offset: min(r.Offset, size), Size: size, Binary: LooksBinary(head) || !TextMIME(DetectMIME(name, head))}
	if r.Tail && size > length {
		out.Offset = size - length
		if !out.Binary {
			b, err := readAt(f, out.Offset-1, length+1)
			if err != nil {
				return Slice{}, err
			}
			out.Offset += int64(tailStart(b)) - 1
		}
	}
	// A little more than asked shows whether the part ends inside a character.
	b, err := readAt(f, out.Offset, min(size-out.Offset, length+utf8.UTFMax))
	if err != nil {
		return Slice{}, err
	}
	end := min(int(length), len(b))
	if !out.Binary {
		if n := textEnd(b, end, r.MaxJSON); utf8.Valid(b[:n]) {
			end, out.Text = n, true
		}
	}
	out.Contents = b[:end]
	if int64(len(b)) < min(size-out.Offset, length+utf8.UTFMax) {
		out.Size = out.Offset + int64(len(b)) // the file was cut
	}
	if next := out.Offset + int64(end); next < out.Size {
		out.Next = next
	}
	return out, nil
}

// readAt reads n bytes of f at off, or fewer where it ends.
func readAt(f io.ReaderAt, off, n int64) ([]byte, error) {
	b := make([]byte, n)
	m, err := f.ReadAt(b, off)
	if err != nil && !errors.Is(err, io.EOF) {
		return nil, err
	}
	return b[:m], nil
}

// textEnd is where a slice of the text b ends: at end at the latest, between two characters,
// and before the text takes more than maxJSON bytes as a JSON string. It has at least one
// character, even one that is longer than end. The start of a character that the file ends
// in is left for a slice of its own, which is not valid, unlike all the text before it.
func textEnd(b []byte, end, maxJSON int) int {
	at, cost := 0, 2
	for at < end && (at == 0 || utf8.FullRune(b[at:])) {
		c, n := utf8.DecodeRune(b[at:])
		cost += jsonBytes(c, n)
		if at > 0 && (at+n > end || cost > maxJSON) {
			break
		}
		at += n
	}
	return at
}

// jsonBytes is how much the character c, of n bytes, takes in a JSON string at most.
func jsonBytes(c rune, n int) int {
	switch {
	case c == '\n' || c == '\t' || c == '\r' || c == '"' || c == '\\':
		return 2
	case c < ' ', c == ' ', c == ' ':
		return len(`\u0000`)
	case c == utf8.RuneError:
		return len(`�`)
	}
	return n
}

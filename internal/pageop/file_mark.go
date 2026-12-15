package pageop

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"

	"github.com/alexwaumann/code-foundry/internal/fsx"
)

// markBytes is the most that a mark stands for, so the most that a read with one costs
// beside the part itself.
const markBytes = fsx.MaxSliceBytes

// mark stands for size bytes of a file at offset, which a page was given. A file's revision
// cannot say whether it grew or was written anew: both change its size and its time, and an
// edit in place keeps its inode. So a mark has a hash of the bytes, and they are read again.
type mark struct {
	offset, size int64
	sum          string
}

// errNotThere is a file that does not have a mark's bytes any more.
var errNotThere = errors.New("the file was written anew")

func (m mark) end() int64 { return m.offset + m.size }

func (m mark) String() string { return fmt.Sprintf("%d.%d.%s", m.offset, m.size, m.sum) }

// markOf is the mark for a part at offset and the bytes known to be right before it, of
// which it keeps the last markBytes.
func markOf(offset int64, before, part []byte) mark {
	if most := max(0, markBytes-len(part)); len(before) > most {
		before = before[len(before)-most:]
	}
	h := sha256.New()
	_, _ = h.Write(before)
	_, _ = h.Write(part)
	return mark{offset: offset - int64(len(before)), size: int64(len(before) + len(part)), sum: hex.EncodeToString(h.Sum(nil)[:16])}
}

// parseMark reads what a page gives back. "" is the mark of nothing, at the start of a file.
func parseMark(s string) (mark, error) {
	var m mark
	if s == "" {
		return markOf(0, nil, nil), nil
	}
	// Sscanf takes a little more than String makes, so compare.
	_, err := fmt.Sscanf(s, "%d.%d.%s", &m.offset, &m.size, &m.sum)
	if err != nil || m.String() != s || m.offset < 0 || m.size < 0 || m.size > markBytes || m.end() < 0 {
		return mark{}, errors.New("after is not the mark of a part")
	}
	return m, nil
}

// bytes are m's in f, or errNotThere.
func (m mark) bytes(f io.ReaderAt) ([]byte, error) {
	b := make([]byte, m.size)
	if n, err := f.ReadAt(b, m.offset); err != nil && !errors.Is(err, io.EOF) {
		return nil, err
	} else if n < len(b) || markOf(m.offset, nil, b) != m {
		return nil, errNotThere
	}
	return b, nil
}

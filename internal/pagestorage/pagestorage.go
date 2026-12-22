// Package pagestorage is the file a page's cf.storage is kept in: one JSON object (key →
// the value's JSON text) in <dir>/storage.json, at most Max bytes, written atomically. Each
// page file has its own (internal/store/page, docs/notes/page-storage-per-file.md); each
// thread still has the one its pages shared before (internal/store/thread,
// docs/notes/bridge-fix-storage.md), read by an older GUI. The caller serializes reads and
// writes of one directory.
package pagestorage

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
)

const (
	// Max caps one storage, as the file it is written to.
	Max = 256 << 10
	// KeyMax caps a key's length in bytes.
	KeyMax = 1024
	// File is the storage's file name in its directory.
	File = "storage.json"
)

// ErrInvalid is a key, a value or a size the storage refuses; nothing is written then.
var ErrInvalid = errors.New("invalid page storage")

// ErrFull is for a value that does not fit with what the storage holds; nothing is written.
var ErrFull = errors.New("page storage is full")

// Check refuses an empty or too long key, or a value (when set) that is not JSON.
func Check(key string, value *string) error {
	switch {
	case key == "":
		return fmt.Errorf("%w: page storage needs a key", ErrInvalid)
	case len(key) > KeyMax:
		return fmt.Errorf("%w: page storage keys are at most %d bytes", ErrInvalid, KeyMax)
	case value != nil && !json.Valid([]byte(*value)):
		return fmt.Errorf("%w: page storage value for %q is not JSON", ErrInvalid, key)
	}
	return nil
}

// Read reads dir's storage; empty when there is none (or dir is ""). A file that does not
// parse (written by hand) is logged with what and read as empty, so the next write
// replaces it.
func Read(dir string, log *slog.Logger, what ...any) (map[string]json.RawMessage, error) {
	vals := map[string]json.RawMessage{}
	if dir == "" {
		return vals, nil
	}
	b, err := os.ReadFile(filepath.Join(dir, File))
	if errors.Is(err, os.ErrNotExist) {
		return vals, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(b, &vals); err != nil {
		log.Warn("a page storage does not parse; starting it empty", append(what, "err", err)...)
		return map[string]json.RawMessage{}, nil
	}
	// A literal null parses into a nil map. The next Set must still be able to write.
	if vals == nil {
		vals = map[string]json.RawMessage{}
	}
	return vals, nil
}

// Set sets key to value in dir's storage, or removes it when value is nil, and returns
// the storage after; per names the owner in the full message ("thread", "page"). The key
// and value must have passed Check. ErrFull when the storage would grow over Max.
func Set(dir, key string, value *string, per string, log *slog.Logger, what ...any) (map[string]string, error) {
	vals, err := Read(dir, log, what...)
	if err != nil {
		return nil, err
	}
	if value == nil {
		if _, ok := vals[key]; !ok {
			return Text(vals), nil
		}
		delete(vals, key)
	} else {
		vals[key] = json.RawMessage(*value)
	}
	b, err := json.Marshal(vals)
	if err != nil {
		return nil, err
	}
	if value != nil && len(b) > Max {
		return nil, fmt.Errorf("%w (%d KiB per %s); remove something first", ErrFull, Max>>10, per)
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	if err := WriteAtomic(filepath.Join(dir, File), b); err != nil {
		return nil, err
	}
	return Text(vals), nil
}

// SetLatest is Set for a storage that makes room by itself. Its file holds the members in the
// order they were last set, so when value does not fit, it drops the ones set longest ago that
// may go. A file that Set wrote has them in another order, and is read the same.
func SetLatest(dir, key string, value *string, mayGo func(key string, value json.RawMessage) bool, per string, log *slog.Logger, what ...any) error {
	vals, err := Read(dir, log, what...)
	if err != nil {
		return err
	}
	if _, ok := vals[key]; !ok && value == nil {
		return nil
	}
	keys := slices.DeleteFunc(order(dir, vals), func(k string) bool { return k == key })
	delete(vals, key)
	if value != nil {
		keys, vals[key] = append(keys, key), json.RawMessage(*value)
	}
	b := encode(keys, vals)
	if value != nil && len(b) > Max {
		size := len(b)
		keys = slices.DeleteFunc(keys, func(k string) bool {
			if size <= Max || k == key || !mayGo(k, vals[k]) {
				return false
			}
			size -= len(member(k, vals[k])) + 1
			return true
		})
		if b = encode(keys, vals); len(b) > Max {
			return fmt.Errorf("%w (%d KiB per %s); remove something first", ErrFull, Max>>10, per)
		}
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	return WriteAtomic(filepath.Join(dir, File), b)
}

// order is the keys of vals in the order dir's file has them.
func order(dir string, vals map[string]json.RawMessage) []string {
	b, _ := os.ReadFile(filepath.Join(dir, File))
	d := json.NewDecoder(bytes.NewReader(b))
	_, _ = d.Token()
	keys := make([]string, 0, len(vals))
	seen := map[string]bool{}
	for d.More() {
		k, err := d.Token()
		var v json.RawMessage
		if err != nil || d.Decode(&v) != nil {
			break
		}
		if name, _ := k.(string); vals[name] != nil && !seen[name] {
			seen[name], keys = true, append(keys, name)
		}
	}
	return keys
}

func encode(keys []string, vals map[string]json.RawMessage) []byte {
	out := []byte{'{'}
	for i, k := range keys {
		if i > 0 {
			out = append(out, ',')
		}
		out = append(out, member(k, vals[k])...)
	}
	return append(out, '}')
}

func member(key string, value json.RawMessage) []byte {
	b, _ := json.Marshal(key)
	return append(append(b, ':'), value...)
}

// Text is the storage as key → the value's JSON text.
func Text(vals map[string]json.RawMessage) map[string]string {
	out := make(map[string]string, len(vals))
	for k, v := range vals {
		out[k] = string(v)
	}
	return out
}

// WriteAtomic writes b to path through a temp file in the same directory and a rename,
// so a crash never leaves half a file.
func WriteAtomic(path string, b []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	defer func() { _ = os.Remove(tmp) }() // a no-op after the rename
	if _, err := f.Write(b); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

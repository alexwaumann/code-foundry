package theme

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strings"
)

// unknown is what a stored theme file holds that this version of the app does not know: the
// keys of the file, of its base and of its terminal, and the pins of slots it does not have.
// A later release may have written them, and the file comes back to this one on a second Mac
// or after a downgrade. Nothing here reads them; they are only written again. It is never
// changed once its File is parsed, so copies of a File share it.
type unknown struct {
	file, base, terminal map[string]json.RawMessage
	pins                 map[string]string
}

// fileForm is a File as it is read: with the name createdBy had before 1.0.
type fileForm struct {
	plainFile
	OldCreatedBy string `json:"created_by"`
}

// plainFile is File without its UnmarshalJSON.
type plainFile File

func (r fileForm) file() File {
	f := File(r.plainFile)
	if f.CreatedBy == "" {
		f.CreatedBy = r.OldCreatedBy
	}
	return f
}

// UnmarshalJSON reads both names of createdBy: the theme cards in transcripts hold files as
// they were saved. It checks nothing; ParseFile and ParseStored do.
func (f *File) UnmarshalJSON(data []byte) error {
	var form fileForm
	if err := json.Unmarshal(data, &form); err != nil {
		return err
	}
	*f = form.file()
	return nil
}

var (
	fileKeys     = append(jsonKeys(reflect.TypeFor[File]()), "created_by")
	baseKeys     = jsonKeys(reflect.TypeFor[Base]())
	terminalKeys = jsonKeys(reflect.TypeFor[Terminal]())
)

// jsonKeys is the JSON names of t's fields.
func jsonKeys(t reflect.Type) []string {
	var out []string
	for f := range t.Fields() {
		if name, _, _ := strings.Cut(f.Tag.Get("json"), ","); name != "" {
			out = append(out, name)
		}
	}
	return out
}

// unknownKeys is what data, a file that decoded, holds beyond the keys above, with a note
// for each; nil when there is nothing.
func unknownKeys(data []byte) (*unknown, []string) {
	var notes []string
	// pick returns the object's values, and those of them whose key is not known. As the
	// decoder does, it takes a known key in any case.
	pick := func(obj json.RawMessage, where string, known []string) (all, rest map[string]json.RawMessage) {
		if json.Unmarshal(obj, &all) != nil {
			return nil, nil
		}
		for _, k := range slices.Sorted(maps.Keys(all)) {
			if slices.ContainsFunc(known, func(n string) bool { return strings.EqualFold(n, k) }) {
				continue
			}
			if rest == nil {
				rest = map[string]json.RawMessage{}
			}
			rest[k] = all[k]
			notes = append(notes, fmt.Sprintf("ignored the key %q: this version does not know it (it stays in the file)", where+k))
		}
		return all, rest
	}
	object := func(m map[string]json.RawMessage, key string) json.RawMessage {
		for k, v := range m {
			if strings.EqualFold(k, key) {
				return v
			}
		}
		return nil
	}
	var u unknown
	var file, base map[string]json.RawMessage
	file, u.file = pick(data, "", fileKeys)
	base, u.base = pick(object(file, "base"), "base.", baseKeys)
	_, u.terminal = pick(object(base, "terminal"), "base.terminal.", terminalKeys)
	if len(notes) == 0 {
		return nil, nil
	}
	return &u, notes
}

// keepPin keeps the pin of a slot this version does not have. Only for a File being parsed.
func (f *File) keepPin(slot, value string) {
	if f.unknown == nil {
		f.unknown = &unknown{}
	}
	if f.unknown.pins == nil {
		f.unknown.pins = map[string]string{}
	}
	f.unknown.pins[slot] = value
}

// WithUnknownOf is f with what the first of from holds that this version does not know, if
// any does (a File from ParseFile has nothing of the kind). A file that would grow past
// MaxFileBytes with it goes without: it must read again.
func (f File) WithUnknownOf(from ...File) File {
	f.unknown = nil
	for _, o := range from {
		if o.unknown == nil {
			continue
		}
		f.unknown = o.unknown
		if len(f.MarshalStored()) > MaxFileBytes {
			f.unknown = nil
		}
		break
	}
	return f
}

// MarshalStored is the file as the themes directory holds it: Marshal, and after the keys of
// each object those of it that this version does not know.
func (f File) MarshalStored() []byte {
	u := f.unknown
	if u == nil {
		return f.Marshal()
	}
	terminal := withKeys(f.Base.Terminal, u.terminal)
	base := withKeys(struct {
		Base
		Terminal json.RawMessage `json:"terminal"`
	}{f.Base, terminal}, u.base)
	if len(u.pins) > 0 {
		pins := maps.Clone(u.pins)
		maps.Copy(pins, f.Overrides)
		f.Overrides = pins
	}
	file := withKeys(struct {
		plainFile
		Base json.RawMessage `json:"base"`
	}{plainFile(f), base}, u.file)
	var out bytes.Buffer
	if json.Indent(&out, file, "", "  ") != nil {
		return f.Marshal()
	}
	out.WriteByte('\n')
	return out.Bytes()
}

// withKeys is v, a struct with at least one field, as a JSON object with keys after its own.
func withKeys(v any, keys map[string]json.RawMessage) json.RawMessage {
	b, err := json.Marshal(v)
	if err != nil || len(keys) == 0 {
		return b
	}
	k, err := json.Marshal(keys)
	if err != nil {
		return b
	}
	b[len(b)-1] = ','
	return append(b, k[1:]...)
}

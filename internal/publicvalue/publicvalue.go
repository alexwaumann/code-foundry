// Package publicvalue spells the app's own enums as the public contract does, and reads them
// back. Pages, plugins, flags and wakes say "attention" and "checks-done", while the protobuf
// messages, the stores and the database keep the names they always had: what is stored is never
// rewritten, so every value is translated where it leaves the app or comes in.
//
// The rule is the same for all of them: without the name of the type, in lower case, with
// hyphens. What the contract calls by another word is in others and otherWords.
package publicvalue

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"slices"
	"strconv"
	"strings"
	"sync"

	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protoreflect"
)

// others are the values that have another word in the contract than in their name.
var others = map[protoreflect.Name]string{
	"THREAD_STATUS_NEEDS_ATTENTION": "attention",
	"TOOL_CALL_STATUS_ERROR":        "failed",
	"SEARCH_STATUS_STOPPED":         "cancelled",
	"DICTATION_END_REASON_ERROR":    "failed",
	"PLUGIN_DEV_BUILD_STATE_OK":     "done",
	// As flags, when facts and the names of operations call it.
	"THREAD_SUBSCRIPTION_TARGET_PULL_REQUEST": "pr",

	"DIFF_SIDE_LEFT":  "base",
	"DIFF_SIDE_RIGHT": "head",
	// Zero means something here: it is of a public marketplace.
	"SKILL_TIER_UNSPECIFIED": "public",
}

// otherWords are the words of the stores that the contract spells or calls otherwise.
var otherWords = map[string]string{
	"canceled":        "cancelled",
	"followup":        "follow-up",
	"needs":           "attention",
	"needs-attention": "attention",
	"pull-request":    "pr",
	"succeeded":       "done",
}

// Of is v as the contract has it. It is "" for a value that stands for none, which is left out,
// and for one that this version does not know.
func Of(v protoreflect.Enum) string {
	return words(v.Descriptor())[v.Number()]
}

// Parse is the value that Of spells as word, or the one for none.
func Parse[E interface {
	~int32
	protoreflect.Enum
}](word string) E {
	for n, w := range words(E(0).Descriptor()) {
		if w == word && word != "" {
			return E(n)
		}
	}
	return 0
}

var toHyphens = strings.NewReplacer("_", "-", " ", "-")

// Word is a word of one of the stores as the contract has it: "checks_done" is "checks-done",
// GitHub's "TIMED_OUT" is "timed-out" and "daemon stopped" is "daemon-stopped".
func Word[S ~string](stored S) string {
	w := toHyphens.Replace(strings.ToLower(string(stored)))
	if other, ok := otherWords[w]; ok {
		return other
	}
	return w
}

// Words is Word for each of a list.
func Words[S ~string](stored []S) []string {
	out := make([]string, len(stored))
	for i, s := range stored {
		out[i] = Word(s)
	}
	return out
}

// Stored is the one of words that Word spells as word. A word that is none of theirs is not
// translated, so that the store can refuse it.
func Stored[S ~string](word string, words []S) S {
	for _, w := range words {
		if Word(w) == word {
			return w
		}
	}
	return S(word)
}

var known sync.Map // protoreflect.FullName → map[protoreflect.EnumNumber]string

// words are an enum's values in the contract's words, "" for one that stands for none.
func words(d protoreflect.EnumDescriptor) map[protoreflect.EnumNumber]string {
	if w, ok := known.Load(d.FullName()); ok {
		return w.(map[protoreflect.EnumNumber]string)
	}
	values := d.Values()
	// Every enum of ours has TYPE_UNSPECIFIED as its first value.
	prefix := strings.TrimSuffix(string(values.Get(0).Name()), "UNSPECIFIED")
	out := make(map[protoreflect.EnumNumber]string, values.Len())
	for i := range values.Len() {
		v := values.Get(i)
		word, other := others[v.Name()]
		if !other && v.Number() != 0 {
			word = Word(strings.TrimPrefix(string(v.Name()), prefix))
		}
		out[v.Number()] = word
	}
	known.Store(d.FullName(), out)
	return out
}

// commitsSource is the one text in a message for pages that holds one of a closed set and can
// hold none of it.
const commitsSource protoreflect.FullName = "codefoundry.v1.ActivityStats.commits_source"

// JSON is a message as the contract has it: every field, also one with its zero value, with
// the enums in the contract's words and left out where they say nothing. Equal messages give
// equal bytes.
func JSON(m proto.Message) (json.RawMessage, error) {
	return appendMessage(nil, m.ProtoReflect())
}

func appendMessage(b []byte, m protoreflect.Message) ([]byte, error) {
	d := m.Descriptor()
	if d.ParentFile().Package() == "google.protobuf" {
		raw, err := protojson.Marshal(m.Interface()) // a time is a text
		return append(b, raw...), err
	}
	b = append(b, '{')
	first := true
	var err error
	fields := d.Fields()
	for i := range fields.Len() {
		f := fields.Get(i)
		if f.HasPresence() && !m.Has(f) {
			continue
		}
		if f.Kind() == protoreflect.EnumKind && f.Cardinality() != protoreflect.Repeated && words(f.Enum())[m.Get(f).Enum()] == "" {
			continue
		}
		if f.FullName() == commitsSource && m.Get(f).String() == "" {
			continue
		}
		if !first {
			b = append(b, ',')
		}
		first = false
		b = appendText(b, f.JSONName())
		b = append(b, ':')
		if b, err = appendField(b, f, m.Get(f)); err != nil {
			return nil, err
		}
	}
	return append(b, '}'), nil
}

func appendField(b []byte, f protoreflect.FieldDescriptor, v protoreflect.Value) ([]byte, error) {
	var err error
	switch {
	case f.IsList():
		b = append(b, '[')
		for i := range v.List().Len() {
			if i > 0 {
				b = append(b, ',')
			}
			if b, err = appendValue(b, f, v.List().Get(i)); err != nil {
				return nil, err
			}
		}
		return append(b, ']'), nil
	case f.IsMap():
		keys := make([]string, 0, v.Map().Len())
		for k := range v.Map().Range {
			keys = append(keys, k.String())
		}
		slices.Sort(keys)
		b = append(b, '{')
		for i, k := range keys {
			if i > 0 {
				b = append(b, ',')
			}
			b = append(appendText(b, k), ':')
			if b, err = appendValue(b, f.MapValue(), v.Map().Get(protoreflect.ValueOfString(k).MapKey())); err != nil {
				return nil, err
			}
		}
		return append(b, '}'), nil
	}
	return appendValue(b, f, v)
}

func appendValue(b []byte, f protoreflect.FieldDescriptor, v protoreflect.Value) ([]byte, error) {
	switch f.Kind() {
	case protoreflect.MessageKind, protoreflect.GroupKind:
		return appendMessage(b, v.Message())
	case protoreflect.EnumKind:
		return appendText(b, words(f.Enum())[v.Enum()]), nil
	case protoreflect.StringKind:
		return appendText(b, v.String()), nil
	case protoreflect.BytesKind:
		return append(base64.StdEncoding.AppendEncode(append(b, '"'), v.Bytes()), '"'), nil
	case protoreflect.BoolKind:
		return strconv.AppendBool(b, v.Bool()), nil
	case protoreflect.Int64Kind, protoreflect.Sint64Kind, protoreflect.Sfixed64Kind,
		protoreflect.Uint64Kind, protoreflect.Fixed64Kind: // as text, as protojson has them
		return append(append(append(b, '"'), v.String()...), '"'), nil
	case protoreflect.FloatKind, protoreflect.DoubleKind:
		raw, err := json.Marshal(v.Interface()) // not for NaN, which JSON has no number for
		return append(b, raw...), err
	}
	return append(b, v.String()...), nil
}

// appendText writes s as JSON, without the escapes that only HTML needs: a patch is full of <.
func appendText(b []byte, s string) []byte {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(s) // a string always can
	return append(b, bytes.TrimSuffix(buf.Bytes(), []byte("\n"))...)
}

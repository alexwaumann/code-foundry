package cleanup

import (
	"encoding/json"
	"slices"
	"testing"
)

// tinyTokenizer is a byte-level tokenizer in which each byte's character is its own id, and
// that knows "he", "hel", "lo" and "hello".
func tinyTokenizer(prefixSpace bool) []byte {
	vocab := map[string]int{}
	for b, ch := range byteChars() {
		vocab[string(ch)] = b
	}
	for i, token := range []string{"he", "hel", "lo", "hello"} {
		vocab[token] = 256 + i
	}
	var added []map[string]any
	for i, token := range []string{
		"[CLS]", "[SEP]", "[MASK]", "<asr:qwen3>", "<asr:apple>", "<asr:parakeet>", "<style:prose>", "<style:casual>",
	} {
		added = append(added, map[string]any{"id": 260 + i, "content": token})
	}
	b, err := json.Marshal(map[string]any{
		"added_tokens":  added,
		"normalizer":    map[string]any{"type": "NFC"},
		"pre_tokenizer": map[string]any{"type": "ByteLevel", "add_prefix_space": prefixSpace, "use_regex": true},
		"model": map[string]any{
			"type": "BPE", "vocab": vocab, "merges": [][2]string{{"h", "e"}, {"he", "l"}, {"l", "o"}, {"hel", "lo"}},
		},
	})
	if err != nil {
		panic(err)
	}
	return b
}

func tiny(t *testing.T) *bpe {
	t.Helper()
	b, err := parseBPE(tinyTokenizer(false))
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestWordTokens(t *testing.T) {
	b := tiny(t)
	for word, want := range map[string][]int32{
		"hello":         {259},
		"helo":          {257, 'o'},
		"hello's,":      {259, '\'', 's', ','},
		"e\u0301":       {0xC3, 0xA9}, // composed to é first
		"hello[MASK]lo": {259, 262, 258},
		"":              nil,
	} {
		if got := b.word(word); !slices.Equal(got, want) {
			t.Errorf("word(%q) = %v, want %v", word, got, want)
		}
	}
}

func TestWindows(t *testing.T) {
	b := tiny(t)
	words := []string{"hello", "helo", "hello", "lo"}
	got := b.windows(words, 5, nil, 0)
	want := []window{
		{start: 0, ids: []int32{260, 259, 257, 'o', 261}, first: []int{1, 2}},
		{start: 2, ids: []int32{260, 259, 258, 261}, first: []int{1, 2}},
	}
	if !slices.EqualFunc(got, want, func(a, b window) bool {
		return a.start == b.start && slices.Equal(a.ids, b.ids) && slices.Equal(a.first, b.first)
	}) {
		t.Errorf("windows %+v, want %+v", got, want)
	}
	if got := b.windows(nil, 512, nil, 0); len(got) != 0 {
		t.Errorf("windows of nothing: %+v", got)
	}
	// The next window starts with words of the last one, but always gets further.
	starts := []int{}
	for _, w := range b.windows([]string{"lo", "lo", "lo", "lo", "lo", "lo"}, 6, []int32{263}, 2) {
		starts = append(starts, w.start)
	}
	if !slices.Equal(starts, []int{0, 1, 2, 3}) {
		t.Errorf("windows start at %v", starts)
	}
	if got := b.windows([]string{"helohelohelo"}, 5, nil, 0); len(got[0].ids) != 5 {
		t.Errorf("a word longer than a window: %+v", got)
	}
}

func TestTokenizerRefused(t *testing.T) {
	for name, data := range map[string][]byte{"a space before words": tinyTokenizer(true), "empty": []byte("{}"), "damaged": []byte("{")} {
		if _, err := parseBPE(data); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

package cleanup

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"

	unicodenorm "golang.org/x/text/unicode/norm"
)

// pieceRE is GPT-2's pre-tokenizer pattern without its white-space branches: a word holds
// no white space.
var pieceRE = regexp.MustCompile(`'s|'t|'re|'ve|'m|'ll|'d|\p{L}+|\p{N}+|[^\s\p{L}\p{N}]+`)

// bpe is the model's tokenizer: Hugging Face's byte-level BPE, read from tokenizer.json.
// The model was trained on words given one at a time, without a space before them, so each
// word is encoded on its own and read at its first token.
type bpe struct {
	merges map[[2]int32]merge
	bytes  [256]int32 // the id of each byte's character, -1 for one the vocabulary leaves out
	added  []addedToken
	cls    int32
	sep    int32
}

type merge struct {
	rank int
	id   int32
}

type addedToken struct {
	ID      int32  `json:"id"`
	Content string `json:"content"`
}

// byteChars is GPT-2's map from bytes to printable characters.
func byteChars() [256]rune {
	var chars [256]rune
	next := rune(256)
	for b := range chars {
		if b >= '!' && b <= '~' || b >= 0xA1 && b <= 0xAC || b >= 0xAE {
			chars[b] = rune(b)
			continue
		}
		chars[b] = next
		next++
	}
	return chars
}

// parseBPE reads a tokenizer.json, refusing any it would not encode the way the model was
// trained.
func parseBPE(data []byte) (*bpe, error) {
	var f struct {
		AddedTokens []addedToken `json:"added_tokens"`
		Normalizer  *struct {
			Type string `json:"type"`
		} `json:"normalizer"`
		PreTokenizer *struct {
			Type           string `json:"type"`
			AddPrefixSpace bool   `json:"add_prefix_space"`
			UseRegex       *bool  `json:"use_regex"`
		} `json:"pre_tokenizer"`
		Model struct {
			Type   string           `json:"type"`
			Vocab  map[string]int32 `json:"vocab"`
			Merges [][2]string      `json:"merges"`
		} `json:"model"`
	}
	if err := json.Unmarshal(data, &f); err != nil {
		return nil, fmt.Errorf("read the tokenizer: %w", err)
	}
	pre := f.PreTokenizer
	switch {
	case f.Model.Type != "BPE":
		return nil, errors.New("the tokenizer's model is not supported")
	case f.Normalizer != nil && f.Normalizer.Type != "NFC":
		return nil, errors.New("the tokenizer's normalizer is not supported")
	case pre == nil || pre.Type != "ByteLevel" || pre.AddPrefixSpace || pre.UseRegex != nil && !*pre.UseRegex:
		return nil, errors.New("the tokenizer's pre-tokenizer is not supported")
	}
	vocab := f.Model.Vocab
	t := &bpe{merges: make(map[[2]int32]merge, len(f.Model.Merges))}
	for b, ch := range byteChars() {
		id, ok := vocab[string(ch)]
		if !ok {
			// Bytes valid UTF-8 never holds may be missing.
			if b < 0x80 {
				return nil, errors.New("the tokenizer is missing a byte")
			}
			id = -1
		}
		t.bytes[b] = id
	}
	for rank, m := range f.Model.Merges {
		left, okLeft := vocab[m[0]]
		right, okRight := vocab[m[1]]
		id, ok := vocab[m[0]+m[1]]
		pair := [2]int32{left, right}
		if _, seen := t.merges[pair]; okLeft && okRight && ok && !seen {
			t.merges[pair] = merge{rank, id}
		}
	}
	for _, a := range f.AddedTokens {
		if strings.TrimSpace(a.Content) != "" {
			t.added = append(t.added, a)
		}
	}
	// The longest first, so that it wins where two start together.
	slices.SortStableFunc(t.added, func(a, b addedToken) int { return len(b.Content) - len(a.Content) })
	var err error
	if t.cls, err = t.special("[CLS]"); err != nil {
		return nil, err
	}
	if t.sep, err = t.special("[SEP]"); err != nil {
		return nil, err
	}
	return t, nil
}

func (t *bpe) special(name string) (int32, error) {
	for _, a := range t.added {
		if a.Content == name {
			return a.ID, nil
		}
	}
	return 0, fmt.Errorf("the tokenizer has no %s", name)
}

// word is one word's token ids.
func (t *bpe) word(word string) []int32 {
	var ids []int32
	for rest := unicodenorm.NFC.String(word); rest != ""; {
		first, token := -1, addedToken{}
		for _, a := range t.added {
			if i := strings.Index(rest, a.Content); i >= 0 && (first < 0 || i < first) {
				first, token = i, a
			}
		}
		if first < 0 {
			return t.text(ids, rest)
		}
		ids = append(t.text(ids, rest[:first]), token.ID)
		rest = rest[first+len(token.Content):]
	}
	return ids
}

func (t *bpe) text(ids []int32, text string) []int32 {
	for _, piece := range pieceRE.FindAllString(text, -1) {
		ids = append(ids, t.piece(piece)...)
	}
	return ids
}

// piece merges a piece's bytes, the lowest rank first and the leftmost of equal ranks.
func (t *bpe) piece(piece string) []int32 {
	symbols := make([]int32, 0, len(piece))
	for i := range len(piece) {
		if id := t.bytes[piece[i]]; id >= 0 {
			symbols = append(symbols, id)
		}
	}
	for {
		best, where := merge{rank: -1}, 0
		for i := 0; i+1 < len(symbols); i++ {
			m, ok := t.merges[[2]int32{symbols[i], symbols[i+1]}]
			if ok && (best.rank < 0 || m.rank < best.rank) {
				best, where = m, i
			}
		}
		if best.rank < 0 {
			return symbols
		}
		symbols[where] = best.id
		symbols = slices.Delete(symbols, where+1, where+2)
	}
}

// window is one run of the model: the words from start on, one per entry of first.
type window struct {
	start int
	ids   []int32
	first []int // where each word's first token is in ids
}

// windows cuts words into runs of at most maxTokens, each [CLS], the prefix, whole words and
// [SEP]. Neighbours share overlap words, so that each word can be read where it has context
// on both sides. A word too long for a run is cut to fit one.
func (t *bpe) windows(words []string, maxTokens int, prefix []int32, overlap int) []window {
	room := max(maxTokens-2-len(prefix), 1)
	encoded := make([][]int32, len(words))
	for i, w := range words {
		ids := t.word(w)
		encoded[i] = ids[:min(len(ids), room)]
	}
	var out []window
	for start := 0; start < len(words); {
		w := window{start: start, ids: append([]int32{t.cls}, prefix...)}
		end, used := start, 0
		for ; end < len(words) && used+len(encoded[end]) <= room; end++ {
			w.first = append(w.first, len(w.ids))
			w.ids = append(w.ids, encoded[end]...)
			used += len(encoded[end])
		}
		w.ids = append(w.ids, t.sep)
		out = append(out, w)
		if end == len(words) {
			break
		}
		start = max(end-min(overlap, end-start-1), start+1)
	}
	return out
}

// Package cleanup takes the ums, repeats and restarts out of dictated text and writes
// numbers, times, addresses, links and code as such, leaving ordinary prose as it was said.
//
// A small model, Hex's clean-up tagger (a 32M-parameter encoder run by Core ML, package
// coreml), only labels each word: keep or remove and why, another mark or case, part of a
// number or of code. Everything that writes text is plain code: a guard that takes back
// deletions that would lose something, and closed grammars that write a labelled span or
// leave it. A line that cannot be cleaned up leaves the whole text as it was heard.
//
// The labels' decoding, the guard and the grammars are ported from Hex
// (https://github.com/anomalyco/hex, src/dictation/cleanup, MIT: see
// gui/frontend/public/HEX-LICENSE.md). docs/notes/dictation-cleanup-model.md says what was
// left out and what was measured.
package cleanup

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

// The files of the model's folder.
const (
	ConfigFile    = "runtime.json"
	TokenizerFile = "tokenizer.json"
	PackageDir    = "CleanupTaggerV3.mlpackage"
)

// overlap is how many words two runs over a long line share.
const overlap = 16

// Model is the neural half: one run over the token ids of at most 512 tokens. It answers
// with five heads, each HeadWidths[i] numbers for every token in turn. Run gives up when ctx
// ends.
type Model interface {
	Run(ctx context.Context, ids []int32) ([5][]float32, error)
}

// Tagger cleans up text with a model. It is safe for concurrent use if its Model is.
type Tagger struct {
	model  Model
	tokens *bpe
	config *config
	prefix map[Recognizer][]int32
}

// Load reads the model's settings and tokenizer from its folder; model runs its network.
func Load(dir string, model Model) (*Tagger, error) {
	settings, err := os.ReadFile(filepath.Join(dir, ConfigFile))
	if err != nil {
		return nil, fmt.Errorf("read the clean-up model: %w", err)
	}
	tokenizer, err := os.ReadFile(filepath.Join(dir, TokenizerFile))
	if err != nil {
		return nil, fmt.Errorf("read the clean-up model: %w", err)
	}
	return newTagger(settings, tokenizer, model)
}

func newTagger(settings, tokenizer []byte, model Model) (*Tagger, error) {
	c, err := parseConfig(settings)
	if err != nil {
		return nil, err
	}
	tokens, err := parseBPE(tokenizer)
	if err != nil {
		return nil, err
	}
	t := &Tagger{model: model, tokens: tokens, config: c, prefix: map[Recognizer][]int32{}}
	style, err := tokens.special("<style:prose>")
	if err != nil {
		return nil, err
	}
	for _, r := range []Recognizer{Qwen3, Apple, Parakeet} {
		id, err := tokens.special("<asr:" + string(r) + ">")
		if err != nil {
			return nil, err
		}
		t.prefix[r] = []int32{id, style}
	}
	return t, nil
}

// Clean is text cleaned up as said to from, keeping terms. Each line is cleaned on its own
// and keeps its place and the white space around it. With an error the text comes back as it
// was given: when ctx ends before the model has answered for every line, too.
func (t *Tagger) Clean(ctx context.Context, text string, from Recognizer, terms Terms) (string, Removed, error) {
	if !utf8.ValidString(text) {
		return text, Removed{}, errors.New("the text is not valid UTF-8")
	}
	lines := strings.Split(text, "\n")
	var removed Removed
	said := false
	for i, line := range lines {
		cut := cut(line)
		if len(cut.items) == 0 {
			continue
		}
		said = true
		scores, err := t.score(ctx, cut.modelWords(), from)
		if err != nil {
			return text, Removed{}, err
		}
		out, r, err := decodeLine(cut, scores, t.config, from, terms)
		if err != nil {
			return text, Removed{}, err
		}
		lines[i] = out
		removed.add(r)
	}
	if !said {
		return text, Removed{}, nil
	}
	return finish(strings.Join(lines, "\n")), removed, nil
}

// score runs the model over the words. A word read in two overlapping runs takes the scores
// of the one where it is further from the edge.
func (t *Tagger) score(ctx context.Context, words []string, from Recognizer) ([]logits, error) {
	prefix, ok := t.prefix[from]
	if !ok {
		return nil, fmt.Errorf("the clean-up model does not know the recogniser %q", from)
	}
	out := make([]logits, len(words))
	margins := make([]int, len(words))
	for _, w := range t.tokens.windows(words, t.config.MaxSeqLen, prefix, overlap) {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		heads, err := t.model.Run(ctx, w.ids)
		if err != nil {
			return nil, err
		}
		tokens, err := readLogits(heads, len(w.ids))
		if err != nil {
			return nil, err
		}
		for i, at := range w.first {
			margin := min(i, len(w.first)-1-i) + 1
			if margin > margins[w.start+i] {
				out[w.start+i], margins[w.start+i] = tokens[at], margin
			}
		}
	}
	return out, nil
}

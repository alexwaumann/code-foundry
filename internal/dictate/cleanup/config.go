package cleanup

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
)

// Recognizer is the kind of speech recogniser the model was told the words came from: it was
// trained on the output of three, and decides differently for each.
type Recognizer string

// The recognisers the model knows.
const (
	Qwen3    Recognizer = "qwen3"    // punctuates: only a mark it wrote, or the gap a removed word left, is edited
	Apple    Recognizer = "apple"    // punctuates, too
	Parakeet Recognizer = "parakeet" // hardly punctuates: marks are added
)

// Whisper is the one to say for Whisper, which the model was not trained on.
// On 468 runs of Whisper's own output, parakeet put a full stop after every open phrase, apple
// dropped more, and qwen3 changed the least prose.
const Whisper = Qwen3

func (r Recognizer) punctuates() bool { return r != Parakeet }

// The width of each of the model's outputs for one token, in order: what happens to the
// word, two halves of what comes between it and the next kept one, its case, and what kind
// of thing it is part of.
const (
	widthAction = 15
	widthPunct  = 64
	widthCase   = 4
	widthSpan   = 11
)

// HeadWidths are those widths in the order Model.Run gives the heads.
var HeadWidths = [5]int{widthAction, widthPunct, widthPunct, widthCase, widthSpan}

// The edits of the mark after a word, in the model's order.
const (
	punctKeep = iota
	punctStrip
	punctComma
	punctPeriod
	punctQuestion
	punctExclamation
	punctColon
	punctNewline
	punctBullet
)

// The edits of a word's case, in the model's order.
const (
	caseKeep = iota
	caseCapFirst
	caseLowerFirst
	caseAllCaps
)

var (
	punctNames = []string{
		"KEEP_RAW", "STRIP_PUNCT", "SET_COMMA", "SET_PERIOD", "SET_QUESTION", "SET_EXCLAMATION",
		"SET_COLON", "SET_NEWLINE", "SET_BULLET",
	}
	caseNames = []string{"KEEP_RAW", "CAP_FIRST", "LOWER_FIRST", "ALL_CAPS"}
	spanNames = []string{
		"O", "B_NUMBER", "I_NUMBER", "B_EMAIL", "I_EMAIL", "B_URL", "I_URL", "B_CODE", "I_CODE", "B_UNIT", "I_UNIT",
	}
)

// decoding is how sure the model must be before an edit is made.
type decoding struct {
	KeepBias             float64 `json:"keep_bias"`
	MinSpanProb          float64 `json:"min_span_prob"`
	MinPunctEdit         float64 `json:"min_punct_edit_prob"`
	MinNonseamPunctEdit  float64 `json:"min_nonseam_punct_edit_prob"` // where no word was removed
	MinCaseEdit          float64 `json:"min_case_edit_prob"`
	DeleteOpeners        bool    `json:"delete_openers"` // "so", "well" at a sentence's start
	WriteNumbersAndCodes bool    `json:"use_itn"`
}

func (d *decoding) UnmarshalJSON(b []byte) error {
	type plain decoding
	p := plain{
		KeepBias: 0.2, MinSpanProb: 0.5, MinPunctEdit: 0.95, MinNonseamPunctEdit: 0.85, MinCaseEdit: 0.95,
		WriteNumbersAndCodes: true,
	}
	if err := json.Unmarshal(b, &p); err != nil {
		return err
	}
	*d = decoding(p)
	return nil
}

// punctFeatures is what the mark between two words is read from: the left word's half, the
// right one's (nothing at the end), and whether words were removed between them, the left one
// had a comma or a dash, and a removed one ended a sentence.
const punctFeatures = 2*widthPunct + 3

// config is the model's runtime.json.
type config struct {
	SchemaVersion int  `json:"schema_version"`
	MaxSeqLen     int  `json:"max_seq_len"`
	PrefixTokens  bool `json:"prefix_tokens"`
	ActionCRF     crf  `json:"action_crf"`
	PunctPair     struct {
		Weight [][]float32 `json:"weight"`
		Bias   []float32   `json:"bias"`
	} `json:"punct_pair"`
	DecodeByRecognizer map[Recognizer]decoding `json:"decode_by_asr"`
	Schema             struct {
		Heads map[string][]string `json:"heads"`
	} `json:"schema"`
}

// parseConfig reads a runtime.json, refusing one this code would not decode as it was
// trained.
func parseConfig(data []byte) (*config, error) {
	c := &config{}
	if err := json.Unmarshal(data, c); err != nil {
		return nil, fmt.Errorf("read the model's settings: %w", err)
	}
	if c.SchemaVersion != 3 || c.MaxSeqLen < 5 || c.MaxSeqLen > 512 || !c.PrefixTokens {
		return nil, errors.New("the clean-up model is of a kind this version does not know")
	}
	if err := c.ActionCRF.validate(len(actionNames)); err != nil {
		return nil, err
	}
	bad := len(c.PunctPair.Weight) != len(punctNames) || len(c.PunctPair.Bias) != len(punctNames)
	for _, row := range c.PunctPair.Weight {
		bad = bad || len(row) != punctFeatures
	}
	if bad {
		return nil, errors.New("the punctuation weights have the wrong dimensions")
	}
	for _, r := range []Recognizer{Qwen3, Apple, Parakeet} {
		d, ok := c.DecodeByRecognizer[r]
		if !ok {
			return nil, fmt.Errorf("the clean-up model has no settings for %s", r)
		}
		for _, p := range []float64{d.MinSpanProb, d.MinPunctEdit, d.MinNonseamPunctEdit, d.MinCaseEdit} {
			if p < 0 || p > 1 {
				return nil, errors.New("the clean-up model's thresholds are not probabilities")
			}
		}
	}
	for head, names := range map[string][]string{
		"action": actionNames, "punct_edit": punctNames, "case_edit": caseNames, "span": spanNames,
	} {
		if !slices.Equal(c.Schema.Heads[head], names) {
			return nil, fmt.Errorf("the clean-up model's %s labels are not the ones known here", head)
		}
	}
	return c, nil
}

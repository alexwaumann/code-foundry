package cleanup

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// fillerModel is a model that is sure every word whose first token is one of fillers is a
// filler, and of nothing else.
type fillerModel struct {
	fillers []int32
	runs    [][]int32
	err     error
	after   func() // called at the end of each run
}

func (m *fillerModel) Run(ctx context.Context, ids []int32) ([5][]float32, error) {
	m.runs = append(m.runs, slices.Clone(ids))
	var heads [5][]float32
	for i, w := range HeadWidths {
		heads[i] = make([]float32, len(ids)*w)
	}
	for i, id := range ids {
		state := stateKeep
		if slices.Contains(m.fillers, id) {
			state = stateFillerS
		}
		heads[0][i*widthAction+state], heads[3][i*widthCase], heads[4][i*widthSpan] = 20, 20, 20
	}
	if m.after != nil {
		m.after()
	}
	return heads, m.err
}

// newTestTagger removes words that start with "u" (um, uh) and keeps every mark.
func newTestTagger(t *testing.T, m *fillerModel) *Tagger {
	t.Helper()
	m.fillers = []int32{'u', 'U'}
	tagger, err := newTagger(testSettings(func(s map[string]any) {
		s["max_seq_len"] = 40
		s["punct_pair"].(map[string]any)["bias"] = []float64{20, 0, 0, 0, 0, 0, 0, 0, 0}
	}), tinyTokenizer(false), m)
	if err != nil {
		t.Fatal(err)
	}
	return tagger
}

func TestCleanLineByLine(t *testing.T) {
	for text, want := range map[string]string{
		"Hi Sam,\n\num, the build is green.\n  We can, uh, ship today.  \nThanks": "Hi Sam,\n\nthe build is green.\n  We can, ship today.  \nThanks",
		"  Ship it on  Thursday.\n\nThanks!  ":                                    "  Ship it on  Thursday.\n\nThanks!  ",
		" \n ":                                                                    " \n ",
		"":                                                                        "",
		"uh run main dot rs":                                                      "run main.rs",
		"Hi Elena Morales, uh, email Elena.morals at example.com.": "Hi Elena Morales, email elena.morales@example.com.",
	} {
		got, _, err := newTestTagger(t, &fillerModel{}).Clean(context.Background(), text, Whisper, Terms{})
		if err != nil || got != want {
			t.Errorf("%q became %q (%v), want %q", text, got, err, want)
		}
	}
}

func TestCleanKeepsTerms(t *testing.T) {
	tagger := newTestTagger(t, &fillerModel{})
	got, removed, err := tagger.Clean(context.Background(), "uh ask Uma to undo", Whisper, NewTerms([]string{"Uma"}))
	if err != nil || got != "ask Uma to" || removed != (Removed{Fillers: 2, Kept: 1}) {
		t.Errorf("%q, %+v, %v", got, removed, err)
	}
	// A term that reads like a file's name is none, and the file beside it is one.
	got, _, err = tagger.Clean(context.Background(), "ask Main Dot Go, run tests dot go", Whisper, NewTerms([]string{"Main Dot Go"}))
	if err != nil || got != "ask Main Dot Go, run tests.go" {
		t.Errorf("%q, %v", got, err)
	}
}

// A long line is read in several runs, each with the recogniser and the style in front.
func TestCleanLongLine(t *testing.T) {
	m := &fillerModel{}
	said := strings.TrimSpace(strings.Repeat("hello uh there ", 40))
	got, removed, err := newTestTagger(t, m).Clean(context.Background(), said, Apple, Terms{})
	if want := strings.TrimSpace(strings.Repeat("hello there ", 40)); err != nil || got != want || removed.Fillers != 40 {
		t.Errorf("%q, %+v, %v", got, removed, err)
	}
	if len(m.runs) < 2 {
		t.Errorf("%d runs", len(m.runs))
	}
	for _, ids := range m.runs {
		if len(ids) > 40 || !slices.Equal(ids[:3], []int32{260, 264, 266}) || ids[len(ids)-1] != 261 {
			t.Errorf("a run over %v", ids)
		}
	}
}

func TestCleanFailureKeepsTheWholeText(t *testing.T) {
	const said = "uh one\nuh two"
	ctx, cancel := context.WithCancel(context.Background())
	for name, tc := range map[string]struct {
		text  string
		from  Recognizer
		model *fillerModel
	}{
		"the model fails":        {said, Whisper, &fillerModel{err: errors.New("no")}},
		"the time is up":         {said, Whisper, &fillerModel{after: cancel}},
		"an unknown recogniser":  {said, "vosk", &fillerModel{}},
		"text that is not UTF-8": {"uh \xff", Whisper, &fillerModel{}},
	} {
		got, removed, err := newTestTagger(t, tc.model).Clean(ctx, tc.text, tc.from, Terms{})
		if err == nil || got != tc.text || removed != (Removed{}) {
			t.Errorf("%s: %q, %+v, %v", name, got, removed, err)
		}
	}
}

func TestLoad(t *testing.T) {
	dir := t.TempDir()
	if _, err := Load(dir, nil); err == nil {
		t.Error("an empty folder is a model")
	}
	for name, data := range map[string][]byte{ConfigFile: testSettings(nil), TokenizerFile: tinyTokenizer(false)} {
		if err := os.WriteFile(filepath.Join(dir, name), data, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := Load(dir, nil); err != nil {
		t.Error(err)
	}
}

// TestTokenizerParity holds the real tokenizer to the ids Hugging Face gives the same words.
// It needs the model's folder in CODE_FOUNDRY_CLEANUP_MODEL.
func TestTokenizerParity(t *testing.T) {
	dir := os.Getenv("CODE_FOUNDRY_CLEANUP_MODEL")
	if dir == "" {
		t.Skip("CODE_FOUNDRY_CLEANUP_MODEL is not set")
	}
	data, err := os.ReadFile(filepath.Join(dir, TokenizerFile))
	if err != nil {
		t.Fatal(err)
	}
	b, err := parseBPE(data)
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Words []string
		IDs   []int32
		First []int
	}
	data, err = os.ReadFile("testdata/tokenizer.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &cases); err != nil || len(cases) != 60 {
		t.Fatalf("%d cases, %v", len(cases), err)
	}
	for _, c := range cases {
		w := b.windows(c.Words, 512, nil, 0)
		if len(w) != 1 || !slices.Equal(w[0].ids, c.IDs) || !slices.Equal(w[0].first, c.First) {
			t.Errorf("%q: %v, want %v at %v", c.Words, w, c.IDs, c.First)
		}
	}
}

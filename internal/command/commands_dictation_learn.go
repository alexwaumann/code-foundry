package command

import (
	"context"
	"encoding/json"
	"reflect"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// MaxDictationCorrections bounds what one dictation.learn reads: a message has a few dictated texts.
const MaxDictationCorrections = 50

// DictationCorrection is one dictated text as dictation wrote it and as the user left it.
type DictationCorrection struct {
	Written string `json:"written"`
	// U+FFFC stands for what neither dictation nor the user's keys wrote (a tag, a completion).
	Edited string `json:"edited"`
}

// DictationLearned is dictation.learn's --json.
type DictationLearned struct {
	Items []LearnedDictationTerm `json:"items" doc:"Each term that was added or changed."`
}

// LearnedDictationTerm is a term that a correction added to the vocabulary, or changed in it.
type LearnedDictationTerm struct {
	After  pageapi.DictationTerm  `json:"after" doc:"The term as it is now."`
	Before *pageapi.DictationTerm `json:"before,omitempty" doc:"The term as it was. Left out for a new one."`
}

// learnCommand is dictation.learn: the window sends the texts the user corrected after dictation
// wrote them, as the message goes. The texts are kept nowhere and are in no log, error or answer:
// what it says is only what the vocabulary has now, which dictation.vocabulary.list gives anyone.
// Its undo takes back each term it learned (learnUndo).
func learnCommand(d DictationDeps) Command {
	return Command{
		Internal:     ForWindow,
		Name:         "dictation.learn",
		JSON:         reflect.TypeFor[DictationLearned](),
		NoIndex:      true,
		NoPalette:    true,
		NoKeybinding: true,
		Title:        "Learn from Dictation Corrections",
		Description: "Add the spellings the user gave words that dictation got wrong to the dictation vocabulary. It learns nothing, and says so with no items, " +
			"from an edit that is no such correction, for a term the vocabulary cannot take, and with dictation.learn_corrections off.",
		Category: dictationCategory,
		Undo:     learnUndo(d.Dictation),
		Args: []ArgSpec{
			// String and not Object: a value that is no JSON is refused without being quoted.
			{Name: "corrections", Type: String, Required: true, Description: `The texts, as JSON: [{"written": "...", "edited": "..."}], at most 50 are read`},
		},
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			var texts []DictationCorrection
			if json.Unmarshal([]byte(a.String("corrections")), &texts) != nil {
				return Result{}, InvalidArg("corrections", `want a JSON list of {"written": "...", "edited": "..."}`)
			}
			out := DictationLearned{Items: d.Dictation.Learn(ctx, texts[:min(len(texts), MaxDictationCorrections)])}
			if out.Items == nil {
				out.Items = []LearnedDictationTerm{}
			}
			if len(out.Items) == 0 {
				return Result{Message: "learned nothing", JSON: out}, nil
			}
			return Result{Message: "learned " + plural(len(out.Items), "term"), JSON: out}, nil
		},
	}
}

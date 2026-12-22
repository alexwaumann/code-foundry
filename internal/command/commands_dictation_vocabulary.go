package command

import (
	"context"
	"fmt"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// dictation.vocabulary.* (docs/notes/dictation-vocabulary.md): the names and terms dictation
// spells the user's way. No verb lists them and no result, error or event has one: whatever can run
// a command (a page, a plugin, an agent) would read the names of the people the user works with.
// The list is in Settings → Dictation, which gets it from DictationService.

// ViewDictationTerm is the ShowView name of dictation.vocabulary.add without a term: the add form
// in Settings → Dictation.
const ViewDictationTerm = "dictation.vocabulary.add"

const (
	maxTermHelp     = "at most 64 characters"
	misheardHelp    = "What dictation writes instead, found as whole words in any case; repeat it for more (at most 16)"
	vocabularyAdded = "added to the dictation vocabulary"
)

// vocabularyCommands are the dictation.vocabulary.* commands.
func vocabularyCommands(r *Registry, d DictationDeps, status func() *v1.DictationSnapshot) []Command {
	enabled := func(Context) bool { return status().GetEnabled() }
	why := func(Context) string { return "dictation is off (Settings → Dictation)" }
	return []Command{
		{
			Name:  "dictation.vocabulary.add",
			JSON:  dictationJSON,
			Title: "Add to Dictation Vocabulary",
			Description: "Add a name or term that dictation should spell your way, with the forms it is misheard as. A term it has already gets the " +
				"new forms. Without a term it opens the form in Settings → Dictation. The list is only shown there.",
			Category:       dictationCategory,
			When:           enabled,
			WhyUnavailable: why,
			Args: []ArgSpec{
				{Name: "term", Type: String, Positional: true, Rest: true, Description: "How it is spelled, " + maxTermHelp + " (several words need no quotes)"},
				{Name: "misheard", Type: String, Repeatable: true, Description: misheardHelp},
				{Internal: ForWindow, Name: "learned", Type: Bool, Description: "It comes from a correction"},
			},
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				term := strings.TrimSpace(a.String("term"))
				if term == "" {
					if a.Given("misheard") {
						return Result{}, InvalidArg("term", "give the term that is misheard")
					}
					return openTermForm(d.Emitter, uctx)
				}
				_, err := d.Dictation.AddTerm(ctx, connect.NewRequest(&v1.AddDictationTermRequest{
					Term: &v1.DictationTerm{Spelling: term, Misheard: misheardForms(a), Learned: a.Bool("learned")},
				}))
				if err != nil {
					return Result{}, err
				}
				return dictationResult(ctx, r, vocabularyAdded)
			},
		},
		{
			Name:           "dictation.vocabulary.edit",
			JSON:           dictationJSON,
			NoPalette:      true,
			NoKeybinding:   true,
			Title:          "Edit Dictation Vocabulary",
			Description:    "Change how a term of the dictation vocabulary is spelled, or replace the forms it is misheard as.",
			Category:       dictationCategory,
			When:           enabled,
			WhyUnavailable: why,
			Args: []ArgSpec{
				{Name: "term", Type: String, Required: true, Positional: true, Rest: true, Description: "The term as it is spelled now, in any case (several words need no quotes)"},
				{Name: "spelling", Type: String, Description: "Its new spelling, " + maxTermHelp + " (default: as it is)"},
				{Name: "misheard", Type: String, Repeatable: true, Description: misheardHelp + "; these replace the ones it has, and \"\" leaves none (default: as they are)"},
			},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				spelling := strings.TrimSpace(a.String("spelling"))
				forms := a.Given("misheard") || a.Blank("misheard")
				if spelling == "" && !forms {
					return Result{}, InvalidArg("spelling", "give --spelling, --misheard or both")
				}
				_, err := d.Dictation.EditTerm(ctx, connect.NewRequest(&v1.EditDictationTermRequest{
					Spelling: a.String("term"), Term: &v1.DictationTerm{Spelling: spelling, Misheard: misheardForms(a)}, KeepMisheard: !forms,
				}))
				if err != nil {
					return Result{}, err
				}
				return dictationResult(ctx, r, "changed in the dictation vocabulary")
			},
		},
		{
			Name:           "dictation.vocabulary.remove",
			JSON:           dictationJSON,
			NoKeybinding:   true,
			Title:          "Remove from Dictation Vocabulary",
			Description:    "Take a term and the forms it is misheard as off the dictation vocabulary.",
			Category:       dictationCategory,
			When:           enabled,
			WhyUnavailable: why,
			Args: []ArgSpec{
				{Name: "term", Type: String, Required: true, Positional: true, Rest: true, Description: "The term, in any case (several words need no quotes)"},
			},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				if _, err := d.Dictation.RemoveTerm(ctx, connect.NewRequest(&v1.RemoveDictationTermRequest{Spelling: a.String("term")})); err != nil {
					return Result{}, err
				}
				return dictationResult(ctx, r, "removed from the dictation vocabulary")
			},
		},
	}
}

// openTermForm shows the add form. An agent does not get to put it over what the user is doing: it
// says which term it wants.
func openTermForm(e Emitter, uctx Context) (Result, error) {
	if uctx.AskingThread() != "" {
		return Result{}, InvalidArg("term", "give the term")
	}
	if e == nil || e.Windows() == 0 {
		return Result{}, fmt.Errorf("%w: no app window to show the form in; give the term", ErrUnavailable)
	}
	res := EmitTo(e, showViewIntent(ViewDictationTerm, nil)).CLIResult(uctx)
	res.JSON = nil // nothing is added yet
	return res, nil
}

func misheardForms(a Args) []string {
	if a.String("misheard") == "" {
		return nil
	}
	return strings.Split(a.String("misheard"), "\n")
}

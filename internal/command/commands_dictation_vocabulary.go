package command

import (
	"context"
	"reflect"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// dictation.vocabulary.*: the names and terms dictation spells the user's way. Agents may read and
// edit them, so that one can go through the user's messages and correct the list: every name in it
// is in the threads that they can read (docs/PLUGIN-INTERNAL.md).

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
			Name:         "dictation.vocabulary.list",
			JSON:         reflect.TypeFor[pageapi.DictationVocabulary](),
			NoPalette:    true,
			NoKeybinding: true,
			ReadOnly:     true,
			Title:        "Dictation Vocabulary",
			Description:  "List the words dictation knows, and what each is misheard as.",
			Category:     dictationCategory,
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				v, err := readOperation[pageapi.DictationVocabulary](ctx, r, "dictation.vocabulary.list", nil)
				if err != nil {
					return Result{}, err
				}
				if len(v.Items) == 0 {
					return Result{Message: "the dictation vocabulary is empty", JSON: v}, nil
				}
				var b strings.Builder
				for _, t := range v.Items {
					b.WriteString(t.Term)
					if len(t.Misheard) > 0 {
						b.WriteString(" (misheard as " + strings.Join(t.Misheard, ", ") + ")")
					}
					if t.Learned {
						b.WriteString(" [learned]")
					}
					b.WriteString("\n")
				}
				return Result{Message: strings.TrimSuffix(b.String(), "\n"), JSON: v}, nil
			},
		},
		{
			Name:  "dictation.vocabulary.add",
			Page:  &PageAction{Changes: []string{"dictation.vocabulary.list"}},
			JSON:  dictationJSON,
			Title: "Add to Dictation Vocabulary",
			Description: "Add a name or term that dictation should spell your way, with the forms it is misheard as. A term it has already gets the " +
				"new forms. With replaces, it takes the place of a term it has: that term's forms stay, unless misheard gives new ones (\"\" leaves none). " +
				"Without a term it opens the form in Settings → Dictation.",
			Category:       dictationCategory,
			When:           enabled,
			WhyUnavailable: why,
			Args: []ArgSpec{
				{Name: "term", Type: String, Positional: true, Rest: true, Description: "How it is spelled, " + maxTermHelp + " (several words need no quotes)"},
				{Name: "misheard", Type: String, Repeatable: true, Description: misheardHelp},
				{Name: "replaces", Type: String, Description: "A term of the vocabulary as it is spelled now, in any case, that this one replaces"},
			},
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				if p, ok := UndoingIn(ctx); ok {
					// The undo of a removal: the term as it was, where it was.
					if err := d.Dictation.RestoreTerm(ctx, p); err != nil {
						return Result{}, err
					}
					return dictationResult(ctx, r, "put back in the dictation vocabulary")
				}
				term := strings.TrimSpace(a.String("term"))
				if term == "" {
					if a.Given("misheard") || a.Has("replaces") {
						return Result{}, InvalidArg("term", "give the term")
					}
					return openTermForm(d.Emitter, uctx)
				}
				if old := strings.TrimSpace(a.String("replaces")); old != "" {
					forms := a.Given("misheard") || a.Blank("misheard")
					if err := d.Dictation.EditTerm(ctx, old, &v1.DictationTerm{Spelling: term, Misheard: misheardForms(a)}, !forms); err != nil {
						return Result{}, err
					}
					return dictationResult(ctx, r, "changed in the dictation vocabulary")
				}
				err := d.Dictation.AddTerm(ctx, &v1.DictationTerm{Spelling: term, Misheard: misheardForms(a)})
				if err != nil {
					return Result{}, err
				}
				return dictationResult(ctx, r, vocabularyAdded)
			},
		},
		{
			Name:           "dictation.vocabulary.remove",
			Page:           &PageAction{Changes: []string{"dictation.vocabulary.list", "undo.list"}},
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
			Undo: removeTermUndo(d.Dictation),
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				if p, ok := UndoingIn(ctx); ok {
					// The undo of a learn: the term as it was before, or gone.
					if err := d.Dictation.Unlearn(ctx, p); err != nil {
						return Result{}, err
					}
					return dictationResult(ctx, r, "taken back from the dictation vocabulary")
				}
				if err := d.Dictation.RemoveTerm(ctx, a.String("term")); err != nil {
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
		return Result{}, Passing("no app window to show the form in; give the term")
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

package command

import (
	"cmp"
	"context"
	"fmt"
	"reflect"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func emberRecall(r *Registry, store EmberBackend, search []ArgSpec) Command {
	return Command{
		Name: "ember.recall", Title: "Ember: Recall History", Category: emberCategory, JSON: reflect.TypeFor[pageapi.EmberRecallResult](),
		Description: "Search the private resident chat, answers, tasks, reports and saved outcomes across epochs. All words must match one record. Dates apply to that record, newest first. Use --json for full text.",
		NoPalette:   true, NoKeybinding: true, NoIndex: true, ReadOnly: true,
		Args: append(slices.Clone(search), ArgSpec{Name: "around", Type: String, Description: "Instead of a search, show this exact chat item with up to two neighbors on either side, in chat order. Proximity implies no link."},
			afterArg("its next (the --json has it)")),
		Run: func(ctx context.Context, c Context, a Args) (Result, error) {
			if err := emberRequestAccess(c, store); err != nil {
				return Result{}, err
			}
			f, err := requestFilter(a)
			if err != nil {
				return Result{}, err
			}
			around := a.String("around")
			if around != "" && (f.Query != "" || f.From != "" || f.To != "" || a.Given("limit") || a.String("after") != "") {
				return Result{}, InvalidArg("around", "use --around alone with an exact chat item id")
			}
			h, err := store.Recall(ctx, around)
			if err != nil {
				return Result{}, emberErr("around", err)
			}
			entries, err := ember.EvidenceAfter(h.Entries, a.String("after"))
			if err != nil {
				return Result{}, emberErr("after", err)
			}
			h.Entries = entries
			var more map[string]any
			if around != "" {
				more = map[string]any{"limit": nil} // the read takes no limit with around, not even the flag's default
			}
			return withRead[pageapi.EmberRecallResult](ctx, r, c, "ember.recall", a, recallResult(h, f), more)
		},
	}
}

func recallResult(h ember.RecallHistory, f ember.Search) Result {
	found, more := f.Evidence(h.Entries)
	var lines []string
	for _, e := range found {
		lines = append(lines, fmt.Sprintf("%s %s · %s", e.At.Local().Format("2006-01-02 15:04"), e.Label(), truncateRunes(oneLineText(e.FullText()), 300)))
	}
	if more {
		lines = append(lines, "More matches: narrow the search, or go on with --after "+found[len(found)-1].Next())
	}
	if h.Warning != "" {
		lines = append(lines, h.Warning)
	}
	return Result{Message: cmp.Or(strings.Join(lines, "\n"), "no matching Ember history")}
}

// afterArg is --after of a search of Ember's records that goes on after a page of the same
// search, from what is given.
func afterArg(from string) ArgSpec {
	return ArgSpec{Name: "after", Type: String, Description: "Go on after a page of the same search: " + from}
}

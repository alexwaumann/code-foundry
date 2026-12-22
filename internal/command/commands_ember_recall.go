package command

import (
	"cmp"
	"context"
	"fmt"
	"reflect"
	"slices"
	"strings"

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
			var more map[string]any
			if around != "" {
				more = map[string]any{"limit": nil} // the read takes no limit with around, not even the flag's default
			}
			// One read, which the text shows and --json is.
			got, err := readOnce[pageapi.EmberRecallResult](ctx, r, c, "ember.recall", a, more)
			if err != nil {
				return Result{}, err
			}
			return Result{Message: formatRecall(got), JSON: got}, nil
		},
	}
}

// formatRecall is ember.recall's text, of its read.
func formatRecall(got pageapi.EmberRecallResult) string {
	var lines []string
	for _, e := range got.Items {
		lines = append(lines, fmt.Sprintf("%s %s · %s", e.CreatedAt.Local().Format("2006-01-02 15:04"), recordLabel(e), truncateRunes(oneLineText(recordText(e)), 300)))
	}
	switch {
	case got.More && got.Next != "":
		lines = append(lines, "More matches: narrow the search, or go on with --after "+got.Next)
	case got.More:
		lines = append(lines, "More matches: narrow the search")
	}
	if got.Warning != "" {
		lines = append(lines, got.Warning)
	}
	return cmp.Or(strings.Join(lines, "\n"), "no matching Ember history")
}

// recordLabel is what a record is: its kind and item, and its request and task with theirs.
func recordLabel(e pageapi.EmberRecord) string {
	label := string(e.Kind)
	if e.ItemID != "" {
		label += " " + e.ItemID
	}
	if e.RequestID != "" {
		label += fmt.Sprintf(" · request %s %q", e.RequestID, e.RequestTitle)
	}
	if e.TaskID != "" {
		label += " · cf-task://" + e.TaskID
		if e.Version != 0 {
			label += fmt.Sprintf(" v%d", e.Version)
		}
		if e.TaskTitle != "" {
			label += fmt.Sprintf(" %q", e.TaskTitle)
		}
		if e.State != "" {
			label += " [" + string(e.State) + "]"
		}
		if e.Branch != "" {
			label += " · " + e.Branch
		}
	}
	return label
}

// recordText is a record's text, after a task's detail.
func recordText(e pageapi.EmberRecord) string {
	if e.Detail != "" {
		return e.Detail + " · " + e.Text
	}
	return e.Text
}

// afterArg is --after of a search of Ember's records that goes on after a page of the same
// search, from what is given.
func afterArg(from string) ArgSpec {
	return ArgSpec{Name: "after", Type: String, Description: "Go on after a page of the same search: " + from}
}

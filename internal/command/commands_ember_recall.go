package command

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/ember"
)

func emberRecall(store EmberBackend, search []ArgSpec) Command {
	return Command{
		Name: "ember.recall", Title: "Ember: Recall History", Category: emberCategory,
		Description: "Search the private resident chat, answers, tasks, reports and saved outcomes across epochs. All words must match one record. Dates apply to that record, newest first. Use --json for full text.",
		NoPalette:   true, NoKeybinding: true, NoIndex: true, ReadOnly: true,
		Args: append(slices.Clone(search), ArgSpec{Name: "around", Type: String, Description: "Instead of a search, show this exact chat item with up to two neighbors on either side, in chat order. Proximity implies no link."}),
		Run: func(ctx context.Context, c Context, a Args) (Result, error) {
			if err := emberRequestAccess(c, store); err != nil {
				return Result{}, err
			}
			f, err := requestFilter(a)
			if err != nil {
				return Result{}, err
			}
			around := a.String("around")
			if around != "" && (f.query != "" || f.from != "" || f.to != "" || a.Given("limit")) {
				return Result{}, InvalidArg("around", "use --around alone with an exact chat item id")
			}
			h, err := store.Recall(ctx, around)
			if err != nil {
				return Result{}, emberErr("around", err)
			}
			return recallResult(h, f), nil
		},
	}
}

type recallView struct {
	ember.RecallHistory
	More bool `json:"more"`
}

func recallResult(h ember.RecallHistory, f requestSearch) Result {
	out := recallView{RecallHistory: ember.RecallHistory{Entries: []ember.Evidence{}, Warning: h.Warning}}
	terms := strings.Fields(f.query)
	var lines []string
	for _, e := range h.Entries {
		if !f.includes(e.At) {
			continue
		}
		label := e.Kind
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
				label += " [" + e.State + "]"
			}
			if e.Branch != "" {
				label += " · " + e.Branch
			}
		}
		text := e.Text
		if e.Detail != "" {
			text = e.Detail + " · " + text
		}
		if len(terms) > 0 {
			fields := strings.ToLower(label + "\n" + text)
			if slices.ContainsFunc(terms, func(term string) bool { return !strings.Contains(fields, term) }) {
				continue
			}
		}
		if f.limit > 0 && len(out.Entries) == f.limit {
			out.More = true
			lines = append(lines, "More matches. Narrow the search or increase --limit.")
			break
		}
		out.Entries = append(out.Entries, e)
		lines = append(lines, fmt.Sprintf("%s %s · %s", e.At.Local().Format("2006-01-02 15:04"), label, truncateRunes(oneLineText(text), 300)))
	}
	if h.Warning != "" {
		lines = append(lines, h.Warning)
	}
	return Result{Message: cmp.Or(strings.Join(lines, "\n"), "no matching Ember history"), JSON: out}
}

package command

import (
	"context"
	"fmt"
	"reflect"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Ember's private memory is Ember's own (ForEmber): the registry refuses everybody but Ember's
// thread and the user before a command runs, and the reads behind it refuse them too
// (internal/pageop emberPrivate).

func registerEmberMemory(r *Registry, store EmberBackend) error {
	id := ArgSpec{Name: "id", Type: String, Required: true, Positional: true, Description: "The exact id from ember memory list"}
	kind := ArgSpec{Name: "kind", Type: Enum, Enum: ember.MemoryKinds, Required: true, Description: "personal, project, working or historical"}
	text := ArgSpec{Name: "text", Type: String, Required: true, Positional: true, Description: "One private fact (up to 4000 bytes)"}
	project := ArgSpec{Name: "project", Type: String, Description: "Optional project name (up to 250 bytes)"}
	source := ArgSpec{Name: "source", Type: String, Description: "Source up to 1000 bytes. Prefer Ember chat · <item id> for a delivered message."}
	entry := func(a Args) ember.MemoryEntry {
		return ember.MemoryEntry{ID: a.String("id"), Kind: a.String("kind"), Text: a.String("text"), Project: a.String("project")}
	}
	write := func(action string, change func(context.Context, Context, Args) (ember.MemoryEntry, error)) func(context.Context, Context, Args) (Result, error) {
		return func(ctx context.Context, c Context, a Args) (Result, error) {
			e, err := change(ctx, c, a)
			if err != nil {
				return Result{}, emberErr("", err)
			}
			return Result{Message: action + " Ember memory " + e.ID, JSON: publicrecord.EmberMemory(e)}, nil
		}
	}
	return r.RegisterAll(
		Command{
			Name: "ember.memory.list", Title: "Ember: List Private Memory", Category: emberCategory, JSON: reflect.TypeFor[pageapi.EmberMemoryListResult](),
			Description: "Show Ember's private facts and their sources, including bullet points in MEMORY.md.",
			NoPalette:   true, NoKeybinding: true, NoIndex: true, ReadOnly: true, Internal: ForEmber,
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				// One read, which the text shows and --json is.
				list, err := readOnce[pageapi.EmberMemoryListResult](ctx, r, c, "ember.memory.list", a, nil)
				if err != nil {
					return Result{}, err
				}
				var lines []string
				for _, e := range list.Items {
					label := string(e.Kind)
					for _, part := range []string{e.Project, e.Date, e.Source} {
						if part != "" {
							label += " · " + part
						}
					}
					lines = append(lines, fmt.Sprintf("%s [%s] %s", e.ID, label, e.Text))
				}
				if len(lines) == 0 {
					lines = append(lines, "No private memories yet.")
				}
				return Result{Message: strings.Join(lines, "\n"), JSON: list}, nil
			},
		},
		Command{
			Name: "ember.memory.add", Title: "Ember: Remember Privately", Category: emberCategory, JSON: reflect.TypeFor[pageapi.EmberMemory](),
			Description: "Save a fact for Ember alone. Each fresh session starts with these facts.",
			NoPalette:   true, NoKeybinding: true, NoIndex: true, Internal: ForEmber,
			Args: []ArgSpec{text, kind, project, source},
			Run: write("Added", func(ctx context.Context, c Context, a Args) (ember.MemoryEntry, error) {
				if p, ok := UndoingIn(ctx); ok {
					// The undo of a forget: the line as it was, not one made of the arguments.
					return store.RestoreMemory(p)
				}
				e := entry(a)
				e.Source = strings.TrimSpace(a.String("source"))
				if e.Source == "" {
					e.Source = "Added by you"
					if !c.FromUser() {
						e.Source = "Saved by Ember"
					}
				}
				return store.AddMemory(e)
			}),
		},
		Command{
			Name: "ember.memory.edit", Title: "Ember: Edit Private Memory", Category: emberCategory, JSON: reflect.TypeFor[pageapi.EmberMemory](),
			Description: "Replace one private fact. Keep the date and source unless the source repeats the old fact. Omit project to clear it.",
			NoPalette:   true, NoKeybinding: true, NoIndex: true, Internal: ForEmber,
			Args: []ArgSpec{id, text, kind, project},
			Run: write("Updated", func(_ context.Context, _ Context, a Args) (ember.MemoryEntry, error) {
				return store.EditMemory(entry(a))
			}),
		},
		Command{
			Name: "ember.memory.remove", Title: "Ember: Forget Private Memory", Category: emberCategory, JSON: reflect.TypeFor[pageapi.EmberMemory](),
			Description: "Remove one fact from Ember's memory. Screen its source and matching words from future summaries. History stays and paraphrases may recur.",
			NoPalette:   true, NoKeybinding: true, NoIndex: true, Internal: ForEmber,
			Args: []ArgSpec{id},
			Undo: forgetUndo(store),
			Run: write("Forgot", func(ctx context.Context, _ Context, a Args) (ember.MemoryEntry, error) {
				return store.ForgetMemory(ctx, a.String("id"))
			}),
		},
	)
}

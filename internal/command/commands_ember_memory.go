package command

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Like the settings' user-only check, this uses the origin and caller the client
// reports. Only the resident itself can use these verbs from within a thread.
func emberMemoryAccess(c Context, store EmberBackend) error {
	return emberPrivateAccess(c, store, "memory")
}

func emberRequestAccess(c Context, store EmberBackend) error {
	return emberPrivateAccess(c, store, "requests")
}

func emberPrivateAccess(c Context, store EmberBackend, what string) error {
	if c.FromUser() || (c.Origin == OriginCLI && c.CallerThreadID != "" && c.CallerThreadID == store.Snapshot().Status.ThreadID) {
		return nil
	}
	return connect.NewError(connect.CodePermissionDenied, errors.New("only you and Ember can access Ember's private "+what))
}

func registerEmberMemory(r *Registry, store EmberBackend) error {
	id := ArgSpec{Name: "id", Type: String, Required: true, Positional: true, Description: "The exact id from ember memory list"}
	kind := ArgSpec{Name: "kind", Type: Enum, Enum: ember.MemoryKinds, Required: true, Description: "personal, project, working or historical"}
	text := ArgSpec{Name: "text", Type: String, Required: true, Positional: true, Description: "One private fact (up to 4000 bytes)"}
	project := ArgSpec{Name: "project", Type: String, Description: "Optional project name (up to 250 bytes)"}
	source := ArgSpec{Name: "source", Type: String, Description: "Source up to 1000 bytes. Prefer Ember chat · <item id> for a delivered message."}
	entry := func(a Args) ember.MemoryEntry {
		return ember.MemoryEntry{ID: a.String("id"), Kind: a.String("kind"), Text: a.String("text"), Project: a.String("project")}
	}
	write := func(action string, change func(Context, Args) (ember.MemoryEntry, error)) func(context.Context, Context, Args) (Result, error) {
		return func(_ context.Context, c Context, a Args) (Result, error) {
			if err := emberMemoryAccess(c, store); err != nil {
				return Result{}, err
			}
			e, err := change(c, a)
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
			NoPalette:   true, NoKeybinding: true, NoIndex: true, ReadOnly: true,
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				if err := emberMemoryAccess(c, store); err != nil {
					return Result{}, err
				}
				// One read, which the text shows and --json is.
				list, err := readOnce[pageapi.EmberMemoryListResult](ctx, r, c, "ember.memory.list", a, nil)
				if err != nil {
					return Result{}, err
				}
				var lines []string
				for _, e := range list.Entries {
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
			NoPalette:   true, NoKeybinding: true, NoIndex: true,
			Args: []ArgSpec{text, kind, project, source},
			Run: write("Added", func(c Context, a Args) (ember.MemoryEntry, error) {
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
			NoPalette:   true, NoKeybinding: true, NoIndex: true,
			Args: []ArgSpec{id, text, kind, project},
			Run: write("Updated", func(_ Context, a Args) (ember.MemoryEntry, error) {
				return store.EditMemory(entry(a))
			}),
		},
		Command{
			Name: "ember.memory.forget", Title: "Ember: Forget Private Memory", Category: emberCategory, JSON: reflect.TypeFor[pageapi.EmberMemory](),
			Description: "Remove one fact from Ember's memory. Screen its source and matching words from future summaries. History stays and paraphrases may recur.",
			NoPalette:   true, NoKeybinding: true, NoIndex: true,
			Args: []ArgSpec{id},
			Run: write("Forgot", func(_ Context, a Args) (ember.MemoryEntry, error) {
				return store.ForgetMemory(a.String("id"))
			}),
		},
	)
}

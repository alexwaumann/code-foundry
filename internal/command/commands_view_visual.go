package command

import (
	"context"
	"reflect"
	"strings"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func (d ViewDeps) visualCommand() Command {
	return Command{
		Name: "thread.visual.add", NoPalette: true, NoKeybinding: true, Category: "Thread",
		Page:  &PageAction{Changes: []string{"thread.read"}},
		JSON:  reflect.TypeFor[pageapi.VisualResult](),
		Title: "Add Reply Visual", Description: "Append an immutable HTML visual to a reply. What it may hold: the code-foundry skill's reference/rendering.md.",
		When: hasThreadOrCLI,
		Args: []ArgSpec{
			{Name: "html", Type: String, FileOrStdin: true, Required: true, Description: "HTML fragment, up to 256 KiB" + FileInput},
			{Name: "title", Type: String, Description: "Accessible label"},
			{Name: "thread", Type: String, Context: ContextThread, ID: ThreadID, Description: "Default: yours"},
		},
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			id := a.String("thread")
			if id == "" {
				return Result{}, InvalidArg("thread", "needs a thread (--thread, or run it inside a thread)")
			}
			html := a.String("html")
			if strings.TrimSpace(html) == "" {
				return Result{}, InvalidArg("html", "needs nonblank HTML")
			}
			item, err := d.Attach.ShowVisual(ctx, id, html, a.String("title"))
			if err != nil {
				return Result{}, err
			}
			return Result{Message: "shown visual " + item + " in thread " + id, JSON: pageapi.VisualResult{ThreadID: id, ItemID: item}}, nil
		},
	}
}

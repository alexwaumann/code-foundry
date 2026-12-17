package command

import (
	"context"
	"reflect"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

func (d ViewDeps) visualCommand() Command {
	return Command{
		Name: "view.visual", NoPalette: true, NoKeybinding: true, Category: "Thread",
		JSON:  reflect.TypeFor[VisualResult](),
		Title: "Show Reply Visual", Description: "Append an immutable HTML visual to a reply. See daemon.capabilities --group rendering.",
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
			res, err := d.Inline.ShowHtml(ctx, connect.NewRequest(&v1.ShowThreadHtmlRequest{ThreadId: id, Markup: html, Title: a.String("title")}))
			if err != nil {
				return Result{}, err
			}
			item := res.Msg.GetItem().GetId()
			return Result{Message: "shown visual " + item + " in thread " + id, JSON: VisualResult{ThreadID: id, ItemID: item}}, nil
		},
	}
}

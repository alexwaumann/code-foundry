package command

import (
	"context"
	"fmt"
	"reflect"
	"strings"
	"text/tabwriter"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A running thread's slash commands: thread.commands prints what the
// composer's "/" offers.

// SlashBackend is what thread.commands needs of internal/api's Thread.
type SlashBackend interface {
	SlashCommands(ctx context.Context, threadID string) ([]*v1.SlashCommand, error)
}

// RegisterSlash registers thread.commands.
func RegisterSlash(r *Registry, b SlashBackend) error {
	return r.RegisterAll(needs(b, Command{
		Name:      "thread.commands",
		JSON:      reflect.TypeFor[pageapi.SlashCommandList](),
		NoPalette: true,
		ReadOnly:  true,
		Title:     "Show Thread Slash Commands",
		Description: "Print the slash commands a running thread offers: Claude's own list (skills, user and project commands, plugin skills, " +
			"built-ins), minus those the app replaces or that only a terminal has use for.",
		Category:     "Thread",
		NoKeybinding: true,
		Args:         []ArgSpec{{Name: "id", Type: String, Required: true, Positional: true, Context: ContextThread, ID: ThreadID, Description: "Thread id" + IDHelp}},
		When:         hasThread,
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			res, err := b.SlashCommands(ctx, a.String("id"))
			if err != nil {
				return Result{}, err
			}
			// The text and --json (as thread.commands reads it) of one answer.
			return Result{Message: FormatSlashCommands(res), JSON: pageapi.SlashCommandList{Items: publicrecord.SlashCommands(res)}}, nil
		},
	})...)
}

// FormatSlashCommands is thread.commands' table: NAME, ARGS, DESCRIPTION (its first
// line, cut), in the thread's order.
func FormatSlashCommands(cs []*v1.SlashCommand) string {
	if len(cs) == 0 {
		return "no slash commands yet: Claude has not run in this thread"
	}
	var b strings.Builder
	fmt.Fprintf(&b, "%d slash commands\n", len(cs))
	tw := tabwriter.NewWriter(&b, 0, 0, 2, ' ', 0)
	fmt.Fprintln(tw, "NAME\tARGS\tDESCRIPTION")
	for _, c := range cs {
		fmt.Fprintf(tw, "/%s\t%s\t%s\n", c.GetName(), dash(c.GetArgumentHint()), firstLine(c.GetDescription()))
	}
	_ = tw.Flush()
	return strings.TrimRight(b.String(), "\n")
}

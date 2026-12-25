package command

import (
	"context"
	"fmt"
	"reflect"
	"slices"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// threadSnoozeOptions is thread.snooze-options: what a thread can be snoozed until now: its
// open, non-draft pull requests with their pending events, and running plugins' wake
// sources, each with the thread.snooze flags that pick it. It is the window's, for its Until
// event menu, which reads its JSON.
func threadSnoozeOptions(b ThreadBackend) Command {
	return Command{
		Name:         "thread.snooze-options",
		JSON:         reflect.TypeFor[pageapi.SnoozeChoices](),
		Internal:     ForWindow,
		ReadOnly:     true,
		Title:        "List Snooze Events",
		Description:  "List the events a thread can be snoozed until now: its open pull requests' pending events and plugins' wake sources.",
		Category:     "Thread",
		NoPalette:    true,
		NoKeybinding: true,
		Args:         []ArgSpec{positional(threadArg())},
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			res, err := b.SnoozeEvents(ctx, a.String("thread"))
			if err != nil {
				return Result{}, err
			}
			return Result{Message: snoozeEventsText(res), JSON: publicrecord.SnoozeChoices(res)}, nil
		},
	}
}

// snoozeEventsText lists the events one per line, each with its thread.snooze flags.
func snoozeEventsText(m *v1.SnoozeEventsResponse) string {
	var lines []string
	for _, p := range m.GetPullRequests() {
		lines = append(lines, fmt.Sprintf("#%d %s", p.GetNumber(), p.GetTitle()))
		repo, _, _ := strings.Cut(p.GetTarget(), "#")
		for _, c := range p.GetConditions() {
			lines = append(lines, fmt.Sprintf("  --repo %s --number %d --until %s", repo, p.GetNumber(), c))
		}
	}
	for _, p := range m.GetPlugins() {
		line := fmt.Sprintf("%s (%s): --plugin %s", p.GetTitle(), p.GetPluginName(), p.GetTarget())
		keys := make([]string, 0, len(p.GetArgs()))
		for k := range p.GetArgs() {
			keys = append(keys, k)
		}
		slices.Sort(keys)
		for _, k := range keys {
			line += " --arg " + k + "=" + p.GetArgs()[k]
		}
		lines = append(lines, line)
	}
	if len(lines) == 0 {
		return "nothing to snooze until: no open pull request with a pending event, and no running plugin's wake source"
	}
	return strings.Join(lines, "\n")
}

package command

import (
	"context"
	"encoding/json"
	"errors"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/theme"
)

// themeReportCommand is theme.report: the window, the one that derives a theme's colours, sends
// what it found short in each user theme it resolved. It sends every report it holds when it
// connects, then each new one, debounced; the last report per theme id is kept, in memory.
func themeReportCommand(d ThemeDeps) Command {
	return Command{
		Internal:     ForWindow,
		Name:         "theme.report",
		NoIndex:      true,
		NoPalette:    true,
		NoKeybinding: true,
		Title:        "Report Theme Contrast",
		Description: "Keep the window's contrast report on each user theme it names, for theme save and theme list: the pairs of slots that fall short " +
			"and the pinned slots whose rule now derives another colour. Nothing is kept when any report is refused.",
		Category: "Settings",
		Args: []ArgSpec{
			{Name: "reports", Type: String, Required: true, Description: `The reports, as JSON: [{"id", "version", "issues": [...], "stale": [...]}]`},
		},
		Run: func(_ context.Context, _ Context, a Args) (Result, error) {
			if d.Reports == nil {
				return Result{}, connect.NewError(connect.CodeUnimplemented, errors.New(themeNoReports))
			}
			var reps []theme.Report
			if json.Unmarshal([]byte(a.String("reports")), &reps) != nil {
				return Result{}, InvalidArg("reports", `want a JSON list of {"id", "version", "issues", "stale"}`)
			}
			if err := d.Reports.Publish(reps...); err != nil {
				return Result{}, InvalidArg("reports", "%v", err)
			}
			return Result{Message: "kept " + plural(len(reps), "report")}, nil
		},
	}
}

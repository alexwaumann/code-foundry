package command

import (
	"context"
	"fmt"
	"reflect"
	"strings"
	"text/tabwriter"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A thread's subagent runs (docs/notes/agents-1-daemon.md): thread.agents prints them;
// the GUI shows them on the thread info card.

// AgentsBackend is the slice of ThreadService the subagent view's commands need (the runs
// come with the items snapshot), in generated Connect signatures. thread.agents prints its read.
type AgentsBackend interface {
	ListItems(context.Context, *connect.Request[v1.ListThreadItemsRequest]) (*connect.Response[v1.ListThreadItemsResponse], error)
}

var (
	_ AgentsBackend = codefoundryv1connect.ThreadServiceHandler(nil)
	_ AgentsBackend = codefoundryv1connect.ThreadServiceClient(nil)
)

// RegisterAgents registers thread.agents and the subagent view's
// thread.agent.open and thread.agent.up (commands_agents_view.go).
func RegisterAgents(r *Registry, b AgentsBackend, e Emitter) error {
	if err := r.RegisterAll(agentViewCommands(b, e)...); err != nil {
		return err
	}
	return r.RegisterAll(
		Command{
			Name:      "thread.agents",
			JSON:      reflect.TypeFor[pageapi.ThreadAgentList](),
			NoPalette: true,
			ReadOnly:  true,
			Title:     "Show Thread Agents",
			Description: "Print a thread's subagent runs in spawn order, foreground and background, nested ones under their parent: type, model, " +
				"mode, status, elapsed time, tool uses and tokens, what each running one does and what each finished one reported. The header " +
				"counts the thread's own background shells (Bash run_in_background, Monitor) still running.",
			Category:     "Thread",
			NoKeybinding: true,
			Args:         []ArgSpec{{Name: "id", Type: String, Required: true, Positional: true, Context: ContextThread, ID: ThreadID, Description: "Thread id" + IDHelp}},
			When:         hasThread,
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				// One read, which the text shows and --json is.
				list, err := readOnce[pageapi.ThreadAgentList](ctx, r, uctx, "thread.agents", a, nil)
				if err != nil {
					return Result{}, err
				}
				return Result{Message: FormatAgents(list.Agents, time.Now()), JSON: list}, nil
			},
		},
	)
}

// agentRunning counts running runs: all, and the thread's own background ones (as the
// thread counts them).
func agentRunning(runs []pageapi.ThreadAgent) (all, background int) {
	for _, r := range runs {
		if r.Status != "running" {
			continue
		}
		all++
		if r.Background && r.SpawnDepth <= 1 {
			background++
		}
	}
	return all, background
}

// agentLabel is a run's name: its description, else its type.
func agentLabel(r pageapi.ThreadAgent) string {
	if r.Description != "" {
		return r.Description
	}
	return dash(r.AgentType)
}

// agentName is a run's name in the table, nested runs marked under their parent.
func agentName(r pageapi.ThreadAgent) string {
	name := agentLabel(r)
	if d := r.SpawnDepth; d > 1 {
		name = strings.Repeat("  ", int(d)-2) + "↳ " + name
	}
	return name
}

// agentModel is the model as requested, with its effort; "inherit" when the thread's.
func agentModel(r pageapi.ThreadAgent) string {
	m := r.Model
	if m == "" {
		m = "inherit"
	}
	if e := r.Effort; e != "" {
		m += " " + e
	}
	return m
}

// agentElapsed is how long a run has run: since it started (or last woke) while
// running, else Claude's duration, else its start to its end. 0 when unknown.
func agentElapsed(r pageapi.ThreadAgent, now time.Time) time.Duration {
	from := r.StartedAt
	if !r.ResumedAt.IsZero() {
		from = r.ResumedAt
	}
	switch {
	case r.Status == "running" && !from.IsZero():
		return max(now.Sub(from), 0)
	case r.DurationMS > 0:
		return time.Duration(r.DurationMS) * time.Millisecond
	case !from.IsZero() && !r.EndedAt.IsZero():
		return max(r.EndedAt.Sub(from), 0)
	}
	return 0
}

// shortDuration is "12s", "3m 04s", "1h 02m"; "-" for none.
func shortDuration(d time.Duration) string {
	switch {
	case d <= 0:
		return "-"
	case d < time.Minute:
		return fmt.Sprintf("%ds", int(d.Seconds()))
	case d < time.Hour:
		return fmt.Sprintf("%dm %02ds", int(d.Minutes()), int(d.Seconds())%60)
	default:
		return fmt.Sprintf("%dh %02dm", int(d.Hours()), int(d.Minutes())%60)
	}
}

// shortTokens is "850", "14.1k", "1.2M"; "-" for none.
func shortTokens(n int64) string {
	switch {
	case n <= 0:
		return "-"
	case n < 1000:
		return fmt.Sprint(n)
	case n < 1_000_000:
		return fmt.Sprintf("%.1fk", float64(n)/1000)
	default:
		return fmt.Sprintf("%.1fM", float64(n)/1_000_000)
	}
}

// FormatAgents renders a thread's runs as thread.agents reads them, as a table (now times the
// running ones), then each running run's activity and each finished one's report or error.
func FormatAgents(runs []pageapi.ThreadAgent, now time.Time) string {
	if len(runs) == 0 {
		return "no subagent runs in this thread"
	}
	all, background := agentRunning(runs)
	var b strings.Builder
	fmt.Fprintf(&b, "Agents: %d running (%d in the background) · %d this thread\n", all, background, len(runs))
	tw := tabwriter.NewWriter(&b, 0, 0, 2, ' ', 0)
	fmt.Fprintln(tw, "NAME\tTYPE\tMODEL\tMODE\tSTATUS\tELAPSED\tTOOLS\tTOKENS")
	for _, r := range runs {
		mode := "foreground"
		if r.Background {
			mode = "background"
		}
		tools := "-"
		if n := r.ToolUses; n > 0 {
			tools = fmt.Sprint(n)
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n", agentName(r), dash(r.AgentType), agentModel(r), mode,
			dash(string(r.Status)), shortDuration(agentElapsed(r, now)), tools, shortTokens(int64(r.ContextTokens)))
	}
	_ = tw.Flush()
	var lines []string
	for _, r := range runs {
		var what string
		switch r.Status {
		case "running":
			what = firstLine(r.Activity)
			if t := r.LastTool; t != "" {
				what = strings.TrimSpace(what + " (" + t + ")")
			}
		case "failed":
			what = "error: " + firstLine(r.Error)
		default:
			what = firstLine(r.Summary)
		}
		if what != "" {
			lines = append(lines, fmt.Sprintf("%s: %s", agentLabel(r), what))
		}
	}
	if len(lines) > 0 {
		b.WriteString("\n" + strings.Join(lines, "\n"))
	}
	return strings.TrimRight(b.String(), "\n")
}

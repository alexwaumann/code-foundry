package command

import (
	"cmp"
	"context"
	"fmt"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"text/tabwriter"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Token usage. usage.get's read has every bucket with its price, so the text here only
// adds up.

// usageRow is one model's row of the table, or the total's.
type usageRow struct {
	pageapi.UsageBucket
	tokens int
	share  float64 // of the cost of all, 0..1; 0 when unpriced
}

func (m *usageRow) add(b pageapi.UsageBucket) {
	m.Requests += b.Requests
	m.Input += b.Input
	m.Output += b.Output
	m.CacheRead += b.CacheRead
	m.CacheWrite5m += b.CacheWrite5m
	m.CacheWrite1h += b.CacheWrite1h
	m.CostUSD += b.CostUSD
	m.CacheSavingsUSD += b.CacheSavingsUSD
	m.Unpriced = m.Unpriced || b.Unpriced
	m.tokens += b.Input + b.Output + b.CacheRead + b.CacheWrite5m + b.CacheWrite1h
}

// sumUsage adds the buckets up per model (by cost, then tokens, then name) and in total.
func sumUsage(buckets []pageapi.UsageBucket) (models []usageRow, total usageRow) {
	total.Model = "TOTAL"
	byModel := map[string]*usageRow{}
	for _, b := range buckets {
		m, ok := byModel[b.Model]
		if !ok {
			m = &usageRow{UsageBucket: pageapi.UsageBucket{Model: b.Model}}
			byModel[b.Model] = m
		}
		m.add(b)
		total.add(b)
	}
	for _, m := range byModel {
		if !m.Unpriced && total.CostUSD > 0 {
			m.share = m.CostUSD / total.CostUSD
		}
		models = append(models, *m)
	}
	if total.CostUSD > 0 {
		total.share = 1
	}
	slices.SortFunc(models, func(a, b usageRow) int {
		return cmp.Or(cmp.Compare(b.CostUSD, a.CostUSD), cmp.Compare(b.tokens, a.tokens), strings.Compare(a.Model, b.Model))
	})
	return models, total
}

// renderAgentUsage is the table of a thread's subagents under its usage.
func renderAgentUsage(agents []pageapi.ThreadAgent) string {
	if len(agents) == 0 {
		return ""
	}
	var sb strings.Builder
	running := 0
	for _, a := range agents {
		if a.State == "running" {
			running++
		}
	}
	noun := "subagents"
	if len(agents) == 1 {
		noun = "subagent"
	}
	fmt.Fprintf(&sb, "\n%d %s (%d running), included above:\n\n", len(agents), noun, running)
	tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
	_, _ = fmt.Fprintln(tw, "STATUS\tSUBAGENT\tTYPE\tMODEL\tREQUESTS\tTOKENS\tCOST")
	for _, a := range agents {
		desc := cmp.Or(a.Description, a.ID)
		if a.Background {
			desc += " (background)"
		}
		cost := formatUSD(a.CostUSD)
		if a.Unpriced {
			cost += " + unpriced"
		}
		var t pageapi.ThreadTokens
		if a.Usage != nil {
			t = *a.Usage
		}
		_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\t%s\n", a.State, desc, cmp.Or(a.AgentType, "—"), cmp.Or(a.Model, "inherited"),
			groupInt(int64(t.Requests)), formatTokens(int64(t.Input+t.Output+t.CacheRead+t.CacheWrite)), cost)
	}
	_ = tw.Flush()
	return sb.String()
}

// formatTokens is a compact count: 812, 41.2K, 12.3M, 1.05B.
func formatTokens(n int64) string {
	f := float64(n)
	switch {
	case n < 1_000:
		return strconv.FormatInt(n, 10)
	case n < 1_000_000:
		return trimZero(strconv.FormatFloat(f/1e3, 'f', 1, 64)) + "K"
	case n < 1_000_000_000:
		return trimZero(strconv.FormatFloat(f/1e6, 'f', 1, 64)) + "M"
	default:
		return trimZero(strconv.FormatFloat(f/1e9, 'f', 2, 64)) + "B"
	}
}

func trimZero(s string) string { return strings.TrimSuffix(s, ".0") }

// formatUSD shows cents, or four decimals under a cent so small threads are not $0.00.
func formatUSD(v float64) string {
	if v > 0 && v < 0.01 {
		return "$" + strconv.FormatFloat(v, 'f', 4, 64)
	}
	return "$" + strconv.FormatFloat(v, 'f', 2, 64)
}

// groupInt formats n with thousands separators.
func groupInt(n int64) string {
	s := strconv.FormatInt(n, 10)
	neg := strings.HasPrefix(s, "-")
	s = strings.TrimPrefix(s, "-")
	var b strings.Builder
	for i, r := range s {
		if i > 0 && (len(s)-i)%3 == 0 {
			b.WriteByte(',')
		}
		b.WriteRune(r)
	}
	if neg {
		return "-" + b.String()
	}
	return b.String()
}

// renderUsage is usage.get's text: a heading, the per-model table with totals, and
// the kinds of token in full.
func renderUsage(heading string, rep pageapi.UsageReport) string {
	var sb strings.Builder
	models, t := sumUsage(rep.Buckets)
	cost := formatUSD(t.CostUSD)
	if t.Unpriced {
		cost += " + unpriced"
	}
	requests := "requests"
	if t.Requests == 1 {
		requests = "request"
	}
	fmt.Fprintf(&sb, "%s: %s %s · %s tokens · %s\n", heading, groupInt(int64(t.Requests)), requests, formatTokens(int64(t.tokens)), cost)
	if len(models) == 0 {
		sb.WriteString("No usage yet.\n")
		return sb.String()
	}
	sb.WriteString("\n")
	tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
	row := func(m usageRow) {
		cost, share := formatUSD(m.CostUSD), strconv.FormatFloat(m.share*100, 'f', 0, 64)+"%"
		if m.Unpriced && m.Model != "TOTAL" {
			cost, share = "—", "—"
		}
		_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\n", m.Model, groupInt(int64(m.Requests)), formatTokens(int64(m.tokens)), cost, share)
	}
	_, _ = fmt.Fprintln(tw, "MODEL\tREQUESTS\tTOKENS\tCOST\tSHARE")
	for _, m := range models {
		row(m)
	}
	row(t)
	_ = tw.Flush()
	fmt.Fprintf(&sb, "\nInput %s · Output %s · Cache read %s · Cache write 5m %s · Cache write 1h %s\n", groupInt(int64(t.Input)),
		groupInt(int64(t.Output)), groupInt(int64(t.CacheRead)), groupInt(int64(t.CacheWrite5m)), groupInt(int64(t.CacheWrite1h)))
	fmt.Fprintf(&sb, "Cache savings %s\n", formatUSD(t.CacheSavingsUSD))
	return sb.String()
}

// RegisterUsage registers usage.get, the CLI's token usage report. The GUI's entry point
// is usage.open.
func RegisterUsage(r *Registry) error {
	return r.Register(Command{
		Name:      "usage.get",
		JSON:      reflect.TypeFor[pageapi.UsageReport](),
		NoPalette: true,
		ReadOnly:  true,
		Title:     "Show Token Usage",
		Description: "Print the tokens used and their cost at Claude API rates, per model with totals: of one thread (default inside a thread: " +
			"that thread) or one of its subagents, else of every thread there ever was. --json has them by day and model.",
		Category:     "View",
		NoKeybinding: true,
		Args: []ArgSpec{
			{Name: "thread", Type: String, Positional: true, Context: ContextThread, ID: ThreadID,
				Description: "The thread (default: the thread this runs in, $CODE_FOUNDRY_THREAD; outside a thread: every thread, removed ones too)" + IDHelp},
			{Name: "agent", Type: String, Description: "Only this subagent of the thread: its id in thread agents"},
			{Name: "all", Type: Bool, Description: "Every thread, removed ones too, also inside a thread"},
			{Name: "from", Type: String, Description: "Only what was used on this day and later (YYYY-MM-DD, UTC)"},
			{Name: "to", Type: String, Description: "Only what was used on this day and earlier (YYYY-MM-DD, UTC)"},
		},
		// CLI only: the palette has usage.open, which opens the Usage page.
		When: func(c Context) bool { return c.ActiveView == "" },
		Run: func(ctx context.Context, uctx Context, args Args) (Result, error) {
			id, more := args.String("thread"), map[string]any{}
			if args.Bool("all") {
				if args.Given("thread") {
					return Result{}, InvalidArg("all", "with a thread: pass one or the other")
				}
				id, more["thread"] = "", nil // the default, of a command run in a thread
			}
			rep, err := readOnce[pageapi.UsageReport](ctx, r, uctx, "usage.get", args, more)
			if err != nil {
				return Result{}, err
			}
			var days string
			switch from, to := args.String("from"), args.String("to"); {
			case from != "" && to != "":
				days = " from " + from + " to " + to
			case from != "":
				days = " since " + from
			case to != "":
				days = " until " + to
			}
			if id == "" {
				return Result{Message: strings.TrimRight(renderUsage("All threads, removed ones too"+days, rep), "\n"), JSON: rep}, nil
			}
			threads, err := readOperation[pageapi.ThreadListResult](ctx, r, "thread.list", pageapi.ThreadFilter{Thread: []string{id}})
			if err != nil {
				return Result{}, err
			}
			heading := "Thread " + id
			if len(threads.Items) == 1 && threads.Items[0].Name != "" {
				heading += " (" + threads.Items[0].Name + ")"
			}
			if agent := args.String("agent"); agent != "" {
				heading = "Subagent " + agent + " of thread " + strings.TrimPrefix(heading, "Thread ")
			}
			text := renderUsage(heading+days, rep)
			// What a subagent used has no days here, so only the whole thread's report lists them.
			if days == "" && args.String("agent") == "" {
				agents, err := readOperation[pageapi.ThreadAgentList](ctx, r, "thread.agents", pageapi.OnThread{Thread: pageapi.Thread(id)})
				if err != nil {
					return Result{}, err
				}
				text += renderAgentUsage(agents.Items)
			}
			return Result{Message: strings.TrimRight(text, "\n"), JSON: rep}, nil
		},
	})
}

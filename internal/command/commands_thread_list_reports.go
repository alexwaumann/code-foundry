package command

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"text/tabwriter"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// thread.list --report: the reports of many threads in one call, for an agent that created
// them and would otherwise read each one or harvest its wake messages. The read filters by
// the report's status; this is how the text shows them.

// reportStatus is s's report status as --report names it: none without a report.
func reportStatus(s pageapi.ThreadSummary) string {
	if s.Report == nil {
		return "none"
	}
	return string(s.Report.Status)
}

// resolveCreatedBy is a created-by filter as ThreadFilter takes it: "" and "user" as
// they are, else the full id of the thread it names (an id or a unique suffix).
func resolveCreatedBy(ctx context.Context, b ThreadBackend, by string) (string, error) {
	by = strings.TrimSpace(by)
	if by == "" || by == "user" {
		return by, nil
	}
	ids, err := threadIDs(b)(ctx)
	if err != nil {
		return "", err
	}
	return ResolveID(ThreadID, "created-by", by, ids)
}

// formatThreadReports is thread.list's text with --report: one aligned line per thread, a
// "(data)" marker for a report with JSON data, which thread.list on that thread prints, or why
// the list is empty. With descendants-of the reports are a subtree in tree order: each name
// indented for its depth (subtreeName), its cost before the summary, and a total line.
func formatThreadReports(list pageapi.ThreadListResult, f listShown) string {
	threads := list.Items
	if len(threads) == 0 {
		return f.empty()
	}
	var cost float64
	var sb strings.Builder
	tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
	for i, s := range threads {
		st, summary, stale := reportStatus(s), "", false
		var data json.RawMessage
		if s.Report != nil {
			summary, data, stale = oneLineText(s.Report.Summary), s.Report.Data, s.Report.Stale
		}
		if st == "none" {
			st = "-"
		}
		name := s.Name
		if name == "" {
			name = "(unnamed)"
		}
		if !s.RemovedAt.IsZero() {
			// The status column says removed; the last report goes before its summary.
			switch {
			case st == "-":
				summary = "no report"
			case summary == "":
				summary = "last report " + st
			default:
				summary = "last report " + st + ": " + summary
			}
			st = "removed"
		}
		if data != nil {
			summary = strings.TrimSpace(summary + " (data)")
		}
		if stale {
			st += "*"
			summary = strings.TrimSpace(summary + " " + staleNote)
		}
		if f.tree {
			depth := int32(0)
			if i < len(list.Depths) {
				depth = list.Depths[i]
			}
			name = subtreeName(name, depth) + "\t" + formatUSD(s.CostUSD)
			cost += s.CostUSD
		}
		_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\t%s\n", s.ID, st, name, summary)
	}
	_ = tw.Flush()
	var out []string
	for line := range strings.SplitSeq(strings.TrimRight(sb.String(), "\n"), "\n") {
		out = append(out, strings.TrimRight(line, " "))
	}
	if f.tree {
		out = append(out, subtreeTotal(len(threads), cost))
	}
	return strings.Join(out, "\n") + f.cut(list)
}

// oneLineText joins a text's lines with spaces.
func oneLineText(s string) string { return strings.Join(strings.Fields(s), " ") }

package command

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"text/tabwriter"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// thread.reports (docs/notes/agent-cli-feedback-2.md): the reports of many threads in
// one call, for an agent that created them and would otherwise read each with
// thread.get or harvest its wake messages. It reads ThreadService.List with a
// ThreadFilter like thread.list; the report status is filtered here, since the filter
// has no field for it. --json has a compact ReportedThread for each, not whole threads.

// ThreadReportsStatuses are thread.reports' status values: a report status
// (ThreadReportStatuses), finished for the daemon's own, or none for threads without a
// report.
var ThreadReportsStatuses = append(slices.Clone(ThreadReportStatuses), "finished", "none")

// ReportedThreadList is thread.reports' --json.
type ReportedThreadList struct {
	Items []ReportedThread `json:"items"`
	More  bool             `json:"more" doc:"There are more than limit let through."`
	Total int              `json:"total" doc:"How many there are without limit."`
}

// ReportedThread is a thread in thread.reports' --json: who it is and how its task went.
type ReportedThread struct {
	ID        string                `json:"id"`
	Name      string                `json:"name,omitempty"`
	Status    pageapi.ThreadStatus  `json:"status,omitempty" doc:"What it is doing. Left out for a removed thread."`
	Report    *pageapi.ThreadReport `json:"report,omitempty" doc:"How its task went, as thread.get has it. Left out until it reports or its turn ends."`
	CreatedBy string                `json:"createdBy,omitempty" doc:"The thread that made it. Left out for one that the user started."`
	Labels    []string              `json:"labels"`
	RemovedAt time.Time             `json:"removedAt,omitzero" doc:"When it was removed: with all, a thread removed in the last day."`
	CostUSD   float64               `json:"costUsd" doc:"What it cost at Claude API rates, until it was removed for a removed one."`
	Depth     *int32                `json:"depth,omitempty" doc:"With descendantsOf: how far below that thread it is. 0 is the thread itself."`
}

// removed reports whether r is a thread that was removed.
func (r ReportedThread) removed() bool { return !r.RemovedAt.IsZero() }

// reportStatus is r's report status as --status names it: none without a report.
func (r ReportedThread) reportStatus() string {
	if r.Report == nil {
		return "none"
	}
	return string(r.Report.Status)
}

// RegisterThreadReports registers thread.reports.
func RegisterThreadReports(r *Registry, b ThreadBackend) error {
	return r.Register(Command{
		Name:      "thread.reports",
		JSON:      reflect.TypeFor[ReportedThreadList](),
		NoPalette: true,
		ReadOnly:  true,
		Title:     "Show Thread Reports",
		Description: "The reports of threads: one line each " +
			"(`-`: no report yet; `(data)`: it has JSON data, see full; `*`: from before its last message). --json: items, with more and total.",
		Category:     "Thread",
		NoKeybinding: true,
		Args: []ArgSpec{
			{Name: "created-by", Type: String, Description: "Only threads created by this thread (id or suffix); user: by the user"},
			{Name: "label", Type: String, Description: "Comma-separated labels, all required"},
			{Name: "status", Type: Enum, Enum: ThreadReportsStatuses, Description: "Only threads with this report; none: not reported"},
			{Name: "archived", Type: Bool, Description: "Include archived threads"},
			{Name: "all", Type: Bool, Description: "Archived and removed too"},
			{Name: "full", Type: Bool, Description: "Print each report's JSON data"},
			{Name: "limit", Type: Int, Description: "At most this many, most recently active first (0: all)"},
			descendantsArg("only it and the threads below it, as a tree (each lead before its workers) with costs and a total line"),
		},
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			limit := a.Int("limit")
			if limit < 0 {
				return Result{}, InvalidArg("limit", "limit must be 0 (no limit) or more, not %d", limit)
			}
			by, err := resolveCreatedBy(ctx, b, a.String("created-by"))
			if err != nil {
				return Result{}, err
			}
			// all here only adds the archived and removed threads: ThreadFilter.all would
			// also drop created-by and labels, which this command is for.
			f := &v1.ThreadFilter{IncludeArchived: a.Bool("archived") || a.Bool("all"), IncludeRemoved: a.Bool("all"), CreatedBy: by,
				Labels: splitList(a.String("label")), DescendantsOf: a.String("descendants-of")}
			res, err := b.List(ctx, connect.NewRequest(&v1.ListThreadsRequest{Filter: f}))
			if err != nil {
				return Result{}, err
			}
			all := make([]ReportedThread, 0, len(res.Msg.GetThreads())+len(res.Msg.GetRemoved()))
			for _, s := range res.Msg.GetThreads() {
				all = append(all, threadReport(s))
			}
			for _, r := range res.Msg.GetRemoved() {
				all = append(all, removedReport(r))
			}
			out := filterReports(all, a.String("status"), limit)
			msg := formatThreadReports(out.Items, f, a.Bool("full"))
			if out.More {
				msg += fmt.Sprintf("\n(the %d most recently active of %d; a larger --limit lists more)", len(out.Items), out.Total)
			}
			return Result{Message: msg, JSON: out}, nil
		},
	})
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

// filterReports keeps the reports whose status is status ("" any, "none" no report),
// at most limit of them (0: all).
func filterReports(reports []ReportedThread, status string, limit int) ReportedThreadList {
	out := ReportedThreadList{Items: []ReportedThread{}}
	for _, r := range reports {
		if status != "" && r.reportStatus() != status {
			continue
		}
		out.Total++
		if limit > 0 && len(out.Items) == limit {
			out.More = true
			continue
		}
		out.Items = append(out.Items, r)
	}
	return out
}

// threadReport is s for thread.reports' --json.
func threadReport(s *v1.Thread) ReportedThread {
	t := publicrecord.Thread(s)
	return ReportedThread{
		ID: t.ID, Name: t.Name, Status: t.Status, Report: t.Report, CreatedBy: t.CreatedBy, Labels: orEmpty(t.Labels),
		CostUSD: t.CostUSD, Depth: s.Depth,
	}
}

// formatThreadReports is thread.reports' text: one aligned line per thread, each with
// its JSON data indented under it when full is set (else a "(data)" marker), or why
// the list is empty. With f.descendants_of the reports are a subtree in tree order:
// each name indented for its depth (subtreeName), its cost before the summary, and a
// total line.
func formatThreadReports(reports []ReportedThread, f *v1.ThreadFilter, full bool) string {
	if len(reports) == 0 {
		if !f.GetIncludeArchived() {
			return "no threads (archived threads are left out; --archived includes them)"
		}
		if !f.GetIncludeRemoved() {
			return "no threads (removed threads are left out; --all includes them)"
		}
		return "no threads"
	}
	tree := f.GetDescendantsOf() != ""
	var cost float64
	var sb strings.Builder
	tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
	for _, r := range reports {
		st, summary, data, stale := r.reportStatus(), "", "", false
		if r.Report != nil {
			summary, data, stale = oneLineText(r.Report.Summary), r.Report.Data, r.Report.Stale
		}
		if st == "none" {
			st = "-"
		}
		name := r.Name
		if name == "" {
			name = "(unnamed)"
		}
		if r.removed() {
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
		if data != "" && !full {
			summary = strings.TrimSpace(summary + " (data)")
		}
		if stale {
			st += "*"
			summary = strings.TrimSpace(summary + " " + staleNote)
		}
		if tree {
			name = subtreeName(name, r.depth()) + "\t" + formatUSD(r.CostUSD)
			cost += r.CostUSD
		}
		_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\t%s\n", r.ID, st, name, summary)
	}
	_ = tw.Flush()
	// The data goes in after the alignment: a line without cells would end tabwriter's
	// column block and misalign the rows after it.
	lines := strings.Split(strings.TrimRight(sb.String(), "\n"), "\n")
	var out []string
	for i, line := range lines {
		out = append(out, strings.TrimRight(line, " "))
		if data := reportDataJSON(reports[i]); full && len(data) > 0 {
			var buf bytes.Buffer
			if json.Indent(&buf, data, "    ", "  ") == nil {
				out = append(out, "    "+buf.String())
			}
		}
	}
	if tree {
		out = append(out, subtreeTotal(len(reports), cost))
	}
	return strings.Join(out, "\n")
}

// reportDataJSON is r's report's data as JSON: the object as it is, a JSON string should it
// not parse, nil without one.
func reportDataJSON(r ReportedThread) json.RawMessage {
	if r.Report == nil || r.Report.Data == "" {
		return nil
	}
	if json.Valid([]byte(r.Report.Data)) {
		return json.RawMessage(r.Report.Data)
	}
	s, _ := json.Marshal(r.Report.Data) // a string always marshals
	return s
}

// depth is r's Depth, 0 without one.
func (r ReportedThread) depth() int32 {
	if r.Depth == nil {
		return 0
	}
	return *r.Depth
}

// oneLineText joins a text's lines with spaces.
func oneLineText(s string) string { return strings.Join(strings.Fields(s), " ") }

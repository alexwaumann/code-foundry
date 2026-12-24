package commandtest

import (
	"context"
	"slices"
	"time"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
)

// current is Current (default: a CONNECTED thread) with id, a copy.
func (s *Thread) current(id string) *v1.Thread {
	cur := &v1.Thread{State: v1.ThreadState_THREAD_STATE_CONNECTED}
	if s.Current != nil {
		cur = proto.CloneOf(s.Current)
	}
	cur.Id = id
	return cur
}

// Label returns Current with the labels edited: clear, then remove, then add (sorted,
// deduplicated; no validation).
func (s *Thread) Label(_ context.Context, p command.LabelThreadParams) (*v1.Thread, error) {
	if err := s.do(p); err != nil {
		return nil, err
	}
	cur := s.current(p.ID)
	var labels []string
	if !p.Clear {
		labels = slices.DeleteFunc(slices.Clone(cur.GetLabels()), func(l string) bool { return slices.Contains(p.Remove, l) })
	}
	labels = append(labels, p.Add...)
	slices.Sort(labels)
	cur.Labels = slices.Compact(labels)
	return cur, nil
}

// Report returns Current with the report set, report_at at unix ms 1; a summary over
// 1000 characters is cut like the store's (thread.CutReportSummary, without the trim).
func (s *Thread) Report(_ context.Context, p command.ReportThreadParams) (*command.ReportThreadResult, error) {
	if err := s.do(p); err != nil {
		return nil, err
	}
	cur := s.current(p.ID)
	summary, cutFrom := []rune(p.Summary), 0
	if len(summary) > 1000 {
		summary, cutFrom = append(summary[:999:999], '…'), len(summary)
	}
	cur.ReportStatus, cur.ReportSummary, cur.ReportData = p.Status, string(summary), p.Data
	cur.ReportAt = timestamppb.New(time.UnixMilli(1))
	return &command.ReportThreadResult{Thread: cur, SummaryCutFrom: cutFrom}, nil
}

// SetThreadBudget is a call of Thread.SetBudget.
type SetThreadBudget struct {
	ID        string
	BudgetUSD float64
}

// SetBudget returns Current with the budget set.
func (s *Thread) SetBudget(_ context.Context, id string, budgetUSD float64) (*v1.Thread, error) {
	if err := s.do(SetThreadBudget{id, budgetUSD}); err != nil {
		return nil, err
	}
	cur := s.current(id)
	cur.BudgetUsd = budgetUSD
	return cur, nil
}

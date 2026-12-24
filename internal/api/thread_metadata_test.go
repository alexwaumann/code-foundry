package api

import (
	"context"
	"slices"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

func TestThreadMetadataMapping(t *testing.T) {
	fake, h, _ := newThreadServer(t)
	ctx := context.Background()
	at := time.Date(2026, 10, 17, 9, 0, 0, 0, time.UTC)
	fake.Put(thread.Thread{ID: "s-1", Name: "Parent", State: thread.StateConnected})
	fake.Put(thread.Thread{ID: "s-2", State: thread.StateConnected, CreatedBy: "s-1", CreatedByName: "Parent", Brief: "say hi",
		Labels: []string{"a", "b"}, BudgetUSD: 5, BudgetHitUSD: 5,
		Report: thread.Report{Status: thread.ReportBlocked, Summary: "need a key", Data: `{"n":1}`, At: at}})
	got, err := h.Get(ctx, "s-2", false)
	if err != nil {
		t.Fatal(err)
	}
	p := got
	if p.GetCreatedBy() != "s-1" || p.GetCreatedByName() != "Parent" || p.GetBrief() != "say hi" ||
		!slices.Equal(p.GetLabels(), []string{"a", "b"}) || p.GetBudgetUsd() != 5 ||
		p.GetReportStatus() != v1.ThreadReportStatus_THREAD_REPORT_STATUS_BLOCKED || p.GetReportSummary() != "need a key" ||
		p.GetReportData() != `{"n":1}` || !p.GetReportAt().AsTime().Equal(at) {
		t.Errorf("mapping = %v", p)
	}
	// Nothing set: no report time.
	got, _ = h.Get(ctx, "s-1", false)
	if p := got; p.GetReportAt() != nil || p.GetLabels() != nil || p.GetReportStatus() != v1.ThreadReportStatus_THREAD_REPORT_STATUS_UNSPECIFIED {
		t.Errorf("empty mapping = %v", p)
	}

	res, err := h.Create(ctx, command.CreateThreadParams{ProjectID: "r1", CreatedBy: "s-1", Brief: " b ",
		Labels: []string{"Y", "x"}, BudgetUSD: 1.5})
	if err != nil {
		t.Fatal(err)
	}
	if s := res.Thread; s.GetCreatedBy() != "s-1" || s.GetCreatedByName() != "Parent" || s.GetBrief() != "b" ||
		!slices.Equal(s.GetLabels(), []string{"x", "y"}) || s.GetBudgetUsd() != 1.5 {
		t.Errorf("Create = %v", s)
	}
	for _, req := range []command.CreateThreadParams{
		{ProjectID: "r1", CreatedBy: "s-nope"},
		{ProjectID: "r1", Labels: []string{"no way"}},
		{ProjectID: "r1", BudgetUSD: -1},
	} {
		if _, err := h.Create(ctx, req); connect.CodeOf(err) != connect.CodeInvalidArgument {
			t.Errorf("Create(%v) = %v, want invalid argument", req, err)
		}
	}
}

func TestThreadLabelReportBudget(t *testing.T) {
	fake, h, _ := newThreadServer(t)
	ctx := context.Background()
	fake.Put(thread.Thread{ID: "s-1", State: thread.StateConnected, Labels: []string{"test"}})

	lab, err := h.Label(ctx, command.LabelThreadParams{ID: "s-1", Add: []string{"x"}, Remove: []string{"test"}})
	if err != nil || !slices.Equal(lab.GetLabels(), []string{"x"}) {
		t.Fatalf("Label = %v, %v", lab, err)
	}
	// A kanban page moves a card: remove every column's label, add the new column's.
	move, err := h.Label(ctx, command.LabelThreadParams{ID: "s-1",
		Add: []string{"kanban/review"}, Remove: []string{"kanban/todo", "kanban/review", "kanban/done"}})
	if err != nil || !slices.Equal(move.GetLabels(), []string{"kanban/review", "x"}) {
		t.Fatalf("Label move = %v, %v", move, err)
	}
	if _, err := h.Label(ctx, command.LabelThreadParams{ID: "nope", Clear: true}); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("unknown: %v", err)
	}

	rep, err := h.Report(ctx, command.ReportThreadParams{ID: "s-1", Status: v1.ThreadReportStatus_THREAD_REPORT_STATUS_DONE,
		Summary: "all good", Data: `{"n": 1}`})
	if p := rep.Thread; err != nil || p.GetReportStatus() != v1.ThreadReportStatus_THREAD_REPORT_STATUS_DONE ||
		p.GetReportSummary() != "all good" || p.GetReportData() != `{"n":1}` || p.GetReportAt() == nil {
		t.Fatalf("Report = %v, %v", rep, err)
	}
	for _, req := range []command.ReportThreadParams{
		{ID: "s-1"},
		{ID: "s-1", Status: v1.ThreadReportStatus_THREAD_REPORT_STATUS_DONE, Data: "[1]"},
	} {
		if _, err := h.Report(ctx, req); connect.CodeOf(err) != connect.CodeInvalidArgument {
			t.Errorf("Report(%v) = %v", req, err)
		}
	}

	b, err := h.SetBudget(ctx, "s-1", 0.25)
	if err != nil || b.GetBudgetUsd() != 0.25 {
		t.Fatalf("SetBudget = %v, %v", b, err)
	}
	if _, err := h.SetBudget(ctx, "s-1", -1); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Errorf("negative: %v", err)
	}
	want := []string{"Label s-1 add=x remove=test clear=false", "Label s-1 add=kanban/review remove=kanban/todo,kanban/review,kanban/done clear=false", "Label nope add= remove= clear=true",
		"Report s-1 done all good", "Report s-1 none ", "Report s-1 done ", "SetBudget s-1 0.25", "SetBudget s-1 -1"}
	if got := fake.Calls(); !slices.Equal(got, want) {
		t.Errorf("calls = %q, want %q", got, want)
	}
}

package api

import (
	"context"
	"slices"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// Thread metadata for agent-created threads: the mapping of created_by, brief, labels,
// the report and the budget, and the Label, Report and SetBudget handlers. The store
// validates; the store's commit publishes the thread on the thread list.

// metadataToProto sets s's metadata on p.
func metadataToProto(s thread.Thread, p *v1.Thread) {
	p.CreatedBy, p.CreatedByName, p.Brief = s.CreatedBy, s.CreatedByName, s.Brief
	p.Labels = slices.Clone(s.Labels)
	p.ReportStatus = v1.ThreadReportStatus(s.Report.Status)
	p.ReportSummary, p.ReportData = s.Report.Summary, s.Report.Data
	p.ReportAt = timestamp(s.Report.At)
	p.TurnStartedAt, p.ReportStale = timestamp(s.TurnStartedAt), s.ReportStale()
	p.BudgetUsd = s.BudgetUSD
}

// Label adds and removes a thread's labels.
func (h *Thread) Label(ctx context.Context, p command.LabelThreadParams) (*v1.Thread, error) {
	s, err := h.store.Label(ctx, p.ID, p.Add, p.Remove, p.Clear)
	if err != nil {
		return nil, threadError(err)
	}
	return threadToProto(s), nil
}

// Ask sends a created thread's question to its creator.
func (h *Thread) Ask(ctx context.Context, id, question, assuming string) (*command.AskThreadResult, error) {
	creator, repeated, err := h.store.Ask(ctx, id, question, assuming)
	if err != nil {
		return nil, threadError(err)
	}
	return &command.AskThreadResult{Creator: threadToProto(creator), Repeated: repeated}, nil
}

// PassUp passes a worker's question or permission prompt up to the user for its lead.
func (h *Thread) PassUp(ctx context.Context, leadThreadID, workerID, requestID string) (*command.PassUpQuestionResult, error) {
	res, err := h.store.PassUp(ctx, asker(ctx, leadThreadID), workerID, requestID)
	if err != nil {
		return nil, threadError(err)
	}
	return &command.PassUpQuestionResult{
		Worker: threadToProto(res.Worker), ThreadAsk: res.Kind == thread.PassUpAsk, Question: res.Question, Item: itemToProto(res.Item),
		Permission: res.Kind == thread.PassUpPermission,
	}, nil
}

// Report records a thread's report, replacing the previous one.
func (h *Thread) Report(ctx context.Context, p command.ReportThreadParams) (*command.ReportThreadResult, error) {
	s, err := h.store.Report(ctx, p.ID, thread.Report{
		Status: thread.ReportStatus(p.Status), Summary: p.Summary, Data: p.Data,
	})
	if err != nil {
		return nil, threadError(err)
	}
	return &command.ReportThreadResult{Thread: threadToProto(s), SummaryCutFrom: thread.ReportSummaryCut(p.Summary)}, nil
}

// SetBudget sets a thread's spending limit.
func (h *Thread) SetBudget(ctx context.Context, id string, budgetUSD float64) (*v1.Thread, error) {
	s, err := h.store.SetBudget(ctx, id, budgetUSD)
	if err != nil {
		return nil, threadError(err)
	}
	return threadToProto(s), nil
}

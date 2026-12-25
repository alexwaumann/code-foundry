package publicrecord

import (
	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Removed is what is kept of a thread that was removed, as thread.list gives it.
func Removed(m *v1.RemovedThread) pageapi.ThreadSummary {
	gone := pageapi.ThreadSummary{
		ID: m.GetId(), Name: m.GetName(), RemovedAt: Time(m.GetRemovedAt()), CreatedBy: m.GetCreatedBy(), Labels: orEmpty(m.GetLabels()), ProjectID: m.GetProjectId(),
		CostUSD: m.GetCostUsd(), Unpriced: m.GetUnpriced(), BudgetUSD: m.GetBudgetUsd(),
		ProjectIDs: []string{}, Checkouts: []pageapi.ThreadCheckout{}, LinkedPullRequests: []pageapi.LinkedPullRequest{},
	}
	if m.GetProjectId() != "" {
		gone.ProjectIDs = []string{m.GetProjectId()}
	}
	if m.GetReportStatus() != 0 {
		gone.Report = &pageapi.ThreadReport{Status: Named[pageapi.ThreadReportStatus](m.GetReportStatus()), Summary: m.GetReportSummary(), Data: ReportData(m.GetReportData()), CreatedAt: Time(m.GetReportAt())}
	}
	return gone
}

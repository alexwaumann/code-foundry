package gh

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func TestDecodePullRequest(t *testing.T) {
	pr, p1, err := decodePullRequest(fixtureData(t, "pull_request_14586_page1.json"))
	if err != nil {
		t.Fatal(err)
	}
	if pr.Number != 14586 || pr.HeadRepoSlug != "kgni/ghostty" || pr.ReviewDecision != ReviewApproved || pr.Author != "kgni" ||
		pr.HeadSHA != "7b60f9bf5f057394038f81653eaa7cc5a55bb5df" || pr.ID != "PR_kwDOHFhdAs8AAAABHIegzw" ||
		pr.Comments != 9 || pr.Reviews != 2 || len(pr.LatestReviews) != 2 || pr.LatestReviews[1].Author != "trag1c" ||
		pr.LatestReviews[1].State != "APPROVED" || pr.Additions != 51 || pr.MergedAt.IsZero() {
		t.Errorf("pr = %+v", pr)
	}
	if p1.SHA != pr.HeadSHA || len(p1.Runs) != 100 || !p1.Next.HasNextPage || p1.Next.EndCursor != "MTAw" {
		t.Errorf("page1 sha=%s runs=%d next=%+v", p1.SHA, len(p1.Runs), p1.Next)
	}
	wantRollup := CheckRollup{State: RollupSuccess, Total: 105, Passed: 97, Skipped: 8}
	if p1.Rollup != wantRollup || pr.Checks != wantRollup {
		t.Errorf("rollup = %+v / %+v, want %+v", p1.Rollup, pr.Checks, wantRollup)
	}
	first := p1.Runs[0]
	if first.Name != "Milestone Update" || first.Workflow != "Milestone Action" || first.Status != StatusCompleted ||
		first.Conclusion != ConclusionSuccess || first.StartedAt.IsZero() || first.CompletedAt.IsZero() ||
		first.URL != "https://github.com/ghostty-org/ghostty/actions/runs/37739181637/job/113185665976" {
		t.Errorf("first run = %+v", first)
	}

	_, p2, err := decodePullRequest(fixtureData(t, "pull_request_14586_page2.json"))
	if err != nil {
		t.Fatal(err)
	}
	if len(p2.Runs) != 5 || p2.Next.HasNextPage {
		t.Errorf("page2 runs=%d next=%+v", len(p2.Runs), p2.Next)
	}
	if _, _, err := decodePullRequest(fixtureData(t, "graphql_pr_not_found.json")); !errors.Is(err, ErrNotFound) {
		t.Errorf("not found err = %v", err)
	}
}

func TestDecodeChecks(t *testing.T) {
	page, err := decodeChecks(fixtureData(t, "checks_main.json"))
	if err != nil {
		t.Fatal(err)
	}
	want := CheckRollup{State: RollupSuccess, Total: 54, Passed: 4, Skipped: 50}
	if page.SHA != "a60e9e2a57f73e1eef2bd1cf2995a467f69e7fb0" || page.Rollup != want || len(page.Runs) != 54 {
		t.Errorf("sha=%s rollup=%+v runs=%d", page.SHA, page.Rollup, len(page.Runs))
	}

	if _, err := decodeChecks(fixtureData(t, "checks_unknown_ref.json")); !errors.Is(err, ErrNotFound) {
		t.Errorf("unknown ref err = %v, want ErrNotFound", err)
	}
	if _, err := decodeChecks([]byte(`{"repository":{"object":{}}}`)); !errors.Is(err, ErrNotFound) {
		t.Errorf("non-commit ref err = %v, want ErrNotFound", err)
	}
}

func TestDecodeMixedStatusContexts(t *testing.T) {
	page, err := decodeChecks(fixtureData(t, "checks_mixed_synthetic.json"))
	if err != nil {
		t.Fatal(err)
	}
	wantRollup := CheckRollup{State: RollupFailure, Total: 6, Passed: 2, Failed: 2, Pending: 2}
	if page.Rollup != wantRollup {
		t.Errorf("rollup = %+v, want %+v", page.Rollup, wantRollup)
	}
	sortRuns(page.Runs)
	type nsc struct {
		name       string
		status     CheckStatus
		conclusion CheckConclusion
	}
	var got []nsc
	for _, r := range page.Runs {
		got = append(got, nsc{r.Name, r.Status, r.Conclusion})
	}
	// Failed first, then pending, passed, skipped; ties by workflow then name.
	want := []nsc{
		{"legacy/lint", StatusCompleted, ConclusionFailure},
		{"valgrind", StatusCompleted, ConclusionFailure},
		{"netlify/deploy-preview", StatusPending, ""},
		{page.Runs[3].Name, StatusInProgress, ""},
		{"ci/circleci: build", StatusCompleted, ConclusionSuccess},
		{page.Runs[5].Name, StatusCompleted, ConclusionSuccess},
	}
	if len(got) != len(want) {
		t.Fatalf("runs = %+v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("run %d = %+v, want %+v", i, got[i], want[i])
		}
	}
	for _, r := range page.Runs {
		if r.Name == "ci/circleci: build" && (r.Description == "" || r.URL == "" || r.StartedAt.IsZero()) {
			t.Errorf("status context lost fields: %+v", r)
		}
	}
}

func TestMapContext(t *testing.T) {
	tests := []struct {
		name string
		in   contextNodeJSON
		want CheckRun
		ok   bool
	}{
		{"check run without suite", contextNodeJSON{Typename: "CheckRun", ID: "CR_1", DatabaseID: 1, Name: "lint", Status: "QUEUED"},
			CheckRun{ID: "CR_1", CheckRunID: 1, Name: "lint", Status: StatusQueued}, true},
		{"job of GitHub Actions", func() contextNodeJSON {
			n := contextNodeJSON{Typename: "CheckRun", ID: "CR_2", DatabaseID: 2, Name: "test", Status: "IN_PROGRESS"}
			_ = json.Unmarshal([]byte(`{"app":{"slug":"github-actions"},"workflowRun":{"databaseId":7,"workflow":{"name":"CI"}}}`), &n.CheckSuite)
			return n
		}(), CheckRun{ID: "CR_2", CheckRunID: 2, WorkflowRunID: 7, Name: "test", Workflow: "CI", App: "github-actions", Status: StatusInProgress}, true},
		{"status success", contextNodeJSON{Typename: "StatusContext", Context: "ci", State: "SUCCESS", TargetURL: "u"},
			CheckRun{ID: "ci", Name: "ci", Status: StatusCompleted, Conclusion: ConclusionSuccess, URL: "u"}, true},
		{"status error", contextNodeJSON{Typename: "StatusContext", Context: "ci", State: "ERROR"},
			CheckRun{ID: "ci", Name: "ci", Status: StatusCompleted, Conclusion: ConclusionFailure}, true},
		{"status failure", contextNodeJSON{Typename: "StatusContext", Context: "ci", State: "FAILURE"},
			CheckRun{ID: "ci", Name: "ci", Status: StatusCompleted, Conclusion: ConclusionFailure}, true},
		{"status expected", contextNodeJSON{Typename: "StatusContext", Context: "ci", State: "EXPECTED"},
			CheckRun{ID: "ci", Name: "ci", Status: StatusPending}, true},
		{"unknown type", contextNodeJSON{Typename: "Other"}, CheckRun{}, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, ok := mapContext(&tt.in)
			if ok != tt.ok || got != tt.want {
				t.Errorf("mapContext = %+v, %v; want %+v, %v", got, ok, tt.want, tt.ok)
			}
		})
	}
}

// The lists of reviews and requests are the first few of what GitHub counts: a pull request
// read without them has no count.
func TestDecodeReviewCounts(t *testing.T) {
	for _, tc := range []struct {
		name             string
		json             string
		latest, requests *int
	}{
		{"read with the summary", `{"number":1}`, nil, nil},
		{"none", `{"number":1,"latestReviews":{"totalCount":0,"nodes":[]},"reviewRequests":{"totalCount":0,"nodes":[]}}`, new(0), new(0)},
		{"more than the first", `{"number":1,"latestReviews":{"totalCount":14,"nodes":[{"author":{"login":"kim"},"state":"APPROVED"}]},
			"reviewRequests":{"totalCount":11,"nodes":[{"requestedReviewer":{"__typename":"User","login":"ada"}}]}}`, new(14), new(11)},
		{"a count that says fewer than the list", `{"number":1,"latestReviews":{"nodes":[{"author":{"login":"kim"},"state":"APPROVED"}]}}`, new(1), nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var p pullRequestJSON
			if err := json.Unmarshal([]byte(tc.json), &p); err != nil {
				t.Fatal(err)
			}
			pr := mapPullRequest(&p)
			if !sameCount(pr.LatestReviewsTotal, tc.latest) || !sameCount(pr.ReviewRequestsTotal, tc.requests) {
				t.Errorf("counts %v, %v; want %v, %v", deref(pr.LatestReviewsTotal), deref(pr.ReviewRequestsTotal), deref(tc.latest), deref(tc.requests))
			}
		})
	}
}

func deref(n *int) any {
	if n == nil {
		return nil
	}
	return *n
}

// Checks of the same name, workflow and outcome (a job run again, the jobs of a matrix) are in
// the order of their ids, whatever order GitHub lists them in, so two reads of the same checks
// list them alike.
func TestSortRunsSameName(t *testing.T) {
	runs := []CheckRun{
		{ID: "CR_b", Name: "test", Workflow: "CI", Status: StatusInProgress},
		{ID: "CR_c", Name: "lint", Workflow: "CI", Status: StatusInProgress},
		{ID: "CR_a", Name: "test", Workflow: "CI", Status: StatusInProgress},
	}
	sortRuns(runs)
	var ids []string
	for _, r := range runs {
		ids = append(ids, r.ID)
	}
	if got := strings.Join(ids, ","); got != "CR_c,CR_a,CR_b" {
		t.Errorf("order %s", got)
	}
}

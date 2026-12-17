package gh

import (
	"fmt"
	"reflect"
	"testing"
	"time"
)

func sampleDashboard() Dashboard {
	t0 := time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)
	makeList := func(prefix string, n int, state PullRequestState) []PullRequest {
		out := make([]PullRequest, n)
		for i := range n {
			p := fakePR(fmt.Sprintf("%s_%d", prefix, i), "o/r", i+1, t0.Add(time.Duration(i)*time.Minute))
			p.State = state
			p.LatestReviews = []Review{
				{Author: "alice", State: "APPROVED", SubmittedAt: t0, CommitSHA: p.HeadSHA},
				{Author: "bob", State: "COMMENTED", SubmittedAt: t0.Add(time.Minute), CommitSHA: p.HeadSHA},
			}
			p.ReviewRequests = []string{"carol", "org/core"}
			p.ReviewCommits = true
			if state == PullRequestMerged {
				p.MergedAt = t0.Add(time.Hour)
			}
			out[i] = p
		}
		return out
	}
	return Dashboard{
		Authored:             makeList("PR_a", 20, PullRequestOpen),
		ReviewRequested:      makeList("PR_r", 15, PullRequestOpen),
		Reviewed:             makeList("PR_v", 15, PullRequestOpen),
		RecentlyMerged:       makeList("PR_m", 20, PullRequestMerged),
		AuthoredTotal:        20,
		ReviewRequestedTotal: 15,
		ReviewedTotal:        15,
		RecentlyMergedTotal:  20,
		ReviewedListed:       15,
		ReviewedElsewhere:    1,
		FetchedAt:            t0,
		Stats: MonthlyStats{
			Months: []MonthCount{
				{Month: "2026-11", Commits: 42, Merged: 12, Source: CommitsFromSearch},
				{Month: "2026-10", Commits: 58, Merged: 19, Source: CommitsFromSearch},
				{Month: "2026-09", Commits: 31, Merged: 8, Source: CommitsFromSearch},
				{Month: "2026-08", Commits: 47, Merged: 14, Source: CommitsFromSearch},
				{Month: "2026-07", Commits: 29, Merged: 9, Source: CommitsFromSearch},
				{Month: "2026-06", Commits: 36, Merged: 11, Source: CommitsFromSearch},
			},
			CommitsSource: CommitsFromSearch,
			FetchedAt:     t0,
			ClosedAt:      t0.Add(-time.Hour),
		},
	}
}

func TestTypedEqualityMatchesSameJSON(t *testing.T) {
	t0 := time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)
	est := time.FixedZone("EST", -5*3600)

	t.Run("sameDashboard", func(t *testing.T) {
		a := sampleDashboard()
		b := sampleDashboard()
		// Fetch times and timezone locations are ignored.
		b.FetchedAt = t0.Add(time.Hour)
		b.Stats.FetchedAt = t0.Add(time.Hour)
		b.Stats.ClosedAt = t0.Add(time.Hour)
		b.Authored[0].UpdatedAt = b.Authored[0].UpdatedAt.In(est)
		if !sameDashboard(a, b) {
			t.Fatal("equivalent dashboards differed")
		}

		// Nil vs empty slice semantics match sameJSON.
		c := sampleDashboard()
		c.Authored = nil
		d := sampleDashboard()
		d.Authored = []PullRequest{}
		if sameDashboard(c, d) != sameJSON(c, d) {
			t.Errorf("nil vs empty Authored: sameDashboard=%v sameJSON=%v", sameDashboard(c, d), sameJSON(c, d))
		}
	})
}

// TestTypedEqualityCoversAllFields uses reflection to guard against future struct fields
// being silently ignored by equal.go's typed equality helpers. Every exported field on
// each covered struct must either be detected by its helper or appear in its explicit
// ignore set.
func TestTypedEqualityCoversAllFields(t *testing.T) {
	t1 := time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)

	var distinctValue func(typ reflect.Type) reflect.Value
	distinctValue = func(typ reflect.Type) reflect.Value {
		switch typ.Kind() {
		case reflect.Bool:
			return reflect.ValueOf(true).Convert(typ)
		case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64:
			return reflect.ValueOf(int64(7)).Convert(typ)
		case reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
			return reflect.ValueOf(uint64(7)).Convert(typ)
		case reflect.String:
			return reflect.ValueOf("changed").Convert(typ)
		case reflect.Struct:
			if typ == reflect.TypeOf(time.Time{}) {
				return reflect.ValueOf(t1)
			}
			v := reflect.New(typ).Elem()
			for i := range typ.NumField() {
				f := typ.Field(i)
				if !f.IsExported() {
					continue
				}
				v.Field(i).Set(distinctValue(f.Type))
			}
			return v
		case reflect.Pointer:
			p := reflect.New(typ.Elem())
			p.Elem().Set(distinctValue(typ.Elem()))
			return p
		case reflect.Slice:
			s := reflect.MakeSlice(typ, 1, 1)
			s.Index(0).Set(distinctValue(typ.Elem()))
			return s
		default:
			t.Fatalf("unsupported field kind %s (%s) in reflection guard", typ.Kind(), typ)
			return reflect.Value{}
		}
	}

	checkStruct := func(t *testing.T, name string, base any, equal func(a, b any) bool, ignored map[string]bool) {
		t.Helper()
		t.Run(name, func(t *testing.T) {
			typ := reflect.TypeOf(base)
			for i := range typ.NumField() {
				f := typ.Field(i)
				if !f.IsExported() {
					continue
				}
				mut := reflect.New(typ).Elem()
				mut.Set(reflect.ValueOf(base))
				mut.Field(i).Set(distinctValue(f.Type))
				same := equal(base, mut.Interface())
				if ignored[f.Name] {
					if !same {
						t.Errorf("%s.%s is listed as ignored, yet equality reported a difference", name, f.Name)
					}
				} else if same {
					t.Errorf("%s.%s was mutated but typed equality still reported equal (update equal.go or ignore list)", name, f.Name)
				}
			}
		})
	}

	checkStruct(t, "Dashboard", Dashboard{},
		func(a, b any) bool { return sameDashboard(a.(Dashboard), b.(Dashboard)) },
		map[string]bool{"FetchedAt": true})
	checkStruct(t, "MonthlyStats", MonthlyStats{},
		func(a, b any) bool { return sameStats(a.(MonthlyStats), b.(MonthlyStats)) },
		map[string]bool{"FetchedAt": true, "ClosedAt": true})
	checkStruct(t, "MonthCount", MonthCount{},
		func(a, b any) bool { return a.(MonthCount) == b.(MonthCount) },
		nil)
	checkStruct(t, "BranchCI", BranchCI{},
		func(a, b any) bool { return sameBranchCI(a.(BranchCI), b.(BranchCI)) },
		map[string]bool{"FetchedAt": true})
	checkStruct(t, "ProjectPullRequests", ProjectPullRequests{},
		func(a, b any) bool { return sameProjects(a.(ProjectPullRequests), b.(ProjectPullRequests)) },
		map[string]bool{"FetchedAt": true})
	checkStruct(t, "ProjectList", ProjectList{},
		func(a, b any) bool {
			return sameProjects(ProjectPullRequests{Open: a.(ProjectList)}, ProjectPullRequests{Open: b.(ProjectList)})
		},
		map[string]bool{"Query": true, "WebQuery": true})
	checkStruct(t, "PullRequest", PullRequest{},
		func(a, b any) bool { return samePullRequestValue(a.(PullRequest), b.(PullRequest)) },
		nil)
	checkStruct(t, "FullPullRequest", FullPullRequest{},
		func(a, b any) bool { return sameFull(a.(FullPullRequest), b.(FullPullRequest)) },
		map[string]bool{"FetchedAt": true, "LastError": true, "FetchFailed": true, "Refreshing": true})
	checkStruct(t, "Review", Review{},
		func(a, b any) bool { return sameReviews([]Review{a.(Review)}, []Review{b.(Review)}) },
		nil)
	checkStruct(t, "CheckRun", CheckRun{},
		func(a, b any) bool { return sameCheckRuns([]CheckRun{a.(CheckRun)}, []CheckRun{b.(CheckRun)}) },
		nil)
	checkStruct(t, "Reviewer", Reviewer{},
		func(a, b any) bool { return sameReviewers([]Reviewer{a.(Reviewer)}, []Reviewer{b.(Reviewer)}) },
		nil)
	checkStruct(t, "Commit", Commit{},
		func(a, b any) bool { return sameCommits([]Commit{a.(Commit)}, []Commit{b.(Commit)}) },
		nil)
	checkStruct(t, "Comment", Comment{},
		func(a, b any) bool { return sameComments([]Comment{a.(Comment)}, []Comment{b.(Comment)}) },
		nil)
	checkStruct(t, "ReviewThread", ReviewThread{},
		func(a, b any) bool {
			return sameReviewThreads([]ReviewThread{a.(ReviewThread)}, []ReviewThread{b.(ReviewThread)})
		},
		nil)
	checkStruct(t, "Label", Label{},
		func(a, b any) bool { return a.(Label) == b.(Label) },
		nil)
	checkStruct(t, "CheckRollup", CheckRollup{},
		func(a, b any) bool { return a.(CheckRollup) == b.(CheckRollup) },
		nil)
}

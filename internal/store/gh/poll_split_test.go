package gh

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

var (
	docVarRE   = regexp.MustCompile(`\$(\w+)`)
	topAliasRE = regexp.MustCompile(`(?m)^  (\w+): `)
)

func searchesIn(doc string) int { return strings.Count(doc, ": search(query:") }

func TestPollPlanParts(t *testing.T) {
	now := time.Date(2026, 12, 2, 9, 0, 0, 0, time.UTC)
	windows := monthWindows(now, statsMonths)
	full := &pollPlan{
		searchAs: "someone",
		sections: dashboardSections("@me", now),
		repos: []repoPlan{
			{slug: "o/r", defaultBranch: true, branches: []string{"feature"}, months: windows[:1]},
			{slug: "o/s", defaultBranch: true, months: windows[:1]},
			{slug: "o/t", branches: []string{"other"}},
		},
		stats: &statsPlan{all: windows, months: windows[:1], login: "octocat", author: "U_1", me: "@me"},
	}
	// Six month counts for one repository and the global ones: three requests of counts.
	closed := &pollPlan{statsOnly: true,
		repos: []repoPlan{{slug: "o/r", months: windows[1:]}},
		stats: &statsPlan{all: windows, months: windows[1:], login: "octocat", author: "U_1", me: "@me"}}
	tests := []struct {
		name string
		plan *pollPlan
		// searches is how many searches each request carries, in order.
		searches []int
	}{
		{"dashboards, repositories and stats", full, []int{0, 1, 1, 1, 1, 3}},
		{"project lists have no base request", &pollPlan{projects: true, sections: projectSections("@me", []string{"o/r"}, now)}, []int{1, 1}},
		{"closed months, four counts a request", closed, []int{0, 4, 4, 2}},
		{"one search is not split", &pollPlan{sections: dashboardSections("@me", now)[:1], repos: full.repos[2:]}, []int{1}},
		{"no search is not split", &pollPlan{repos: full.repos[2:]}, []int{0}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			whole, wholeVars, err := tt.plan.build()
			if err != nil {
				t.Fatal(err)
			}
			var got []int
			var aliases []string
			vars := map[string]any{}
			for i, part := range tt.plan.parts() {
				doc, v, err := part.build()
				if err != nil {
					t.Fatal(err)
				}
				body := doc[:strings.Index(doc, "\nfragment ")]
				if len(tt.searches) > 1 && !strings.Contains(body, "viewer { ...ViewerFields }") {
					t.Errorf("part %d has no viewer", i)
				}
				got = append(got, searchesIn(body))
				if n := strings.Count(body, ": repository("); n > 0 && got[i] > 0 && len(tt.searches) > 1 {
					t.Errorf("part %d has %d repositories beside its searches", i, n)
				}
				for _, m := range topAliasRE.FindAllStringSubmatch(body, -1) {
					aliases = append(aliases, m[1])
				}
				// GitHub refuses a document that declares a variable it does not use, and
				// one that uses a variable it was not sent.
				head, rest, _ := strings.Cut(body, "{\n")
				for _, m := range docVarRE.FindAllStringSubmatch(head, -1) {
					if !strings.Contains(rest, "$"+m[1]) {
						t.Errorf("part %d declares $%s and does not use it", i, m[1])
					}
					if _, ok := v[m[1]]; !ok {
						t.Errorf("part %d declares $%s without a value", i, m[1])
					}
				}
				for _, m := range docVarRE.FindAllStringSubmatch(rest, -1) {
					if !strings.Contains(head, "$"+m[1]+":") {
						t.Errorf("part %d uses $%s and does not declare it", i, m[1])
					}
				}
				for k, val := range v {
					vars[k] = val
				}
			}
			if !slices.Equal(got, tt.searches) {
				t.Errorf("searches per request = %v, want %v", got, tt.searches)
			}
			// Together the parts ask for exactly what the one request does.
			var want []string
			for _, m := range topAliasRE.FindAllStringSubmatch(whole[:strings.Index(whole, "\nfragment ")], -1) {
				want = append(want, m[1])
			}
			slices.Sort(aliases)
			slices.Sort(want)
			if !slices.Equal(aliases, want) {
				t.Errorf("fields of the parts = %v\nof the one request = %v", aliases, want)
			}
			if fmt.Sprint(vars) != fmt.Sprint(wholeVars) {
				t.Errorf("variables of the parts = %v\nof the one request = %v", vars, wholeVars)
			}
		})
	}
}

// offsetClock is the wall clock plus what the fake GitHub's requests took.
type offsetClock struct{ ahead atomic.Int64 }

func (c *offsetClock) now() time.Time          { return time.Now().Add(time.Duration(c.ahead.Load())) }
func (c *offsetClock) advance(d time.Duration) { c.ahead.Add(int64(d)) }

// slowSearchWorld is a store on a fake GitHub that runs a request's searches one after
// another, each taking what per holds, and answers a request that needs more than 10s
// with a 502, like GitHub does.
func slowSearchWorld(t *testing.T, per time.Duration) (*Store, *fakeRunner, *atomic.Int64) {
	t.Helper()
	g, _ := projectsWorld()
	clk := &offsetClock{}
	slow := &atomic.Int64{}
	slow.Store(int64(per))
	f := &fakeRunner{}
	f.setDoc(func(op, doc string, vars map[string]any) (json.RawMessage, error) {
		took := time.Duration(searchesIn(doc)) * time.Duration(slow.Load())
		if took > 10*time.Second {
			clk.advance(10 * time.Second)
			return nil, fmt.Errorf("%w: Bad Gateway (HTTP 502)", ErrServerTimeout)
		}
		clk.advance(took)
		return g.respond(op, doc, vars)
	})
	opts := testOptions(openTestDB(t), f, nil)
	opts.Now = clk.now
	s := startStore(t, opts)
	for _, slug := range []string{"o/s", "o/r"} {
		if err := s.Track(slug); err != nil {
			t.Fatal(err)
		}
	}
	s.WatchProjects()
	return s, f, slow
}

// pollDocs runs one poll cycle and returns the documents of its Poll and PollProjects
// requests.
func pollDocs(t *testing.T, s *Store, f *fakeRunner) (poll, projects []string) {
	t.Helper()
	// A cycle's project request may still be in flight when Refresh returns.
	settle := func() int {
		n := -1
		waitFor(t, "the cycle to end", func() bool {
			was := n
			n = f.ncalls()
			time.Sleep(30 * time.Millisecond)
			return was == n && f.ncalls() == n
		})
		return n
	}
	from := settle()
	if err := s.Refresh(context.Background(), "o/any"); err != nil {
		t.Fatalf("poll: %v", err)
	}
	settle()
	calls, _ := f.snapshot()
	for _, c := range calls[from:] {
		switch c.op {
		case "Poll":
			poll = append(poll, c.doc)
		case "PollProjects":
			projects = append(projects, c.doc)
		}
	}
	return poll, projects
}

func searchCounts(docs []string) []int {
	out := make([]int, len(docs))
	for i, d := range docs {
		out[i] = searchesIn(d)
	}
	return out
}

// Searches that take 3s each make the one-request poll a 502 every time. The poll then
// goes out one search per request, at full size, and is whole again; when the searches
// are fast it is one request again.
func TestPollSplitsWhileSearchesAreSlow(t *testing.T) {
	s, f, slow := slowSearchWorld(t, 3*time.Second)
	waitFor(t, "the split poll", func() bool {
		snap := s.Snapshot()
		return len(snap.Dashboard.Authored) == 1 && len(snap.Projects.Open.PullRequests) > 0 && snap.Poll.LastError == ""
	})
	snap := s.Snapshot()
	if got := prNumbers(snap.Dashboard.RecentlyMerged); got != "[o/r#3]" {
		t.Errorf("merged = %s", got)
	}
	if snap.Projects.LastError != "" || len(snap.Projects.Merged.PullRequests) != 2 {
		t.Errorf("projects = %+v", snap.Projects)
	}

	poll, projects := pollDocs(t, s, f)
	if got := searchCounts(poll); !slices.Equal(got, []int{0, 1, 1, 1, 1}) {
		t.Errorf("slow: searches per Poll request = %v, want the repositories then one search each", got)
	}
	// The two project searches fit in one request (6s): each document goes by its own.
	if got := searchCounts(projects); !slices.Equal(got, []int{2}) {
		t.Errorf("slow: searches per PollProjects request = %v, want one request", got)
	}
	for _, doc := range append(poll[1:], projects...) {
		if !strings.Contains(doc, fmt.Sprintf("first: %d)", searchFirstOpen)) {
			t.Errorf("a split search is not full size:\n%s", doc[:strings.Index(doc, "\nfragment ")])
		}
	}
	if e := s.Snapshot().Poll.LastError; e != "" {
		t.Errorf("poll error = %q", e)
	}

	// Fast again: the split poll that sees it is the last one.
	slow.Store(int64(400 * time.Millisecond))
	pollDocs(t, s, f)
	poll, projects = pollDocs(t, s, f)
	if got := searchCounts(poll); !slices.Equal(got, []int{4}) {
		t.Errorf("fast: searches per Poll request = %v, want one request", got)
	}
	if got := searchCounts(projects); !slices.Equal(got, []int{2}) {
		t.Errorf("fast: searches per PollProjects request = %v, want one request", got)
	}

	// Slowing down: a poll that took 8s of the 10 is split before one fails.
	slow.Store(int64(2 * time.Second))
	poll, _ = pollDocs(t, s, f)
	if got := searchCounts(poll); !slices.Equal(got, []int{4}) {
		t.Errorf("slowing: searches per Poll request = %v, want one request", got)
	}
	poll, _ = pollDocs(t, s, f)
	if got := searchCounts(poll); !slices.Equal(got, []int{0, 1, 1, 1, 1}) {
		t.Errorf("slowing: searches per Poll request = %v, want split", got)
	}
	// Slower still: the project lists' 8s request is their last unsplit one.
	slow.Store(int64(4 * time.Second))
	pollDocs(t, s, f)
	_, projects = pollDocs(t, s, f)
	if got := searchCounts(projects); !slices.Equal(got, []int{1, 1}) {
		t.Errorf("slower: searches per PollProjects request = %v, want one each", got)
	}
	snap = s.Snapshot()
	if snap.Poll.LastError != "" || snap.Projects.LastError != "" {
		t.Errorf("errors = %q, %q", snap.Poll.LastError, snap.Projects.LastError)
	}
}

// A single search that takes more than 10s is the one case smaller searches are for:
// they are halved, and whole again once the poll is one request.
func TestPollHalvesSearchesOnlyWhenOneTimesOut(t *testing.T) {
	s, f, slow := slowSearchWorld(t, 11*time.Second)
	half := fmt.Sprintf("first: %d)", minSearchFirst)
	waitFor(t, "the searches at their floor", func() bool {
		calls, _ := f.snapshot()
		for _, c := range calls {
			if c.op == "Poll" && searchesIn(c.doc) == 1 && strings.Contains(c.doc, half) {
				return true
			}
		}
		return false
	})
	waitFor(t, "the failed poll", func() bool {
		return strings.Contains(s.Snapshot().Poll.LastError, "HTTP 502")
	})

	slow.Store(int64(400 * time.Millisecond))
	pollDocs(t, s, f) // split and small, and fast: the next is one request
	poll, _ := pollDocs(t, s, f)
	if len(poll) != 1 || searchesIn(poll[0]) != 4 || strings.Count(poll[0], fmt.Sprintf("first: %d)", searchFirstOpen)) != 4 {
		t.Errorf("after recovery the poll is %d requests:\n%s", len(poll), strings.Join(poll, "\n"))
	}
}

// The closed months' counts are searches too: a request of them that times out goes
// again at once, a few counts per request, and the months arrive.
func TestClosedStatsSplitOnTimeout(t *testing.T) {
	g := newFakeGitHub()
	clk := &offsetClock{}
	w := monthWindows(clk.now(), statsMonths)
	g.setRepo("o/r", &fakeRepo{branch: "main", sha: "m1", history: map[string]int{w[1].Label: 127}})
	g.addMerged(mergedItem{"o/r", w[1].Start.Add(time.Hour)}, mergedItem{"o/r", w[1].Start.Add(2 * time.Hour)})
	f := &fakeRunner{}
	f.setDoc(func(op, doc string, vars map[string]any) (json.RawMessage, error) {
		took := time.Duration(searchesIn(doc)) * 1200 * time.Millisecond
		if took > 10*time.Second {
			clk.advance(10 * time.Second)
			return nil, fmt.Errorf("%w: Bad Gateway (HTTP 502)", ErrServerTimeout)
		}
		clk.advance(took)
		return g.respond(op, doc, vars)
	})
	r := &restRunner{fakeRunner: f, rest: func(string, map[string]string) (json.RawMessage, error) {
		return json.RawMessage(`{"total_count": 1}`), nil
	}}
	opts := testOptions(openTestDB(t), r, nil)
	opts.StatsInterval = time.Hour
	opts.Now = clk.now
	s := startStore(t, opts)
	if err := s.Track("o/r"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "the closed months", func() bool {
		for _, m := range s.Snapshot().Repos["o/r"].Activity.Stats.Months {
			if m.Month == w[1].Label && m.Merged == 2 {
				return true
			}
		}
		return false
	})
	var got []int
	calls, _ := f.snapshot()
	for _, c := range calls {
		if c.op == "PollStats" {
			got = append(got, searchesIn(c.doc))
		}
	}
	// Five global and five repository months: one request, then split.
	if !slices.Equal(got, []int{10, 0, 4, 4, 2}) {
		t.Errorf("searches per PollStats request = %v, want [10 0 4 4 2]", got)
	}
}

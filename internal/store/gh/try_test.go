package gh

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// A try's GitHub is what its seed files say, and a file that changes while the daemon runs
// changes it at the next request, without the pull request appearing twice in a list.
func TestTryGitHubReadsItsSeeds(t *testing.T) {
	dir := t.TempDir()
	write := func(text string) {
		t.Helper()
		// A later modification time than the last write, as a seed written again has.
		f := filepath.Join(dir, "prs.json")
		if err := os.WriteFile(f, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		later := time.Now().Add(time.Duration(len(text)) * time.Second)
		if err := os.Chtimes(f, later, later); err != nil {
			t.Fatal(err)
		}
	}
	write(`{"viewer": {"login": "sam"}, "pulls": [
		{"repo": "sample/app", "number": 7, "title": "Seven", "review": "approved"},
		{"repo": "sample/app", "number": 8, "title": "Eight", "state": "draft", "checks": "failing"},
		{"repo": "sample/app", "number": 9, "title": "Nine", "author": "kim", "requested": ["sam"]},
		{"repo": "sample/app", "number": 6, "title": "Six", "state": "merged"}]}`)
	opts := testOptions(openTestDB(t), nil, bus.New())
	TryGitHub(dir)(&opts)
	r := opts.Runner.(*tryRunner)
	s := startStore(t, opts)
	ctx := context.Background()

	get := func(n int) PullRequest {
		t.Helper()
		d, err := s.PullRequest(ctx, "sample/app", n)
		if err != nil {
			t.Fatalf("#%d: %v", n, err)
		}
		return d.PullRequest
	}
	if p := get(7); p.Title != "Seven" || p.Author != "sam" || p.ReviewDecision != ReviewApproved || p.MergeStateStatus != "CLEAN" {
		t.Errorf("#7 = %q by %q, %s, %s; want Seven by the viewer sam, approved and clean", p.Title, p.Author, p.ReviewDecision, p.MergeStateStatus)
	}
	if p := get(8); !p.Draft || p.Checks.State != RollupFailure {
		t.Errorf("#8: draft %v, checks %s; want a draft with failing checks", p.Draft, p.Checks.State)
	}
	if p := get(6); p.State != PullRequestMerged {
		t.Errorf("#6 is %s, want merged", p.State)
	}
	lists := func(id string) (in []string) {
		r.g.mu.Lock()
		defer r.g.mu.Unlock()
		for name, ids := range r.g.sections {
			for _, x := range ids {
				if x == id {
					in = append(in, name)
				}
			}
		}
		slices.Sort(in)
		return in
	}
	if got, want := lists("PR_sample_app_9"), []string{sectionProjectOpen, sectionReview}; !slices.Equal(got, want) {
		t.Errorf("kim's #9 is in %v, want %v (the viewer is asked for a review)", got, want)
	}

	write(`{"pulls": [{"repo": "sample/app", "number": 7, "title": "Seven, again"}]}`)
	// The next request reads it: the store's poll.
	if err := s.Refresh(ctx, "sample/app"); err != nil {
		t.Fatal(err)
	}
	r.g.mu.Lock()
	title := r.g.prs["PR_sample_app_7"].Title
	r.g.mu.Unlock()
	if title != "Seven, again" {
		t.Errorf("#7 after the seed changed = %q, want the new title", title)
	}
	if got, want := lists("PR_sample_app_7"), []string{sectionAuthored, sectionProjectOpen}; !slices.Equal(got, want) {
		t.Errorf("#7 read again is in %v, want each list once: %v", got, want)
	}
}

// A seed with a mistake in it is GitHub's error, where the try's maker sees it, and not a
// GitHub without pull requests.
func TestTryGitHubSaysWhatIsWrongWithASeed(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "bad.json"), []byte(`{"pulls": [`), 0o600); err != nil {
		t.Fatal(err)
	}
	opts := testOptions(openTestDB(t), nil, bus.New())
	TryGitHub(dir)(&opts)
	r := opts.Runner.(*tryRunner)
	if err := r.g.takeFail("Poll"); err == nil {
		t.Error("the next poll does not fail for a seed that is not JSON")
	}
}

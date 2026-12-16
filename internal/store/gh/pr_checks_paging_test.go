package gh

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"strings"
	"sync"
	"testing"
	"time"
)

// checksAnswer is a fixture page of PullRequest as Checks answers it for the commit sha.
func checksAnswer(t *testing.T, pullRequest json.RawMessage, sha string) json.RawMessage {
	t.Helper()
	var d pullRequestData
	var raw struct {
		Repository struct {
			PullRequest struct {
				Checks json.RawMessage `json:"checks"`
			} `json:"pullRequest"`
		} `json:"repository"`
	}
	if err := errors.Join(json.Unmarshal(pullRequest, &d), json.Unmarshal(pullRequest, &raw)); err != nil {
		t.Fatal(err)
	}
	if sha == "" {
		sha = d.Repository.PullRequest.HeadRefOid
	}
	b, err := json.Marshal(map[string]any{"repository": map[string]any{"object": map[string]any{
		"oid": sha, "statusCheckRollup": raw.Repository.PullRequest.Checks}}})
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// pagedChecks answers for a pull request with 105 checks, 100 on its first page.
type pagedChecks struct {
	mu   sync.Mutex
	rest func() (json.RawMessage, error) // the page after the first
	refs []any                           // the commits it was asked for
	f    fakeRunner
}

func newPagedChecks(t *testing.T) *pagedChecks {
	p1 := fixtureData(t, "pull_request_14586_page1.json")
	p2 := checksAnswer(t, fixtureData(t, "pull_request_14586_page2.json"), "")
	p := &pagedChecks{rest: func() (json.RawMessage, error) { return p2, nil }}
	p.f.set(func(op string, vars map[string]any) (json.RawMessage, error) {
		p.mu.Lock()
		defer p.mu.Unlock()
		switch op {
		case "PullRequest":
			return p1, nil
		case "Checks":
			p.refs = append(p.refs, vars["ref"])
			return p.rest()
		}
		return nil, fmt.Errorf("unexpected %s", op)
	})
	return p
}

func (p *pagedChecks) answer(rest func() (json.RawMessage, error)) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.rest = rest
}

const (
	pagedSlug   = "ghostty-org/ghostty"
	pagedNumber = 14586
	otherHead   = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
)

// The pages after the first are asked for by the commit the first page named, never by the
// pull request, whose head may have moved since.
func TestPullRequestChecksStayOnTheFirstHead(t *testing.T) {
	p := newPagedChecks(t)
	s := startStore(t, testOptions(openTestDB(t), &p.f, nil))
	d, err := s.PullRequest(context.Background(), pagedSlug, pagedNumber)
	if err != nil {
		t.Fatal(err)
	}
	if len(d.Checks) != 105 || d.ChecksTruncated || d.LastError != "" {
		t.Errorf("%d checks, truncated %v, last error %q", len(d.Checks), d.ChecksTruncated, d.LastError)
	}
	if len(p.refs) != 1 || p.refs[0] != d.PullRequest.HeadSHA || d.PullRequest.HeadSHA == "" {
		t.Errorf("checks asked for on %v, the head is %s", p.refs, d.PullRequest.HeadSHA)
	}
	if n := p.f.count("PullRequest"); n != 1 {
		t.Errorf("read the pull request %d times, want once", n)
	}
}

// A commit with more checks than MaxPages holds says so, also from memory and after a
// restart, and its rollup still counts them all.
func TestPullRequestChecksAtThePageCap(t *testing.T) {
	ctx := context.Background()
	for _, tt := range []struct {
		name     string
		maxPages int
		more     string // the second page's pageInfo
		want     int
	}{
		{name: "one page", maxPages: 1, want: 100},
		{name: "two pages", maxPages: 2, more: `{"hasNextPage":true,"endCursor":"c2"}`, want: 105},
		{name: "no cursor to go on from", maxPages: 4, more: `{"hasNextPage":true,"endCursor":""}`, want: 105},
	} {
		t.Run(tt.name, func(t *testing.T) {
			p := newPagedChecks(t)
			if tt.more != "" {
				page, err := p.rest()
				if err != nil {
					t.Fatal(err)
				}
				var d map[string]any
				if err := json.Unmarshal(page, &d); err != nil {
					t.Fatal(err)
				}
				rollup := d["repository"].(map[string]any)["object"].(map[string]any)["statusCheckRollup"].(map[string]any)
				rollup["contexts"].(map[string]any)["pageInfo"] = json.RawMessage(tt.more)
				page, err = json.Marshal(d)
				p.answer(func() (json.RawMessage, error) { return page, err })
			}
			opts := testOptions(openTestDB(t), &p.f, nil)
			opts.MaxPages, opts.DetailTTL = tt.maxPages, time.Hour
			check := func(from string, s *Store) {
				t.Helper()
				d, err := s.PullRequest(ctx, pagedSlug, pagedNumber)
				if err != nil {
					t.Fatal(err)
				}
				if len(d.Checks) != tt.want || !d.ChecksTruncated || d.LastError != "" || d.PullRequest.Checks.Total != 105 {
					t.Errorf("%s: %d checks of %d, truncated %v, last error %q", from, len(d.Checks), d.PullRequest.Checks.Total, d.ChecksTruncated, d.LastError)
				}
			}
			s := startStore(t, opts)
			check("GitHub", s)
			check("memory", s)
			check("the database", startStore(t, opts))
			if n := p.f.count("PullRequest"); n != 1 {
				t.Errorf("fetched %d times, want once", n)
			}
		})
	}
}

// A later page that fails, or is of another commit, fails the read: nothing partial is
// returned or kept, and a complete copy from before is served with the error.
func TestPullRequestChecksPageFails(t *testing.T) {
	ctx := context.Background()
	p2 := fixtureData(t, "pull_request_14586_page2.json")
	fails := func(err error) func() (json.RawMessage, error) {
		return func() (json.RawMessage, error) { return nil, err }
	}
	answers := func(data string) func() (json.RawMessage, error) {
		return func() (json.RawMessage, error) { return json.RawMessage(data), nil }
	}
	tests := map[string]struct {
		rest func() (json.RawMessage, error)
		want string
	}{
		"error":          {fails(errors.New("github graphql: boom")), "checks after the first 100: github graphql: boom"},
		"partial":        {fails(&PartialError{Errors: []graphQLError{{Type: "FORBIDDEN", Message: "SAML"}}}), "SAML"},
		"not found":      {fails(fmt.Errorf("%w: x", ErrNotFound)), "checks after the first 100"},
		"commit gone":    {answers(`{"repository":{"object":null}}`), "checks after the first 100"},
		"without checks": {answers(`{"repository":{"object":{"oid":"7b60f9bf","statusCheckRollup":null}}}`), "checks after the first 100"},
		"another commit": {answers(string(checksAnswer(t, p2, otherHead))), "on commit " + otherHead},
	}
	for name, tt := range maps.All(tests) {
		t.Run(name, func(t *testing.T) {
			p := newPagedChecks(t)
			whole := p.rest
			p.answer(tt.rest)
			clk := &testClock{}
			opts := testOptions(openTestDB(t), &p.f, nil)
			opts.DetailTTL, opts.Now = time.Hour, clk.now
			s := startStore(t, opts)
			d, err := s.PullRequest(ctx, pagedSlug, pagedNumber)
			if err == nil || !strings.Contains(err.Error(), tt.want) || len(d.Checks) != 0 {
				t.Fatalf("%d checks, err %v, want %q", len(d.Checks), err, tt.want)
			}
			if errors.Is(err, ErrNotFound) {
				t.Errorf("%v says the pull request is gone", err)
			}
			if _, ok, err := s.cache.loadDetail(ctx, pagedSlug, pagedNumber); ok || err != nil {
				t.Errorf("stored a partial answer (err %v)", err)
			}
			// Who asks about the pull request alone has its answer.
			if pr, err := s.LookupPullRequest(ctx, pagedSlug, pagedNumber); err != nil || pr.State != PullRequestMerged {
				t.Errorf("lookup = %q, %v", pr.State, err)
			}

			p.answer(whole)
			if d, err := s.PullRequest(ctx, pagedSlug, pagedNumber); err != nil || len(d.Checks) != 105 || d.ChecksTruncated {
				t.Fatalf("the next read: %d checks, truncated %v, err %v", len(d.Checks), d.ChecksTruncated, err)
			}
			clk.advance(2 * time.Hour)
			p.answer(tt.rest)
			d, err = s.PullRequest(ctx, pagedSlug, pagedNumber)
			if err != nil || len(d.Checks) != 105 || d.ChecksTruncated || !strings.Contains(d.LastError, tt.want) {
				t.Errorf("stale copy: %d checks, truncated %v, last error %q, err %v", len(d.Checks), d.ChecksTruncated, d.LastError, err)
			}
		})
	}
}

package gh

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
	"time"

	_ "modernc.org/sqlite"
)

// openTestDB opens a fresh SQLite file with the gh schema applied.
func openTestDB(t *testing.T) *sql.DB {
	t.Helper()
	return openTestDBAt(t, filepath.Join(t.TempDir(), "gh.sqlite"))
}

func openTestDBAt(t *testing.T, path string) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(wal)")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := Migrate(context.Background(), db); err != nil {
		t.Fatal(err)
	}
	return db
}

func TestMigrateIdempotent(t *testing.T) {
	db := openTestDB(t)
	if err := Migrate(context.Background(), db); err != nil {
		t.Fatalf("second migrate: %v", err)
	}
	var n int
	if err := db.QueryRow(`SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name LIKE 'gh_%'`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 5 {
		t.Errorf("gh tables = %d, want 5", n)
	}
}

func TestCacheRoundTrip(t *testing.T) {
	ctx := context.Background()
	c := cache{db: openTestDB(t)}
	at := time.Date(2026, 10, 8, 6, 0, 0, 0, time.UTC)

	empty, err := c.loadSnapshot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if empty.Viewer.Viewer != nil || len(empty.Repos) != 0 || !empty.Viewer.Authenticated {
		t.Errorf("empty snapshot = %+v", empty)
	}

	v := Viewer{Login: "octocat", Name: "The Octocat"}
	prs := []PullRequest{{ID: "PR_1", Number: 1, Title: "one", UpdatedAt: at, Checks: CheckRollup{State: RollupSuccess, Total: 2, Passed: 2}}}
	if err := c.saveViewer(ctx, v, at); err != nil {
		t.Fatal(err)
	}
	// Upsert replaces.
	if err := c.saveViewer(ctx, Viewer{Login: "octocat", Name: "Mona"}, at.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	v.Name = "Mona"
	snap, err := c.loadSnapshot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if snap.Viewer.Viewer == nil || *snap.Viewer.Viewer != v || !snap.Viewer.FetchedAt.Equal(at.Add(time.Minute)) {
		t.Errorf("viewer = %+v", snap.Viewer)
	}

	d := PullRequestDetail{PullRequest: prs[0], Checks: []CheckRun{{Name: "ci", Status: StatusCompleted}}, FetchedAt: at}
	if err := c.saveDetail(ctx, "o/r", d); err != nil {
		t.Fatal(err)
	}
	got, ok, err := c.loadDetail(ctx, "o/r", 1)
	if err != nil || !ok || got.Checks[0].Name != "ci" || !got.FetchedAt.Equal(at) {
		t.Errorf("detail = %+v ok=%v err=%v", got, ok, err)
	}
	if _, ok, err := c.loadDetail(ctx, "o/r", 2); ok || err != nil {
		t.Errorf("missing detail ok=%v err=%v", ok, err)
	}

	// Prune also drops old rows of gh_ref_checks, which only older daemons wrote.
	if _, err := c.db.ExecContext(ctx, `INSERT INTO gh_ref_checks (slug, ref, fetched_at, payload) VALUES ('o/r', 'main', ?, '{}')`, toMillis(at)); err != nil {
		t.Fatal(err)
	}

	// Prune drops old on-demand rows only.
	if err := c.prune(ctx, at.Add(cacheRetention+time.Hour)); err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := c.loadDetail(ctx, "o/r", 1); ok {
		t.Error("detail survived prune")
	}
	var checks int
	if err := c.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM gh_ref_checks`).Scan(&checks); err != nil || checks != 0 {
		t.Errorf("checks rows after prune = %d, %v", checks, err)
	}
	if snap, _ := c.loadSnapshot(ctx); snap.Viewer.Viewer == nil {
		t.Error("prune dropped the viewer")
	}
}

func TestCacheIgnoresOtherVersions(t *testing.T) {
	ctx := context.Background()
	db := openTestDB(t)
	if _, err := db.Exec(`INSERT INTO gh_viewer (id, fetched_at, payload) VALUES (1, 1, '{"v":1,"data":{"login":"old"}}')`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO gh_activity (key, fetched_at, payload)
		VALUES ('dashboard', 1, '{"v":1,"data":{"authored":[{"number":1}]}}'), ('default_branch:o/r', 1, 'not json')`); err != nil {
		t.Fatal(err)
	}
	s, err := New(ctx, Options{DB: db, Runner: &fakeRunner{}})
	if err != nil {
		t.Fatal(err)
	}
	snap := s.Snapshot()
	if snap.Viewer.Viewer != nil || len(snap.Dashboard.Authored) != 0 || len(snap.Repos) != 0 {
		t.Errorf("snapshot = %+v, want stale rows ignored", snap)
	}
}

// A pull request cached before review commits were fetched decodes with them empty, and
// a fresh one round-trips them.
func TestCacheReviewCommits(t *testing.T) {
	old := `{"v":3,"data":{"id":"P","number":1,"title":"t","headRef":"b","headSha":"h","baseRef":"main","state":"OPEN",` +
		`"latestReviews":[{"author":"a","state":"APPROVED","submittedAt":"2026-10-20T00:00:00Z"}]}}`
	p, ok := decodePayload[PullRequest](old)
	if !ok || len(p.LatestReviews) != 1 || p.LatestReviews[0].Author != "a" || p.LatestReviews[0].CommitSHA != "" || p.ReviewCommits {
		t.Fatalf("old payload = %+v, %v", p, ok)
	}
	p.ReviewCommits, p.LatestReviews[0].CommitSHA = true, "abc"
	enc, err := encodePayload(p)
	if err != nil {
		t.Fatal(err)
	}
	back, ok := decodePayload[PullRequest](enc)
	if !ok || !back.ReviewCommits || back.LatestReviews[0].CommitSHA != "abc" {
		t.Errorf("round trip = %+v, %v (%s)", back, ok, enc)
	}
}

func TestLegacyChecksCache(t *testing.T) {
	ctx := t.Context()
	c := cache{db: openTestDB(t)}
	for _, n := range []int{5, 100, 105} {
		d := PullRequestDetail{PullRequest: PullRequest{Number: n}, Checks: make([]CheckRun, n)}
		payload, err := encodePayload(d) // before checks were pinned to a commit
		if err != nil {
			t.Fatal(err)
		}
		if _, err := c.db.ExecContext(ctx, `INSERT INTO gh_pull_request_details (slug, number, fetched_at, payload) VALUES ('o/r', ?, 0, ?)`, n, payload); err != nil {
			t.Fatal(err)
		}
		if _, ok, err := c.loadDetail(ctx, "o/r", n); err != nil || ok != (n < 100) {
			t.Errorf("%d legacy checks: hit %v, err %v", n, ok, err)
		}
		if err := c.saveDetail(ctx, "o/r", d); err != nil {
			t.Fatal(err)
		}
		if _, ok, err := c.loadDetail(ctx, "o/r", n); err != nil || !ok {
			t.Errorf("%d pinned checks: hit %v, err %v", n, ok, err)
		}
	}
}

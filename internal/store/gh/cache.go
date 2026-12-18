package gh

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

// DB is the subset of *sql.DB the store needs. The daemon passes its shared handle.
type DB interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

//go:embed schema.sql
var schemaSQL string

// cacheVersion is bumped when the cached JSON shape changes incompatibly. Rows with
// another version are treated as missing. 2: viewer-scoped polling (pull requests carry
// ids and detail fields; the dashboard has the reviewed list). 3: six months of stats
// (MonthlyStats.Months). 4: check runs carry their ids (CheckRun.ID).
const cacheVersion = 4

// cacheRetention is how long on-demand detail rows (PR details, ref checks, and the
// branch: and pr_detail: activity rows) are kept.
const cacheRetention = 7 * 24 * time.Hour

// Migrate creates the gh_* cache tables. It is idempotent and safe to run on every
// start.
func Migrate(ctx context.Context, db DB) error {
	for _, stmt := range schemaStatements(schemaSQL) {
		if _, err := db.ExecContext(ctx, stmt); err != nil {
			return fmt.Errorf("gh: migrate: %w", err)
		}
	}
	return nil
}

// schemaStatements splits schema.sql into statements, dropping comment lines. The
// schema has no semicolons inside statements.
func schemaStatements(schema string) []string {
	var b strings.Builder
	for line := range strings.Lines(schema) {
		if strings.HasPrefix(strings.TrimSpace(line), "--") {
			continue
		}
		b.WriteString(line)
	}
	var out []string
	for stmt := range strings.SplitSeq(b.String(), ";") {
		if s := strings.TrimSpace(stmt); s != "" {
			out = append(out, s)
		}
	}
	return out
}

type envelope[T any] struct {
	V    int `json:"v"`
	Data T   `json:"data"`
}

func encodePayload[T any](v T) (string, error) {
	b, err := json.Marshal(envelope[T]{V: cacheVersion, Data: v})
	if err != nil {
		return "", fmt.Errorf("gh: encode cache: %w", err)
	}
	return string(b), nil
}

// decodePayload returns ok=false for a payload of another version or shape.
func decodePayload[T any](payload string) (T, bool) {
	var env envelope[T]
	if err := json.Unmarshal([]byte(payload), &env); err != nil || env.V != cacheVersion {
		var zero T
		return zero, false
	}
	return env.Data, true
}

func toMillis(t time.Time) int64 { return t.UnixMilli() }

func fromMillis(ms int64) time.Time { return time.UnixMilli(ms) }

// cache is the SQLite persistence for the store.
type cache struct {
	db DB
}

// loadSnapshot reads the viewer. loadActivity (activity_cache.go) adds the rest.
func (c cache) loadSnapshot(ctx context.Context) (*Snapshot, error) {
	snap := &Snapshot{Viewer: ViewerState{Authenticated: true}, Repos: map[string]RepoState{}}
	var fetched int64
	var payload string
	err := c.db.QueryRowContext(ctx, `SELECT fetched_at, payload FROM gh_viewer WHERE id = 1`).Scan(&fetched, &payload)
	switch {
	case err == nil:
		if v, ok := decodePayload[Viewer](payload); ok {
			snap.Viewer.Viewer = &v
			snap.Viewer.FetchedAt = fromMillis(fetched)
		}
	case !errors.Is(err, sql.ErrNoRows):
		return nil, fmt.Errorf("gh: load viewer: %w", err)
	}
	return snap, nil
}

func (c cache) saveViewer(ctx context.Context, v Viewer, at time.Time) error {
	payload, err := encodePayload(v)
	if err != nil {
		return err
	}
	_, err = c.db.ExecContext(ctx,
		`INSERT INTO gh_viewer (id, fetched_at, payload) VALUES (1, ?, ?)
		 ON CONFLICT (id) DO UPDATE SET fetched_at = excluded.fetched_at, payload = excluded.payload`,
		toMillis(at), payload)
	if err != nil {
		return fmt.Errorf("gh: save viewer: %w", err)
	}
	return nil
}

// Previous daemons paged by PR number. Their multi-page lists can mix commits or
// end at the page limit without saying so, even when served as an offline fallback.
type cachedDetail struct {
	PullRequestDetail
	PinnedChecks bool `json:"pinnedChecks"`
}

func (c cache) loadDetail(ctx context.Context, slug string, number int) (PullRequestDetail, bool, error) {
	var payload string
	err := c.db.QueryRowContext(ctx,
		`SELECT payload FROM gh_pull_request_details WHERE slug = ? AND number = ?`, slug, number).Scan(&payload)
	if errors.Is(err, sql.ErrNoRows) {
		return PullRequestDetail{}, false, nil
	}
	if err != nil {
		return PullRequestDetail{}, false, fmt.Errorf("gh: load pull request: %w", err)
	}
	d, ok := decodePayload[cachedDetail](payload)
	// Keep single-page legacy responses. A full first page (pull_request.graphql)
	// could have been truncated, even if the rollup no longer says so.
	if !d.PinnedChecks && (len(d.Checks) >= 100 || d.PullRequest.Checks.Total > 100) {
		return PullRequestDetail{}, false, nil
	}
	return d.PullRequestDetail, ok, nil
}

func (c cache) saveDetail(ctx context.Context, slug string, d PullRequestDetail) error {
	payload, err := encodePayload(cachedDetail{PullRequestDetail: d, PinnedChecks: true})
	if err != nil {
		return err
	}
	_, err = c.db.ExecContext(ctx,
		`INSERT INTO gh_pull_request_details (slug, number, fetched_at, payload) VALUES (?, ?, ?, ?)
		 ON CONFLICT (slug, number) DO UPDATE SET fetched_at = excluded.fetched_at, payload = excluded.payload`,
		slug, d.PullRequest.Number, toMillis(d.FetchedAt), payload)
	if err != nil {
		return fmt.Errorf("gh: save pull request: %w", err)
	}
	return nil
}

const (
	// diffDBCacheMax caps the number of pull request diffs persisted in gh_pr_diffs.
	diffDBCacheMax = 32
	// diffDBMaxBytes skips persisting diffs over 1 MiB so worst-case SQLite growth stays
	// bounded (~32 MiB max instead of 128 MiB).
	diffDBMaxBytes = 1 << 20
)

func (c cache) loadPRDiff(ctx context.Context, slug string, number int) (PullRequestDiff, bool, error) {
	var d PullRequestDiff
	var truncated int
	var fetched int64
	err := c.db.QueryRowContext(ctx,
		`SELECT head_sha, base_sha, diff, truncated, fetched_at FROM gh_pr_diffs WHERE repo_slug = ? AND number = ?`,
		slug, number).Scan(&d.HeadSHA, &d.BaseSHA, &d.Diff, &truncated, &fetched)
	if errors.Is(err, sql.ErrNoRows) {
		return PullRequestDiff{}, false, nil
	}
	if err != nil {
		return PullRequestDiff{}, false, fmt.Errorf("gh: load pr diff: %w", err)
	}
	d.Truncated = truncated != 0
	d.FetchedAt = fromMillis(fetched)
	return d, true, nil
}

func (c cache) savePRDiff(ctx context.Context, slug string, number int, d PullRequestDiff) error {
	truncated := 0
	if d.Truncated {
		truncated = 1
	}
	_, err := c.db.ExecContext(ctx,
		`INSERT INTO gh_pr_diffs (repo_slug, number, head_sha, base_sha, diff, truncated, fetched_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT (repo_slug, number) DO UPDATE SET
		   head_sha = excluded.head_sha,
		   base_sha = excluded.base_sha,
		   diff = excluded.diff,
		   truncated = excluded.truncated,
		   fetched_at = excluded.fetched_at`,
		slug, number, d.HeadSHA, d.BaseSHA, d.Diff, truncated, toMillis(d.FetchedAt))
	if err != nil {
		return fmt.Errorf("gh: save pr diff: %w", err)
	}
	if _, err := c.db.ExecContext(ctx,
		`DELETE FROM gh_pr_diffs WHERE rowid NOT IN (
			SELECT rowid FROM gh_pr_diffs ORDER BY fetched_at DESC, rowid DESC LIMIT ?
		)`, diffDBCacheMax); err != nil {
		return fmt.Errorf("gh: prune pr diffs: %w", err)
	}
	return nil
}

// prune drops on-demand rows older than cacheRetention.
func (c cache) prune(ctx context.Context, now time.Time) error {
	cutoff := toMillis(now.Add(-cacheRetention))
	for _, table := range []string{"gh_pull_request_details", "gh_ref_checks", "gh_pr_diffs"} {
		if _, err := c.db.ExecContext(ctx, `DELETE FROM `+table+` WHERE fetched_at < ?`, cutoff); err != nil {
			return fmt.Errorf("gh: prune %s: %w", table, err)
		}
	}
	return nil
}

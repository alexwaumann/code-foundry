package gh

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// gh_activity keys (schema.sql).
const (
	activityDashboard = "dashboard"
	activityProjects  = "projects"
	// activityProjectsFetched is the projects' fetch time, written every cycle.
	activityProjectsFetched = "projects_fetched"
	activityStats           = "stats"
	activityRepoStats       = "repo_stats:"
	activityDefaultBranch   = "default_branch:"
	activityBranch          = "branch:"
	activityPoll            = "poll"
	// activityFull prefixes a FullPullRequest's key: "pr_detail:<slug>#<number>"
	// (pr_detail.go).
	activityFull = "pr_detail:"
)

// pollRow is the "poll" row: when the last successful poll finished.
type pollRow struct {
	FetchedAt time.Time `json:"fetchedAt"`
}

func activityBranchKey(k branchKey) string { return activityBranch + k.slug + ":" + k.head }

func (c cache) saveActivity(ctx context.Context, key string, at time.Time, v any) error {
	payload, err := encodePayload(v)
	if err != nil {
		return err
	}
	_, err = c.db.ExecContext(ctx,
		`INSERT INTO gh_activity (key, fetched_at, payload) VALUES (?, ?, ?)
		 ON CONFLICT (key) DO UPDATE SET fetched_at = excluded.fetched_at, payload = excluded.payload`,
		key, toMillis(at), payload)
	if err != nil {
		return fmt.Errorf("gh: save %s: %w", key, err)
	}
	return nil
}

// loadActivityRow reads one row. ok is false when it is missing or of another version.
func loadActivityRow[T any](ctx context.Context, c cache, key string) (T, bool, error) {
	var zero T
	var payload string
	err := c.db.QueryRowContext(ctx, `SELECT payload FROM gh_activity WHERE key = ?`, key).Scan(&payload)
	if errors.Is(err, sql.ErrNoRows) {
		return zero, false, nil
	}
	if err != nil {
		return zero, false, fmt.Errorf("gh: load %s: %w", key, err)
	}
	v, ok := decodePayload[T](payload)
	return v, ok, nil
}

// loadActivity fills snap with the cached dashboard, stats, per-repository activity,
// and last poll time. Branch and pull request detail rows are loaded on demand; those
// older than cacheRetention are pruned. Failures are logged: the cache is an
// optimization.
func (s *Store) loadActivity(ctx context.Context, snap *Snapshot) {
	if err := s.loadActivityRows(ctx, snap); err != nil {
		s.log.Warn("gh activity cache load failed", "err", err)
	}
	if snap.Poll.FetchedAt.After(snap.Dashboard.FetchedAt) {
		snap.Dashboard.FetchedAt = snap.Poll.FetchedAt
	}
	if f := snap.Dashboard.Stats.FetchedAt; !f.IsZero() {
		s.statsNext = s.nextStatsAt(f)
	}
}

func (s *Store) loadActivityRows(ctx context.Context, snap *Snapshot) error {
	cutoff := toMillis(s.opts.Now().Add(-cacheRetention))
	// Branch and pull request detail rows are read on demand, so they are pruned here
	// and not loaded.
	if _, err := s.cache.db.ExecContext(ctx,
		`DELETE FROM gh_activity WHERE (key LIKE 'branch:%' OR key LIKE 'pr_detail:%') AND fetched_at < ?`, cutoff); err != nil {
		return fmt.Errorf("gh: prune activity: %w", err)
	}
	rows, err := s.cache.db.QueryContext(ctx,
		`SELECT key, payload FROM gh_activity WHERE key NOT LIKE 'branch:%' AND key NOT LIKE 'pr_detail:%'`)
	if err != nil {
		return fmt.Errorf("gh: load activity: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var projectsFetched projectsFetchedRow
	repo := func(slug string, fn func(*RepoState)) {
		r := snap.Repos[slug]
		r.Slug = slug
		fn(&r)
		snap.Repos[slug] = r
	}
	for rows.Next() {
		var key, payload string
		if err := rows.Scan(&key, &payload); err != nil {
			return fmt.Errorf("gh: load activity: %w", err)
		}
		switch {
		case key == activityDashboard:
			if d, ok := decodePayload[Dashboard](payload); ok {
				stats := snap.Dashboard.Stats
				snap.Dashboard = d
				snap.Dashboard.Stats = stats
			}
		case key == activityProjects:
			if p, ok := decodePayload[ProjectPullRequests](payload); ok {
				snap.Projects = p
			}
		case key == activityProjectsFetched:
			if r, ok := decodePayload[projectsFetchedRow](payload); ok {
				projectsFetched = r
			}
		case key == activityPoll:
			if p, ok := decodePayload[pollRow](payload); ok {
				snap.Poll.FetchedAt = p.FetchedAt
			}
		case key == activityStats:
			if st, ok := decodePayload[MonthlyStats](payload); ok {
				snap.Dashboard.Stats = st
			}
		case strings.HasPrefix(key, activityRepoStats):
			if st, ok := decodePayload[MonthlyStats](payload); ok {
				repo(strings.TrimPrefix(key, activityRepoStats), func(r *RepoState) { r.Activity.Stats = st })
			}
		case strings.HasPrefix(key, activityDefaultBranch):
			if ci, ok := decodePayload[BranchCI](payload); ok {
				repo(strings.TrimPrefix(key, activityDefaultBranch), func(r *RepoState) { r.Activity.DefaultBranch = ci })
			}
		}
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("gh: load activity: %w", err)
	}
	projectsFetched.apply(&snap.Projects)
	return nil
}

// publish sends ev on the bus (topic T), if the store has one.
func publish[T any](s *Store, ev T) { s.publish(bus.Of(ev)) }

// publish sends the events of one change together, so that who shows the pull request in
// several places has all of them change at once.
func (s *Store) publish(events ...bus.Event) {
	if s.opts.Bus != nil && len(events) > 0 {
		bus.Commit(s.opts.Bus, nil, events...)
	}
}

func detailUpdated(k fullKey, unchanged bool) bus.Event {
	return bus.Of(PullRequestDetailUpdated{Slug: k.slug, Number: k.number, Unchanged: unchanged})
}

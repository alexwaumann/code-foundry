package thread

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"time"
)

// Persistence for the threads table (migrations 0003, 0006, 0008, 0009, 0011, 0014,
// 0015, 0016, 0017, 0018, 0023, 0027, 0028, 0032, 0036, 0040, 0041, 0047, 0049, 0058 and 0079), thread_tidy (0066) and thread_pull_requests (0010, 0039, 0052) with thread_pull_request_reviews (0073); thread_usage and usage_retired
// (0012) are in usage_db.go, which also deletes threads (retireThread). No process
// survives a daemon restart. Status, its reason and StatusChangedAt are (0011): a disconnected
// thread keeps the status it ended with.

func millis(t time.Time) int64 {
	if t.IsZero() {
		return 0
	}
	return t.UnixMilli()
}

func fromMillis(ms int64) time.Time {
	if ms == 0 {
		return time.Time{}
	}
	return time.UnixMilli(ms)
}

func saveThread(ctx context.Context, db execer, s Thread) error {
	_, err := db.ExecContext(ctx, `INSERT INTO threads (
			id, claude_session_id, project_id, worktree_path, name, auto_named, model, effort,
			created_at, last_activity_at, parent_id, state, disconnect_reason, exit_code, last_error,
			permission_mode, base_ref, created_worktree, workspace_id, pinned,
			status, status_reason, status_changed_at,
			context_tokens, context_model, last_result_at, archived_at, snoozed_until, saved_at,
			created_by, created_by_name, brief, labels,
			report_status, report_summary, report_data, report_at, budget_usd, budget_hit_usd, branch, name_provisional, owner, spawn_env, spawn_add_dirs, resume_note,
			kind, resident_name, epoch, system_prompt_append, fresh_start, seed_prefix, pending_first, memory_hash, project_ids, checkouts, last_heads, setup, turn_started_at, sandboxed)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
			?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET
			claude_session_id = excluded.claude_session_id,
			project_id = excluded.project_id,
			worktree_path = excluded.worktree_path,
			name = excluded.name,
			auto_named = excluded.auto_named,
			model = excluded.model,
			effort = excluded.effort,
			last_activity_at = excluded.last_activity_at,
			parent_id = excluded.parent_id,
			state = excluded.state,
			disconnect_reason = excluded.disconnect_reason,
			exit_code = excluded.exit_code,
			last_error = excluded.last_error,
			permission_mode = excluded.permission_mode,
			base_ref = excluded.base_ref,
			created_worktree = excluded.created_worktree,
			workspace_id = excluded.workspace_id,
			pinned = excluded.pinned,
			status = excluded.status,
			status_reason = excluded.status_reason,
			status_changed_at = excluded.status_changed_at,
			context_tokens = excluded.context_tokens,
			context_model = excluded.context_model,
			last_result_at = excluded.last_result_at,
			archived_at = excluded.archived_at,
			snoozed_until = excluded.snoozed_until,
			saved_at = excluded.saved_at,
			created_by = excluded.created_by,
			created_by_name = excluded.created_by_name,
			brief = excluded.brief,
			labels = excluded.labels,
			report_status = excluded.report_status,
			report_summary = excluded.report_summary,
			report_data = excluded.report_data,
			report_at = excluded.report_at,
			budget_usd = excluded.budget_usd,
			budget_hit_usd = excluded.budget_hit_usd,
			branch = excluded.branch,
			name_provisional = excluded.name_provisional,
			owner = excluded.owner,
			spawn_env = excluded.spawn_env,
			spawn_add_dirs = excluded.spawn_add_dirs,
			resume_note = excluded.resume_note,
			epoch = excluded.epoch,
			system_prompt_append = excluded.system_prompt_append,
			fresh_start = excluded.fresh_start,
			seed_prefix = excluded.seed_prefix,
			pending_first = excluded.pending_first,
			memory_hash = excluded.memory_hash,
			project_ids = excluded.project_ids,
			checkouts = excluded.checkouts,
			last_heads = excluded.last_heads,
			setup = excluded.setup,
			turn_started_at = excluded.turn_started_at,
			sandboxed = excluded.sandboxed`,
		s.ID, s.ClaudeSessionID, s.ProjectID, s.WorktreePath, s.Name, s.AutoNamed, s.Model, s.Effort,
		millis(s.CreatedAt), millis(s.LastActivityAt), s.ParentID, int(s.State), s.DisconnectReason, s.ExitCode, s.LastError,
		int(s.PermissionMode), s.BaseRef, s.CreatedWorktree, s.WorkspaceID, s.Pinned,
		int(s.Status), s.StatusReason, millis(s.StatusChangedAt),
		s.ContextTokens, s.ContextModel, millis(s.LastResultAt), millis(s.ArchivedAt), millis(s.SnoozedUntil), millis(s.SavedAt),
		s.CreatedBy, s.CreatedByName, s.Brief, labelsJSON(s.Labels),
		int(s.Report.Status), s.Report.Summary, s.Report.Data, millis(s.Report.At), s.BudgetUSD, s.BudgetHitUSD, s.Branch, s.NameProvisional, s.Owner, labelsJSON(s.SpawnEnv), labelsJSON(s.SpawnAddDirs), resumeNoteJSON(s.ResumeNote),
		int(s.Kind), s.ResidentName, max(s.Epoch, 1), s.SystemPromptAppend, s.FreshStart, s.SeedPrefix,
		pendingFirstJSON(s.PendingFirst), s.MemoryHash, labelsJSON(s.Projects()), checkoutPathsJSON(s.CheckoutPaths), lastHeadsJSON(s.LastHeads), setupJSON(s.Setup), millis(s.TurnStartedAt), s.Sandboxed)
	if err != nil {
		return fmt.Errorf("thread: save %s: %w", s.ID, err)
	}
	// Auto-tidy's state (AutoSavedAfter, ReturnedAt) lives in its own table, a row only
	// while either is set (migration 0066).
	if s.AutoSavedAfter > 0 || !s.ReturnedAt.IsZero() {
		_, err = db.ExecContext(ctx, `INSERT INTO thread_tidy (thread_id, auto_saved_after_ms, returned_at) VALUES (?, ?, ?)
			ON CONFLICT (thread_id) DO UPDATE SET auto_saved_after_ms = excluded.auto_saved_after_ms, returned_at = excluded.returned_at`,
			s.ID, s.AutoSavedAfter.Milliseconds(), millis(s.ReturnedAt))
	} else {
		_, err = db.ExecContext(ctx, `DELETE FROM thread_tidy WHERE thread_id = ?`, s.ID)
	}
	if err != nil {
		return fmt.Errorf("thread: save %s: auto-tidy state: %w", s.ID, err)
	}
	return nil
}

// tidyState is a thread_tidy row: Thread.AutoSavedAfter and Thread.ReturnedAt.
type tidyState struct {
	autoSavedAfter time.Duration
	returnedAt     time.Time
}

// loadTidy reads auto-tidy's state per thread (thread_tidy) by thread id.
func loadTidy(ctx context.Context, db *sql.DB) (map[string]tidyState, error) {
	rows, err := db.QueryContext(ctx, `SELECT thread_id, auto_saved_after_ms, returned_at FROM thread_tidy`)
	if err != nil {
		return nil, fmt.Errorf("thread: load auto-tidy state: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := map[string]tidyState{}
	for rows.Next() {
		var id string
		var after, returned int64
		if err := rows.Scan(&id, &after, &returned); err != nil {
			return nil, fmt.Errorf("thread: load auto-tidy state: %w", err)
		}
		out[id] = tidyState{autoSavedAfter: time.Duration(after) * time.Millisecond, returnedAt: fromMillis(returned)}
	}
	return out, rows.Err()
}

func loadThreads(ctx context.Context, db *sql.DB) ([]Thread, error) {
	rows, err := db.QueryContext(ctx, `SELECT id, claude_session_id, project_id, worktree_path, name, auto_named,
			model, effort, created_at, last_activity_at, parent_id, state, disconnect_reason, exit_code, last_error,
			permission_mode, base_ref, created_worktree, workspace_id, pinned,
			status, status_reason, status_changed_at,
			context_tokens, context_model, last_result_at, archived_at, snoozed_until, saved_at,
			created_by, created_by_name, brief, labels,
			report_status, report_summary, report_data, report_at, budget_usd, budget_hit_usd, branch, name_provisional, owner, spawn_env, spawn_add_dirs, resume_note,
			kind, resident_name, epoch, system_prompt_append, fresh_start, seed_prefix, pending_first, memory_hash, project_ids, checkouts, last_heads, setup, turn_started_at, sandboxed
		FROM threads ORDER BY created_at, id`)
	if err != nil {
		return nil, fmt.Errorf("thread: load: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []Thread
	for rows.Next() {
		var s Thread
		var created, active, statusAt, lastResult, archived, snoozed, saved, reportAt, turnStarted int64
		var state, perm, status, reportStatus, kind int
		var labels, spawnEnv, spawnAddDirs, resumeNote, pendingFirst, projectIDs, checkouts, lastHeads, setup string
		if err := rows.Scan(&s.ID, &s.ClaudeSessionID, &s.ProjectID, &s.WorktreePath, &s.Name, &s.AutoNamed,
			&s.Model, &s.Effort, &created, &active, &s.ParentID, &state, &s.DisconnectReason, &s.ExitCode, &s.LastError,
			&perm, &s.BaseRef, &s.CreatedWorktree, &s.WorkspaceID, &s.Pinned,
			&status, &s.StatusReason, &statusAt,
			&s.ContextTokens, &s.ContextModel, &lastResult, &archived, &snoozed, &saved,
			&s.CreatedBy, &s.CreatedByName, &s.Brief, &labels,
			&reportStatus, &s.Report.Summary, &s.Report.Data, &reportAt, &s.BudgetUSD, &s.BudgetHitUSD, &s.Branch, &s.NameProvisional, &s.Owner, &spawnEnv, &spawnAddDirs, &resumeNote,
			&kind, &s.ResidentName, &s.Epoch, &s.SystemPromptAppend, &s.FreshStart, &s.SeedPrefix,
			&pendingFirst, &s.MemoryHash, &projectIDs, &checkouts, &lastHeads, &setup, &turnStarted, &s.Sandboxed); err != nil {
			return nil, fmt.Errorf("thread: load: %w", err)
		}
		s.CreatedAt, s.LastActivityAt, s.State = fromMillis(created), fromMillis(active), State(state)
		// A row without a mode (an older thread, or one a plugin started without one) is auto.
		if s.PermissionMode = PermissionMode(perm).orAuto(); !s.PermissionMode.valid() {
			s.PermissionMode = PermissionAuto
		}
		if s.Status = Status(status); !s.Status.valid() {
			s.Status, s.StatusReason = StatusUnknown, ""
		}
		s.StatusChangedAt = fromMillis(statusAt)
		s.LastResultAt = fromMillis(lastResult)
		s.ArchivedAt = fromMillis(archived)
		s.SnoozedUntil = fromMillis(snoozed)
		s.SavedAt = fromMillis(saved)
		s.TurnStartedAt = fromMillis(turnStarted)
		s.Labels = parseLabels(labels)
		s.ProjectIDs = CleanProjectIDs(s.ProjectID, parseLabels(projectIDs))
		s.CheckoutPaths = parseCheckoutPaths(checkouts)
		s.LastHeads = parseLastHeads(lastHeads)
		s.SpawnEnv, s.SpawnAddDirs = parseLabels(spawnEnv), parseLabels(spawnAddDirs)
		s.ResumeNote = parseResumeNote(resumeNote)
		s.PendingFirst = parsePendingFirst(pendingFirst)
		s.Setup = parseSetup(setup)
		if s.Kind = ThreadKind(kind); !s.Kind.valid() {
			s.Kind = KindNormal
		}
		if s.Report.Status = ReportStatus(reportStatus); !s.Report.Status.valid() {
			s.Report.Status = ReportNone
		}
		s.Report.At = fromMillis(reportAt)
		out = append(out, s)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("thread: load: %w", err)
	}
	links, off, err := loadLinks(ctx, db)
	if err != nil {
		return nil, err
	}
	usage, err := loadUsage(ctx, db)
	if err != nil {
		return nil, err
	}
	transcripts, err := loadTranscripts(ctx, db)
	if err != nil {
		return nil, err
	}
	runs, err := loadAgentRuns(ctx, db)
	if err != nil {
		return nil, err
	}
	tidy, err := loadTidy(ctx, db)
	if err != nil {
		return nil, err
	}
	for i := range out {
		id := out[i].ID
		out[i].LinkedPullRequests, out[i].PullRequestsOff = links[id], off[id]
		out[i].Usage = usage[id]
		out[i].Transcripts = transcripts[id]
		out[i].AgentRuns = runs[id]
		out[i].ReturnedAt = tidy[id].returnedAt
		if !out[i].SavedAt.IsZero() {
			out[i].AutoSavedAfter = tidy[id].autoSavedAfter // a mark outlives its save only if a write failed
		}
	}
	return out, nil
}

// saveLinks records newly linked pull requests. A URL the thread already has is
// ignored.
func saveLinks(ctx context.Context, db *sql.DB, threadID string, links []LinkedPullRequest) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("thread: save links of %s: %w", threadID, err)
	}
	defer func() { _ = tx.Rollback() }()
	for _, l := range links {
		if _, err := tx.ExecContext(ctx, `INSERT INTO thread_pull_requests (thread_id, slug, number, url, linked_at, source, via_thread_id, head)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (thread_id, url) DO NOTHING`,
			threadID, l.Slug, l.Number, l.URL, millis(l.LinkedAt), string(cmp.Or(l.Source, LinkClaude)), l.ViaThreadID, l.Head); err != nil {
			return fmt.Errorf("thread: save links of %s: %w", threadID, err)
		}
		if l.Role == LinkReview {
			if err := saveReview(ctx, tx, threadID, l); err != nil {
				return err
			}
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("thread: save links of %s: %w", threadID, err)
	}
	return nil
}

// saveReview records thread threadID's link l as a review: its head commit and time
// (thread_pull_request_reviews, migration 0073; prlink_review.go).
func saveReview(ctx context.Context, db execer, threadID string, l LinkedPullRequest) error {
	if _, err := db.ExecContext(ctx, `INSERT INTO thread_pull_request_reviews (thread_id, url, head_sha, reviewed_at) VALUES (?, ?, ?, ?)
		ON CONFLICT (thread_id, url) DO UPDATE SET head_sha = excluded.head_sha, reviewed_at = excluded.reviewed_at`,
		threadID, l.URL, l.ReviewHeadSHA, millis(l.ReviewedAt)); err != nil {
		return fmt.Errorf("thread: save review of link %s of %s: %w", l.URL, threadID, err)
	}
	return nil
}

// saveLinkHeads records the head branch of thread threadID's links (url to head).
func saveLinkHeads(ctx context.Context, db *sql.DB, threadID string, heads map[string]string) error {
	for u, head := range heads {
		if _, err := db.ExecContext(ctx, `UPDATE thread_pull_requests SET head = ? WHERE thread_id = ? AND url = ?`, head, threadID, u); err != nil {
			return fmt.Errorf("thread: save head of link %s of %s: %w", u, threadID, err)
		}
	}
	return nil
}

// saveLinkSource makes thread threadID's link to url a link of source with no via
// thread and no head (a manual link over a branch or child row: prlink_manual.go).
func saveLinkSource(ctx context.Context, db *sql.DB, threadID, url string, source LinkSource) error {
	if _, err := db.ExecContext(ctx, `UPDATE thread_pull_requests SET source = ?, via_thread_id = '', head = '' WHERE thread_id = ? AND url = ?`,
		string(source), threadID, url); err != nil {
		return fmt.Errorf("thread: save source of link %s of %s: %w", url, threadID, err)
	}
	return nil
}

// saveLinkVia makes thread threadID's child link to url come through thread via
// (prlink_branch.go).
func saveLinkVia(ctx context.Context, db *sql.DB, threadID, url, via string) error {
	if _, err := db.ExecContext(ctx, `UPDATE thread_pull_requests SET via_thread_id = ? WHERE thread_id = ? AND url = ?`,
		via, threadID, url); err != nil {
		return fmt.Errorf("thread: save child of link %s of %s: %w", url, threadID, err)
	}
	return nil
}

// deleteLinks removes thread threadID's links to urls (a member removed: members.go; a
// default-branch link dropped: prlink_branch.go).
func deleteLinks(ctx context.Context, db *sql.DB, threadID string, urls []string) error {
	for _, u := range urls {
		if _, err := db.ExecContext(ctx, `DELETE FROM thread_pull_requests WHERE thread_id = ? AND url = ?`, threadID, u); err != nil {
			return fmt.Errorf("thread: delete link %s of %s: %w", u, threadID, err)
		}
		if _, err := db.ExecContext(ctx, `DELETE FROM thread_pull_request_reviews WHERE thread_id = ? AND url = ?`, threadID, u); err != nil {
			return fmt.Errorf("thread: delete review of link %s of %s: %w", u, threadID, err)
		}
	}
	return nil
}

// loadLinks returns every thread's linked pull requests in first-seen (insertion)
// order, one per URL ignoring case (SamePullRequestURL): rows saved before links were
// compared that way may hold the same pull request twice in two cases, and the first
// row is the link. The later row stays on disk, unread. off are the URLs of the rows
// that say a pull request was taken off by hand (LinkOff).
func loadLinks(ctx context.Context, db *sql.DB) (links map[string][]LinkedPullRequest, off map[string][]string, err error) {
	rows, err := db.QueryContext(ctx, `SELECT p.thread_id, p.slug, p.number, p.url, p.linked_at, p.source, p.via_thread_id, p.head,
			r.thread_id IS NOT NULL, coalesce(r.head_sha, ''), coalesce(r.reviewed_at, 0)
		FROM thread_pull_requests p
		LEFT JOIN thread_pull_request_reviews r ON r.thread_id = p.thread_id AND r.url = p.url
		ORDER BY p.thread_id, p.rowid`)
	if err != nil {
		return nil, nil, fmt.Errorf("thread: load links: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out, off := map[string][]LinkedPullRequest{}, map[string][]string{}
	for rows.Next() {
		var id string
		var l LinkedPullRequest
		var at int64
		var source string
		var review bool
		var reviewedAt int64
		if err := rows.Scan(&id, &l.Slug, &l.Number, &l.URL, &at, &source, &l.ViaThreadID, &l.Head, &review, &l.ReviewHeadSHA, &reviewedAt); err != nil {
			return nil, nil, fmt.Errorf("thread: load links: %w", err)
		}
		l.LinkedAt, l.Source = fromMillis(at), LinkSource(source)
		if l.Source == LinkOff {
			off[id] = append(off[id], l.URL)
			continue
		}
		if review && l.Source != LinkChild {
			l.Role, l.ReviewedAt = LinkReview, fromMillis(reviewedAt)
		} else {
			l.ReviewHeadSHA = ""
		}
		if slices.ContainsFunc(out[id], func(x LinkedPullRequest) bool { return SamePullRequestURL(x.URL, l.URL) }) {
			continue
		}
		out[id] = append(out[id], l)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, fmt.Errorf("thread: load links: %w", err)
	}
	return out, off, nil
}

// labelsJSON is the labels column: a JSON array, "[]" for none.
func labelsJSON(labels []string) string {
	if len(labels) == 0 {
		return "[]"
	}
	b, err := json.Marshal(labels)
	if err != nil {
		return "[]" // a []string always marshals
	}
	return string(b)
}

// parseLabels reads the labels column; a malformed value (hand-edited) is no labels.
func parseLabels(col string) []string {
	var out []string
	if json.Unmarshal([]byte(col), &out) != nil || len(out) == 0 {
		return nil
	}
	return out
}

// checkoutPathsJSON is the checkouts column (migration 0049): a JSON object of project
// id to path, "" while the row's checkouts are not recorded yet (nil; fillCheckouts).
func checkoutPathsJSON(paths map[string]string) string {
	if paths == nil {
		return ""
	}
	b, err := json.Marshal(paths)
	if err != nil {
		return "{}" // a map[string]string always marshals
	}
	return string(b)
}

// lastHeadsJSON is the last_heads column (migration 0051): a JSON object of project id
// to branch, "" when nothing is recorded.
func lastHeadsJSON(heads map[string]string) string {
	if len(heads) == 0 {
		return ""
	}
	return checkoutPathsJSON(heads)
}

// parseLastHeads reads the last_heads column: nil for "" and for a malformed value.
func parseLastHeads(col string) map[string]string {
	if out := parseCheckoutPaths(col); len(out) > 0 {
		return out
	}
	return nil
}

// parseCheckoutPaths reads the checkouts column: nil for "" (not recorded yet) and for a
// malformed value (hand-edited), which is then filled again like a row from before it.
func parseCheckoutPaths(col string) map[string]string {
	if col == "" {
		return nil
	}
	out := map[string]string{}
	if json.Unmarshal([]byte(col), &out) != nil {
		return nil
	}
	return out
}

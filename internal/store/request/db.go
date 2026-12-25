package request

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"time"
)

// Persistence (migration 0077).

func loadRequests(ctx context.Context, db *sql.DB) (map[string]*rec, error) {
	rows, err := db.QueryContext(ctx, `SELECT id, ask, state, terminal_id, outcome, created_at FROM requests`)
	if err != nil {
		return nil, fmt.Errorf("request: load: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := map[string]*rec{}
	for rows.Next() {
		var ask, over string
		var at int64
		x := &rec{started: make(chan struct{})}
		if err := rows.Scan(&x.r.ID, &ask, &x.r.State, &x.r.TerminalID, &over, &at); err != nil {
			return nil, fmt.Errorf("request: load: %w", err)
		}
		if err := json.Unmarshal([]byte(ask), &x.r.Ask); err != nil {
			return nil, fmt.Errorf("request: load %s: %w", x.r.ID, err)
		}
		if over != "" {
			x.outcome = &outcome{}
			if err := json.Unmarshal([]byte(over), x.outcome); err != nil {
				return nil, fmt.Errorf("request: load %s: %w", x.r.ID, err)
			}
		}
		x.r.CreatedAt = time.UnixMilli(at)
		out[x.r.ID] = x
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("request: load: %w", err)
	}
	return out, nil
}

func loadAllowances(ctx context.Context, db *sql.DB) (map[string]map[string]bool, error) {
	rows, err := db.QueryContext(ctx, `SELECT thread_id, digest FROM request_allowances`)
	if err != nil {
		return nil, fmt.Errorf("request: load what is allowed: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := map[string]map[string]bool{}
	for rows.Next() {
		var thread, digest string
		if err := rows.Scan(&thread, &digest); err != nil {
			return nil, fmt.Errorf("request: load what is allowed: %w", err)
		}
		if out[thread] == nil {
			out[thread] = map[string]bool{}
		}
		out[thread][digest] = true
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("request: load what is allowed: %w", err)
	}
	return out, nil
}

func insertRequest(ctx context.Context, db *sql.DB, r Request) error {
	ask, err := json.Marshal(r.Ask)
	if err != nil {
		return fmt.Errorf("request: save: %w", err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO requests (id, thread_id, ask, state, created_at) VALUES (?, ?, ?, ?, ?)`,
		r.ID, r.Thread, string(ask), r.State, r.CreatedAt.UnixMilli()); err != nil {
		return fmt.Errorf("request: save: %w", err)
	}
	return nil
}

// updateRequestAsk saves r's question and state, which an answer that came too late changed
// (Store.reask).
func updateRequestAsk(ctx context.Context, db *sql.DB, r Request) error {
	ask, err := json.Marshal(r.Ask)
	if err != nil {
		return fmt.Errorf("request: save %s: %w", r.ID, err)
	}
	if _, err := db.ExecContext(ctx, `UPDATE requests SET ask = ?, state = ? WHERE id = ?`, string(ask), r.State, r.ID); err != nil {
		return fmt.Errorf("request: save %s: %w", r.ID, err)
	}
	return nil
}

func updateRequest(ctx context.Context, db *sql.DB, x *rec) error {
	over := ""
	if x.outcome != nil {
		b, err := json.Marshal(x.outcome)
		if err != nil {
			return fmt.Errorf("request: save %s: %w", x.r.ID, err)
		}
		over = string(b)
	}
	if _, err := db.ExecContext(ctx, `UPDATE requests SET state = ?, terminal_id = ?, outcome = ? WHERE id = ?`, x.r.State, x.r.TerminalID, over, x.r.ID); err != nil {
		return fmt.Errorf("request: save %s: %w", x.r.ID, err)
	}
	return nil
}

func deleteRequest(ctx context.Context, db *sql.DB, id string) error {
	if _, err := db.ExecContext(ctx, `DELETE FROM requests WHERE id = ?`, id); err != nil {
		return fmt.Errorf("request: delete %s: %w", id, err)
	}
	return nil
}

func insertAllowance(ctx context.Context, db *sql.DB, thread, digest string, at time.Time) error {
	if _, err := db.ExecContext(ctx, `INSERT INTO request_allowances (thread_id, digest, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`,
		thread, digest, at.UnixMilli()); err != nil {
		return fmt.Errorf("request: allow in %s: %w", thread, err)
	}
	return nil
}

func dropThread(ctx context.Context, db *sql.DB, thread string) error {
	for _, q := range []string{`DELETE FROM requests WHERE thread_id = ?`, `DELETE FROM request_allowances WHERE thread_id = ?`} {
		if _, err := db.ExecContext(ctx, q, thread); err != nil {
			return fmt.Errorf("request: drop %s: %w", thread, err)
		}
	}
	return nil
}

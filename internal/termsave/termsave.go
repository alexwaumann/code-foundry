// Package termsave keeps what each shell terminal was doing (its folder, the command in its
// foreground) in the terminal_restore table, so a daemon restart can start a fresh shell in
// the same folder for a tab that showed the old one (docs/notes/terminal-restore.md). It is
// persistence only: the daemon's layout glue decides what is saved and what is restored.
package termsave

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"maps"
	"time"
)

// Shell is one saved shell terminal.
type Shell struct {
	// Terminal is its id, as the layout's tab names it.
	Terminal string
	// Labels are its termlabel set when it was saved.
	Labels map[string]string
	// Cwd is the folder its shell was last in.
	Cwd string
	// Foreground is the command in its foreground; "" at the prompt.
	Foreground string
	// At is when the row was written.
	At time.Time
}

// Same reports whether s and o save the same facts of the same terminal (At aside).
func (s Shell) Same(o Shell) bool {
	return s.Terminal == o.Terminal && s.Cwd == o.Cwd && s.Foreground == o.Foreground && maps.Equal(s.Labels, o.Labels)
}

// DB is the terminal_restore table.
type DB struct{ db *sql.DB }

// New is the table in db (migration 0071).
func New(db *sql.DB) *DB { return &DB{db: db} }

// Load reads every row, by terminal id. A row whose labels do not decode is read with none.
func (d *DB) Load(ctx context.Context) (map[string]Shell, error) {
	rows, err := d.db.QueryContext(ctx, `SELECT terminal_id, labels, cwd, foreground, updated_at FROM terminal_restore`)
	if err != nil {
		return nil, fmt.Errorf("termsave: load: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := map[string]Shell{}
	for rows.Next() {
		var s Shell
		var labels string
		var at int64
		if err := rows.Scan(&s.Terminal, &labels, &s.Cwd, &s.Foreground, &at); err != nil {
			return nil, fmt.Errorf("termsave: load: %w", err)
		}
		if json.Unmarshal([]byte(labels), &s.Labels) != nil {
			s.Labels = nil
		}
		s.At = time.UnixMilli(at)
		out[s.Terminal] = s
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("termsave: load: %w", err)
	}
	return out, nil
}

// Write upserts put and deletes the rows of del, in one transaction.
func (d *DB) Write(ctx context.Context, put []Shell, del []string) (err error) {
	if len(put) == 0 && len(del) == 0 {
		return nil
	}
	tx, err := d.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("termsave: write: %w", err)
	}
	defer func() {
		if err != nil {
			_ = tx.Rollback()
		}
	}()
	for _, s := range put {
		labels, err := json.Marshal(s.Labels)
		if err != nil {
			return fmt.Errorf("termsave: write %s: %w", s.Terminal, err)
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO terminal_restore (terminal_id, labels, cwd, foreground, updated_at) VALUES (?, ?, ?, ?, ?)
			ON CONFLICT (terminal_id) DO UPDATE SET labels = excluded.labels, cwd = excluded.cwd, foreground = excluded.foreground, updated_at = excluded.updated_at`,
			s.Terminal, string(labels), s.Cwd, s.Foreground, s.At.UnixMilli()); err != nil {
			return fmt.Errorf("termsave: write %s: %w", s.Terminal, err)
		}
	}
	for _, id := range del {
		if _, err = tx.ExecContext(ctx, `DELETE FROM terminal_restore WHERE terminal_id = ?`, id); err != nil {
			return fmt.Errorf("termsave: delete %s: %w", id, err)
		}
	}
	if err = tx.Commit(); err != nil {
		return fmt.Errorf("termsave: write: %w", err)
	}
	return nil
}

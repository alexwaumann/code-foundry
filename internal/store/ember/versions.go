package ember

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"syscall"

	_ "modernc.org/sqlite"

	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// Version is a private summary, newest first in ListVersions. File contents
// never travel on the board or in a CLI response.
type Version struct {
	TaskID      string `json:"taskId"`
	Version     uint32 `json:"version"`
	UpdatedAtMs int64  `json:"updatedAtMs"`
	Title       string `json:"title"`
	Outcome     string `json:"outcome"`
	Branch      string `json:"branch"`
	Warning     string `json:"warning"`
}

const (
	versionsFile    = "versions.sqlite"
	versionsPerTask = 20
	archiveBytes    = 128 << 20
	expired         = "Saved files expired under the local storage limit."
)

// This optional sidecar has its own failure boundary. No database migration,
// and opening the board or reading a legacy task creates nothing. The parent
// is Ember's private directory. Neither task ids nor file names are OS paths.
//
// It opens no descriptor of an archive that is there: another of its pools can
// have it open in SQLite, as a saved version is read while a task's version is
// written, and closing any descriptor of a file drops every lock that the
// process holds on it, SQLite's too (internal/db private).
func (s *Store) archive(ctx context.Context, create bool) (*sql.DB, error) {
	path := filepath.Join(s.opts.Dir, versionsFile)
	if create {
		if err := os.MkdirAll(s.opts.Dir, 0o700); err != nil {
			return nil, err
		}
		// An empty file is a new database to SQLite, made private from the start.
		f, err := os.OpenFile(path, os.O_RDONLY|os.O_CREATE|os.O_EXCL|syscall.O_NOFOLLOW, 0o600)
		switch {
		case err == nil:
			_ = f.Close() // a file that nothing had open, SQLite included
		case !errors.Is(err, fs.ErrExist):
			return nil, err
		}
	}
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Mode().Perm()&0o077 != 0 {
		return nil, errors.New("invalid private review archive")
	}
	u := url.URL{Scheme: "file", Path: path, RawQuery: "mode=rw&_pragma=foreign_keys(1)&_pragma=busy_timeout(1000)"}
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		return nil, err
	}
	if create {
		_, err = db.ExecContext(ctx, `
CREATE TABLE IF NOT EXISTS versions (
  id INTEGER PRIMARY KEY, task TEXT NOT NULL, number INTEGER NOT NULL, summary BLOB NOT NULL,
  comparison BLOB, size INTEGER NOT NULL, UNIQUE (task, number)
);
CREATE TABLE IF NOT EXISTS files (
  owner INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  path TEXT NOT NULL, sides BLOB NOT NULL, PRIMARY KEY (owner, path)
);`)
		if err != nil {
			_ = db.Close()
			return nil, err
		}
	}
	return db, nil
}

// Waits for an in-flight capture must be cancellable when a view closes.
func (s *Store) lockVersions(ctx context.Context) error {
	select {
	case s.versionGate <- struct{}{}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (s *Store) unlockVersions() { <-s.versionGate }

// savedVersion is what a save changed for the board: the task's latest picture, and the tasks
// whose latest version lost its files to the storage limit.
type savedVersion struct {
	ok      bool
	picture taskPicture
	expired []string
}

// A committed task always succeeds. Do not retry later against a different
// checkout. Keep a write failure visible to readers of this task.
func (s *Store) saveVersion(c capture) savedVersion {
	saved, err := s.appendVersion(s.ctx, c)
	if err != nil {
		s.log.Warn("ember: could not save review version", "task", c.TaskID, "err", err)
		if s.versionFailed == nil {
			s.versionFailed = map[string]bool{}
		}
		s.versionFailed[c.TaskID] = true
		return savedVersion{}
	}
	delete(s.versionFailed, c.TaskID)
	return saved
}

func (s *Store) appendVersion(ctx context.Context, c capture) (savedVersion, error) {
	var out savedVersion
	db, err := s.archive(ctx, true)
	if err != nil {
		return out, err
	}
	defer func() { _ = db.Close() }()
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return out, err
	}
	defer func() { _ = tx.Rollback() }()
	if err := tx.QueryRowContext(ctx, "SELECT coalesce(max(number),0)+1 FROM versions WHERE task=?", c.TaskID).Scan(&c.Version.Version); err != nil {
		return out, err
	}
	picture := capturePicture(c)
	if picture.Path != "" {
		picture.Version = c.Version.Version
	}
	summary, err := json.Marshal(savedSummary{Version: c.Version, Picture: &picture})
	if err != nil {
		return out, err
	}
	list, err := json.Marshal(c.comparison)
	if err != nil {
		return out, err
	}
	row, err := tx.ExecContext(ctx, "INSERT INTO versions(task,number,summary,comparison,size) VALUES (?,?,?,?,0)", c.TaskID, c.Version.Version, summary, list)
	if err != nil {
		return out, err
	}
	id, err := row.LastInsertId()
	if err != nil {
		return out, err
	}
	size := len(list)
	for path, d := range c.sides {
		data, err := json.Marshal(d)
		if err != nil {
			return out, err
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO files(owner,path,sides) VALUES (?,?,?)", id, path, data); err != nil {
			return out, err
		}
		size += len(path) + len(data)
	}
	if _, err := tx.ExecContext(ctx, "UPDATE versions SET size=? WHERE id=?", size, id); err != nil {
		return out, err
	}
	if err := pruneVersions(ctx, tx, c.TaskID, archiveBytes); err != nil {
		return out, err
	}
	if out.expired, err = expiredLatest(ctx, tx); err != nil {
		return out, err
	}
	if err := tx.Commit(); err != nil {
		return out, err
	}
	out.ok, out.picture = true, taskPicture{updatedAtMs: c.UpdatedAtMs, picture: picture}
	return out, nil
}

// expiredLatest are the tasks whose latest version has lost its files to the storage limit: the
// board then shows no picture for them.
func expiredLatest(ctx context.Context, tx *sql.Tx) ([]string, error) {
	rows, err := tx.QueryContext(ctx, `SELECT task FROM versions v WHERE comparison IS NULL AND
		number=(SELECT max(number) FROM versions WHERE task=v.task)`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []string
	for rows.Next() {
		var task string
		if err := rows.Scan(&task); err != nil {
			return nil, err
		}
		out = append(out, task)
	}
	return out, rows.Err()
}

// Keep the last summaries per task even if another task exhausts the global
// file budget. Their version numbers and receipts must never be reused.
func pruneVersions(ctx context.Context, tx *sql.Tx, task string, limit int) error {
	if _, err := tx.ExecContext(ctx, `DELETE FROM versions WHERE task=? AND number <=
		(SELECT max(number)-? FROM versions WHERE task=?)`, task, versionsPerTask, task); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE versions SET comparison=NULL,size=0 WHERE id IN (
		SELECT id FROM (SELECT id,sum(size) OVER (ORDER BY id DESC) AS total FROM versions WHERE size>0)
		WHERE total>?)`, limit); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, "DELETE FROM files WHERE owner IN (SELECT id FROM versions WHERE comparison IS NULL)")
	return err
}

func (s *Store) checkVersionTask(task string) error {
	if task == "" {
		return fmt.Errorf("%w: task_id is required", ErrInvalidArgument)
	}
	if _, ok := s.Snapshot().Task(task); !ok {
		return fmt.Errorf("%w: no such task", ErrNotFound)
	}
	return nil
}

// ListVersions waits for a completion already published on WatchBoard.
func (s *Store) ListVersions(ctx context.Context, task string) ([]Version, error) {
	if err := s.checkVersionTask(task); err != nil {
		return nil, err
	}
	return s.versionSummaries(ctx, task)
}

// An empty task reads the private summaries for recall in one pass. Never
// fetch a saved comparison or a file body to answer a history question.
func (s *Store) versionSummaries(ctx context.Context, task string) ([]Version, error) {
	if err := s.lockVersions(ctx); err != nil {
		return nil, err
	}
	defer s.unlockVersions()
	if s.versionFailed[task] {
		return nil, fmt.Errorf("%w: the last review could not be saved", ErrFailedPrecondition)
	}
	db, err := s.archive(ctx, false)
	if errors.Is(err, os.ErrNotExist) {
		return []Version{}, nil
	}
	if err != nil {
		return nil, err
	}
	defer func() { _ = db.Close() }()
	query := "SELECT summary,comparison IS NULL FROM versions"
	var args []any
	if task != "" {
		query += " WHERE task=?"
		args = append(args, task)
	}
	rows, err := db.QueryContext(ctx, query+" ORDER BY number DESC", args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []Version{}
	for rows.Next() {
		var data []byte
		var evicted bool
		if err := rows.Scan(&data, &evicted); err != nil {
			return nil, err
		}
		var v Version
		if err := json.Unmarshal(data, &v); err != nil {
			return nil, err
		}
		if evicted {
			v.Warning = expired
		}
		out = append(out, v)
	}
	if task == "" && len(s.versionFailed) > 0 {
		return out, fmt.Errorf("%w: some reviews could not be saved", ErrFailedPrecondition)
	}
	return out, rows.Err()
}

// GetVersion reads only the saved file list and resolved revisions.
func (s *Store) GetVersion(ctx context.Context, task string, version uint32) (project.WorktreeCompare, error) {
	var list project.WorktreeCompare
	err := s.readVersion(ctx, task, version, "", &list)
	return list, err
}

// GetVersionFile looks up an exact saved path. A listed file can have no
// contents when capture was partial. It never falls through to a live read.
func (s *Store) GetVersionFile(ctx context.Context, task string, version uint32, path string) (project.CompareSides, error) {
	var sides project.CompareSides
	if path == "" {
		return sides, fmt.Errorf("%w: path is required", ErrInvalidArgument)
	}
	err := s.readVersion(ctx, task, version, path, &sides)
	return sides, err
}

func (s *Store) readVersion(ctx context.Context, task string, version uint32, path string, out any) error {
	if err := s.checkVersionTask(task); err != nil {
		return err
	}
	if version == 0 {
		return fmt.Errorf("%w: version must be positive", ErrInvalidArgument)
	}
	missing := fmt.Errorf("%w: no saved comparison for this version", ErrNotFound)
	db, err := s.archive(ctx, false)
	if errors.Is(err, os.ErrNotExist) {
		return missing
	}
	if err != nil {
		return err
	}
	defer func() { _ = db.Close() }()
	var data []byte
	if path == "" {
		err = db.QueryRowContext(ctx, "SELECT comparison FROM versions WHERE task=? AND number=?", task, version).Scan(&data)
	} else {
		err = db.QueryRowContext(ctx, `SELECT sides FROM files JOIN versions ON owner=id
			WHERE task=? AND number=? AND path=?`, task, version, path).Scan(&data)
		missing = fmt.Errorf("%w: this file was not saved with the version", ErrNotFound)
	}
	if errors.Is(err, sql.ErrNoRows) {
		return missing
	}
	if err != nil {
		return err
	}
	if data == nil {
		return fmt.Errorf("%w: %s", ErrFailedPrecondition, expired)
	}
	return json.Unmarshal(data, out)
}

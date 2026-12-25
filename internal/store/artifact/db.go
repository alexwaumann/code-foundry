package artifact

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"time"
)

// Persistence of the tables of migrations 0076 and 0078.

func load(ctx context.Context, db *sql.DB) (map[string]*Artifact, error) {
	recs := map[string]*Artifact{}
	err := query(ctx, db, `SELECT id, kind, title, file_title, description, icon, project_ids, created_at, updated_at, saved, current_version, last_version FROM artifacts`, func(rows *sql.Rows) error {
		a := &Artifact{}
		var projects string
		var created, updated int64
		if err := rows.Scan(&a.ID, &a.Kind, &a.GivenTitle, &a.FileTitle, &a.Description, &a.Icon, &projects, &created, &updated, &a.Saved, &a.Current, &a.lastVersion); err != nil {
			return err
		}
		if err := json.Unmarshal([]byte(projects), &a.ProjectIDs); err != nil {
			return fmt.Errorf("projects of %s: %w", a.ID, err)
		}
		a.CreatedAt, a.UpdatedAt = time.UnixMilli(created), time.UnixMilli(updated)
		recs[a.ID] = a
		return nil
	})
	if err != nil {
		return nil, err
	}
	err = query(ctx, db, `SELECT artifact_id, path FROM artifact_files ORDER BY artifact_id, position`, func(rows *sql.Rows) error {
		var id, path string
		if err := rows.Scan(&id, &path); err != nil {
			return err
		}
		if a := recs[id]; a != nil {
			a.Files = append(a.Files, path)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	err = query(ctx, db, `SELECT artifact_id, thread_id, source, via_thread_id, linked_at, off FROM artifact_links ORDER BY artifact_id, linked_at, thread_id`, func(rows *sql.Rows) error {
		var id string
		var l Link
		var at int64
		if err := rows.Scan(&id, &l.ThreadID, &l.Source, &l.ViaThreadID, &at, &l.Off); err != nil {
			return err
		}
		l.LinkedAt = time.UnixMilli(at)
		if a := recs[id]; a != nil {
			a.Links = append(a.Links, l)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	err = query(ctx, db, `SELECT artifact_id, number, created_at, size, thread_id, files, assets, assets_missing FROM artifact_versions ORDER BY artifact_id, number`, func(rows *sql.Rows) error {
		var id, files, assets string
		var v Version
		var at int64
		if err := rows.Scan(&id, &v.Number, &at, &v.Size, &v.ThreadID, &files, &assets, &v.AssetsMissing); err != nil {
			return err
		}
		if err := json.Unmarshal([]byte(files), &v.Files); err != nil {
			return fmt.Errorf("version %d of %s: %w", v.Number, id, err)
		}
		if err := json.Unmarshal([]byte(assets), &v.Assets); err != nil {
			return fmt.Errorf("version %d of %s: the files beside it: %w", v.Number, id, err)
		}
		v.CreatedAt = time.UnixMilli(at)
		if a := recs[id]; a != nil {
			a.Versions = append(a.Versions, v)
		}
		return nil
	})
	return recs, err
}

func query(ctx context.Context, db *sql.DB, q string, scan func(*sql.Rows) error) error {
	rows, err := db.QueryContext(ctx, q)
	if err != nil {
		return fmt.Errorf("artifact: load: %w", err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		if err := scan(rows); err != nil {
			return fmt.Errorf("artifact: load: %w", err)
		}
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("artifact: load: %w", err)
	}
	return nil
}

// write puts the records of ids as they are in recs into the database, in one transaction; one
// that recs does not have is deleted.
func write(ctx context.Context, db *sql.DB, recs map[string]*Artifact, ids []string) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("artifact: save: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	for _, id := range ids {
		if err := writeOne(ctx, tx, id, recs[id]); err != nil {
			return fmt.Errorf("artifact: save %s: %w", id, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("artifact: save: %w", err)
	}
	return nil
}

func writeOne(ctx context.Context, tx *sql.Tx, id string, a *Artifact) error {
	exec := func(q string, args ...any) error {
		_, err := tx.ExecContext(ctx, q, args...)
		return err
	}
	if a == nil {
		return exec(`DELETE FROM artifacts WHERE id = ?`, id)
	}
	projects, err := json.Marshal(append([]string{}, a.ProjectIDs...)) // never null
	if err != nil {
		return err
	}
	if err := exec(`INSERT INTO artifacts (id, kind, title, file_title, description, icon, project_ids, created_at, updated_at, saved, current_version, last_version)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET title = excluded.title, file_title = excluded.file_title, description = excluded.description,
			icon = excluded.icon, project_ids = excluded.project_ids, updated_at = excluded.updated_at, saved = excluded.saved,
			current_version = excluded.current_version, last_version = excluded.last_version`,
		a.ID, a.Kind, a.GivenTitle, a.FileTitle, a.Description, a.Icon, string(projects), a.CreatedAt.UnixMilli(), a.UpdatedAt.UnixMilli(),
		a.Saved, a.Current, a.lastVersion); err != nil {
		return err
	}
	if err := exec(`DELETE FROM artifact_versions WHERE artifact_id = ?`, id); err != nil {
		return err
	}
	for _, v := range a.Versions {
		files, err := json.Marshal(v.Files)
		if err != nil {
			return err
		}
		assets, err := json.Marshal(nonNilAssets(v.Assets))
		if err != nil {
			return err
		}
		if err := exec(`INSERT INTO artifact_versions (artifact_id, number, created_at, size, thread_id, files, assets, assets_missing) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			id, v.Number, v.CreatedAt.UnixMilli(), v.Size, v.ThreadID, string(files), string(assets), v.AssetsMissing); err != nil {
			return err
		}
	}
	if err := exec(`DELETE FROM artifact_files WHERE artifact_id = ?`, id); err != nil {
		return err
	}
	for i, f := range a.Files {
		if err := exec(`INSERT INTO artifact_files (artifact_id, position, path) VALUES (?, ?, ?)`, id, i, f); err != nil {
			return err
		}
	}
	if err := exec(`DELETE FROM artifact_links WHERE artifact_id = ?`, id); err != nil {
		return err
	}
	for _, l := range a.Links {
		// A thread can be gone from the database a moment before the store hears of it.
		if err := exec(`INSERT INTO artifact_links (artifact_id, thread_id, source, via_thread_id, linked_at, off)
			SELECT ?, id, ?, ?, ?, ? FROM threads WHERE id = ?`,
			id, l.Source, l.ViaThreadID, l.LinkedAt.UnixMilli(), l.Off, l.ThreadID); err != nil {
			return err
		}
	}
	return nil
}

// nonNilAssets is a, [] for none, as the column has it.
func nonNilAssets(a []Asset) []Asset {
	if a == nil {
		return []Asset{}
	}
	return a
}

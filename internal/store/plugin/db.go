package plugin

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// Persistence for the plugins and plugin_secrets tables (migration 0029).

// row is one plugins row.
type row struct {
	Name         string
	Enabled      bool
	FrontendOnly bool                   // the runtime the user consented to
	Granted      *pluginsdk.Permissions // nil: never consented
	ConsentedAt  time.Time
	DevPath      string
	// Origin is the source the consent, secrets and data belong to (origin.go, migration
	// 0033); "" when not known.
	Origin string
	// DevWatch and DevBuild are `plugin dev --watch` and its --build (devwatch.go,
	// migration 0060); "" builds with DefaultDevBuild.
	DevWatch bool
	DevBuild string
}

// Existing grants belong to executables. Switching runtime needs fresh
// consent even if the new manifest requests fewer API permissions.
type savedGrant struct {
	pluginsdk.Permissions
	FrontendOnly bool `json:"frontendOnly,omitempty"`
}

func loadRows(ctx context.Context, db *sql.DB) (map[string]row, error) {
	rows, err := db.QueryContext(ctx, `SELECT name, enabled, granted_json, consented_at, dev_path, origin, dev_watch, dev_build FROM plugins`)
	if err != nil {
		return nil, fmt.Errorf("plugin: load: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := map[string]row{}
	for rows.Next() {
		var r row
		var enabled int
		var granted string
		var consented int64
		var watch int
		if err := rows.Scan(&r.Name, &enabled, &granted, &consented, &r.DevPath, &r.Origin, &watch, &r.DevBuild); err != nil {
			return nil, fmt.Errorf("plugin: load: %w", err)
		}
		r.Enabled, r.DevWatch = enabled != 0, watch != 0
		if granted != "" {
			var p savedGrant
			if err := json.Unmarshal([]byte(granted), &p); err == nil {
				r.Granted, r.FrontendOnly = &p.Permissions, p.FrontendOnly
			}
		}
		if consented > 0 {
			r.ConsentedAt = time.UnixMilli(consented)
		}
		out[r.Name] = r
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("plugin: load: %w", err)
	}
	return out, nil
}

func saveRow(ctx context.Context, db *sql.DB, r row, now time.Time) error {
	granted := ""
	if r.Granted != nil {
		b, err := json.Marshal(savedGrant{r.Granted.Normalize(), r.FrontendOnly})
		if err != nil {
			return fmt.Errorf("plugin: save %s: %w", r.Name, err)
		}
		granted = string(b)
	}
	var consented int64
	if !r.ConsentedAt.IsZero() {
		consented = r.ConsentedAt.UnixMilli()
	}
	enabled, watch := 0, 0
	if r.Enabled {
		enabled = 1
	}
	if r.DevWatch {
		watch = 1
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO plugins (name, enabled, granted_json, consented_at, dev_path, origin, dev_watch, dev_build, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (name) DO UPDATE SET enabled = excluded.enabled, granted_json = excluded.granted_json,
			consented_at = excluded.consented_at, dev_path = excluded.dev_path, origin = excluded.origin,
			dev_watch = excluded.dev_watch, dev_build = excluded.dev_build, updated_at = excluded.updated_at`,
		r.Name, enabled, granted, consented, r.DevPath, r.Origin, watch, r.DevBuild, now.UnixMilli()); err != nil {
		return fmt.Errorf("plugin: save %s: %w", r.Name, err)
	}
	return nil
}

func listSecrets(ctx context.Context, db *sql.DB, plugin string) ([]SecretInfo, error) {
	rows, err := db.QueryContext(ctx, `SELECT s.key, s.updated_at, coalesce(c.origin, '')
 FROM plugin_secrets s LEFT JOIN plugin_credential_services c USING (plugin, key) WHERE s.plugin = ? ORDER BY s.key`, plugin)
	if err != nil {
		return nil, fmt.Errorf("plugin: list secrets: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := []SecretInfo{}
	for rows.Next() {
		var s SecretInfo
		var at int64
		if err := rows.Scan(&s.Key, &at, &s.ServiceOrigin); err != nil {
			return nil, fmt.Errorf("plugin: list secrets: %w", err)
		}
		s.UpdatedAt = time.UnixMilli(at)
		out = append(out, s)
	}
	return out, rows.Err()
}

// hasSecret reports whether plugin's key is recorded: the database, not the Keychain,
// says which items belong to this home's plugin of that name.
func hasSecret(ctx context.Context, db *sql.DB, plugin, key string) (bool, error) {
	_, ok, err := secretUpdatedAt(ctx, db, plugin, key)
	return ok, err
}

func secretUpdatedAt(ctx context.Context, db *sql.DB, plugin, key string) (int64, bool, error) {
	var at int64
	err := db.QueryRowContext(ctx, `SELECT updated_at FROM plugin_secrets WHERE plugin = ? AND key = ?`, plugin, key).Scan(&at)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return 0, false, nil
	case err != nil:
		return 0, false, fmt.Errorf("plugin: look up secret: %w", err)
	}
	return at, true, nil
}

func putSecret(ctx context.Context, db *sql.DB, plugin, key string, now time.Time) error {
	if _, err := db.ExecContext(ctx, `INSERT INTO plugin_secrets (plugin, key, updated_at) VALUES (?, ?, ?)
		ON CONFLICT (plugin, key) DO UPDATE SET updated_at = max(plugin_secrets.updated_at + 1, excluded.updated_at)`, plugin, key, now.UnixMilli()); err != nil {
		return fmt.Errorf("plugin: record secret: %w", err)
	}
	return nil
}

func dropSecret(ctx context.Context, db *sql.DB, plugin, key string) (bool, error) {
	res, err := db.ExecContext(ctx, `DELETE FROM plugin_secrets WHERE plugin = ? AND key = ?`, plugin, key)
	if err != nil {
		return false, fmt.Errorf("plugin: forget secret: %w", err)
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

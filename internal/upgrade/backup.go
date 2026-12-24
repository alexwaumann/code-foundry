package upgrade

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/pagestorage"
	"github.com/alexwaumann/code-foundry/internal/paths"
)

// errNotPutBack is a failed step whose files could not be put back. It stops the start, also
// for a step that is not Required: a store would take what is left for the user's state.
var errNotPutBack = errors.New("could not put back what the step had changed")

// backups are the copies that one attempt of a step made.
type backups struct {
	name   string // the step's, for the folder
	dir    string // Paths.Upgrades()/backups/<name>-<random>, once there is a copy
	copies []backup
}

type backup struct{ real, copy string }

// Backup copies a file or a folder of the home before the step changes it. If the step then
// fails, the copy is put back, in place of whatever is there; what the step made elsewhere is
// for the step to remove. A path with nothing there needs no backup, and gets none.
//
// The copies of a step that worked are kept, for a user who misses something. So are those of
// one that was killed, but the next start does not put them back: the version before may have
// run since, and changed more. The step looks at what is there and goes on.
func (h *Home) Backup(ctx context.Context, path string) error {
	rel, err := filepath.Rel(h.Paths.Home(), path)
	if err != nil || !filepath.IsLocal(rel) || rel == "." {
		return fmt.Errorf("back up %s: it is not in %s", path, h.Paths.Home())
	}
	// settings.toml may be a link into a dotfiles repository: the file is copied and put back,
	// and the link stays.
	real, err := filepath.EvalSymlinks(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("back up: %w", err)
	}
	b := &h.backups
	dir, err := b.folder(h.Paths)
	if err != nil {
		return fmt.Errorf("back up: %w", err)
	}
	to := filepath.Join(dir, rel)
	if _, err := os.Lstat(to); err == nil {
		return nil // the first copy is the state before the step
	}
	if err := os.MkdirAll(filepath.Dir(to), 0o700); err != nil {
		return fmt.Errorf("back up: %w", err)
	}
	if err := copyTree(ctx, real, to); err != nil {
		return fmt.Errorf("back up %s: %w", path, err)
	}
	b.copies = append(b.copies, backup{real: real, copy: to})
	h.Log.Info("upgrade: kept a copy", "path", path, "copy", to)
	return nil
}

// BackupDB keeps a copy of the database as it is now, beside the step's other copies, for a user
// who misses something. Backup cannot copy it: the open database has pages in its log that its
// file does not. Nothing puts it back: a step changes the database in one transaction, which
// either happens or does not.
func (h *Home) BackupDB(ctx context.Context) error {
	dir, err := h.backups.folder(h.Paths)
	if err != nil {
		return fmt.Errorf("back up the database: %w", err)
	}
	to := filepath.Join(dir, filepath.Base(h.Paths.DB()))
	if _, err := os.Lstat(to); err == nil {
		return nil
	}
	if _, err := h.DB.ExecContext(ctx, `VACUUM INTO ?`, to); err != nil {
		return fmt.Errorf("back up the database: %w", err)
	}
	// SQLite makes the copy with the umask's mode; it is the user's alone, as the database is.
	if err := os.Chmod(to, 0o600); err != nil {
		return fmt.Errorf("back up the database: %w", err)
	}
	h.Log.Info("upgrade: kept a copy", "path", h.Paths.DB(), "copy", to)
	return nil
}

// folder is the folder of this attempt's copies, made on first use.
func (b *backups) folder(p paths.Paths) (string, error) {
	if b.dir != "" {
		return b.dir, nil
	}
	all := filepath.Join(p.Upgrades(), "backups")
	if err := os.MkdirAll(all, 0o700); err != nil {
		return "", err
	}
	dir, err := os.MkdirTemp(all, b.name+"-*")
	if err != nil {
		return "", err
	}
	b.dir = dir
	return dir, nil
}

// Replace gives the file at path new contents in one step, so that a kill leaves the old or the
// new ones. A link stays, and what it points to is replaced.
func (h *Home) Replace(path string, contents []byte) error {
	real, err := filepath.EvalSymlinks(path)
	if err != nil {
		return err
	}
	fi, err := os.Stat(real)
	if err != nil {
		return err
	}
	if err := pagestorage.WriteAtomic(real, contents); err != nil {
		return err
	}
	return os.Chmod(real, fi.Mode().Perm())
}

// putBack undoes the step's changes to what it had backed up, and then drops the copies.
func (b *backups) putBack(ctx context.Context) error {
	for _, c := range b.copies {
		if err := c.putBack(ctx); err != nil {
			return fmt.Errorf("%w: %s, whose copy is %s: %w", errNotPutBack, c.real, c.copy, err)
		}
	}
	if b.dir != "" {
		_ = os.RemoveAll(b.dir)
	}
	return nil
}

func (c backup) putBack(ctx context.Context) error {
	// Copied beside the target first, so that only renames are left to go wrong.
	fresh, changed := c.real+".upgrade-back", c.real+".upgrade-failed"
	if err := errors.Join(os.RemoveAll(fresh), os.RemoveAll(changed)); err != nil {
		return err
	}
	if err := copyTree(ctx, c.copy, fresh); err != nil {
		return err
	}
	if err := os.Rename(c.real, changed); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if err := os.Rename(fresh, c.real); err != nil {
		return err
	}
	_ = os.RemoveAll(changed)
	return nil
}

// copyTree copies a file or folder to a path where nothing is, with permissions and links as
// they are. cp -c clones on APFS, so that a large folder costs neither time nor space.
func copyTree(ctx context.Context, from, to string) error {
	if out, err := exec.CommandContext(ctx, "/bin/cp", "-cpR", from, to).CombinedOutput(); err != nil {
		return fmt.Errorf("%w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

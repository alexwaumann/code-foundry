package dictation

import (
	"archive/zip"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// What an archive may hold. The clean-up model is 10 entries and 36 MB.
const (
	maxEntries  = 100
	maxUnpacked = 200 << 20
)

// install unpacks the folder root of a downloaded archive as dir and deletes the archive. The
// folder is whole when it gets its name. The archive's hash has been checked; what it holds is
// checked all the same.
func install(archive, root, dir string) error {
	staging := dir + partSuffix
	if err := os.RemoveAll(staging); err != nil {
		return fmt.Errorf("remove %s: %w", staging, err)
	}
	if err := unpack(archive, root, staging); err != nil {
		return errors.Join(fmt.Errorf("unpack %s: %w", filepath.Base(archive), err), os.RemoveAll(staging), os.Remove(archive))
	}
	if err := os.RemoveAll(dir); err != nil {
		return fmt.Errorf("remove %s: %w", dir, err)
	}
	if err := os.Rename(staging, dir); err != nil {
		return fmt.Errorf("rename %s: %w", staging, err)
	}
	if err := os.Remove(archive); err != nil {
		return fmt.Errorf("remove %s: %w", archive, err)
	}
	return nil
}

func unpack(archive, root, dir string) error {
	z, err := zip.OpenReader(archive)
	if err != nil {
		return err
	}
	defer func() { _ = z.Close() }()
	if len(z.File) == 0 || len(z.File) > maxEntries {
		return fmt.Errorf("%d entries", len(z.File))
	}
	if err := os.Mkdir(dir, 0o700); err != nil {
		return err
	}
	to, err := os.OpenRoot(dir) // nothing lands outside dir
	if err != nil {
		return err
	}
	defer func() { _ = to.Close() }()
	left := int64(maxUnpacked)
	for _, f := range z.File {
		name, ok := strings.CutPrefix(f.Name, root+"/")
		if !ok || strings.Contains(name, `\`) {
			return fmt.Errorf("unexpected entry %q", f.Name)
		}
		name = strings.TrimSuffix(name, "/")
		switch mode := f.Mode(); {
		case mode.IsDir() && name == "":
		case !fs.ValidPath(name) || !mode.IsDir() && !mode.IsRegular():
			return fmt.Errorf("unexpected entry %q", f.Name)
		case mode.IsDir():
			if err := to.MkdirAll(name, 0o700); err != nil {
				return err
			}
		default:
			if err := to.MkdirAll(path.Dir(name), 0o700); err != nil {
				return err
			}
			n, err := unpackFile(to, f, name, left)
			if err != nil {
				return fmt.Errorf("%s: %w", name, err)
			}
			left -= n
		}
	}
	return nil
}

func unpackFile(to *os.Root, f *zip.File, name string, limit int64) (int64, error) {
	r, err := f.Open()
	if err != nil {
		return 0, err
	}
	defer func() { _ = r.Close() }()
	w, err := to.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return 0, err
	}
	n, err := io.Copy(w, io.LimitReader(r, limit+1))
	if err == nil && n > limit {
		err = errors.New("too large")
	}
	return n, errors.Join(err, w.Close())
}

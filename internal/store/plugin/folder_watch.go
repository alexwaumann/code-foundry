package plugin

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/fsnotify/fsnotify"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// The plugins folder is watched, so that a plugin put there, taken out or given a new
// plugin.json by hand is seen without being asked to look. What is watched is the folder itself
// and, in each package folder in it, the plugin.json, or the package folder while it has none
// yet (one being copied in). A dev plugin's link is seen in the folder; what changes in the
// folder it links to is the dev watch's (dev_watch.go). Like the memory store's watch it is
// fsnotify (kqueue: a descriptor per file watched), so a package's other files are not watched.

// folderDebounce coalesces the events of one copy, link or save.
const folderDebounce = 300 * time.Millisecond

// WatchFolder rescans the plugins folder (Reload) after a change in it, until ctx is done. What
// changes once it has returned is seen; the work happens in a goroutine of its own.
func (m *Manager) WatchFolder(ctx context.Context) {
	w, err := fsnotify.NewWatcher()
	if err != nil {
		m.log.Warn("plugin: not watching the plugins folder", "dir", m.opts.Dir, "err", err)
		return
	}
	dir := filepath.Clean(m.opts.Dir)
	if err := w.Add(dir); err != nil {
		_ = w.Close()
		m.log.Warn("plugin: not watching the plugins folder", "dir", dir, "err", err)
		return
	}
	watched := map[string]bool{} // the manifests and package folders watched, beside dir
	syncPackageWatches(w, dir, watched)
	go m.watchFolder(ctx, w, dir, watched)
}

func (m *Manager) watchFolder(ctx context.Context, w *fsnotify.Watcher, dir string, watched map[string]bool) {
	defer func() { _ = w.Close() }()
	var (
		timer *time.Timer
		fire  <-chan time.Time
	)
	defer func() {
		if timer != nil {
			timer.Stop()
		}
	}()
	for {
		select {
		case <-ctx.Done():
			return
		case ev, ok := <-w.Events:
			if !ok {
				return
			}
			name := filepath.Clean(ev.Name)
			parent := filepath.Dir(name)
			switch {
			case watched[name] && (ev.Has(fsnotify.Remove) || ev.Has(fsnotify.Rename)):
				// Saved by putting a new file in its place: watched again after the rescan.
				_ = w.Remove(name)
				delete(watched, name)
			case parent == dir && !strings.HasPrefix(filepath.Base(name), "."):
			case watched[parent] && filepath.Base(name) == pluginsdk.ManifestFile:
			case watched[name]:
			default:
				continue
			}
			if timer == nil {
				timer = time.NewTimer(folderDebounce)
			} else {
				timer.Reset(folderDebounce)
			}
			fire = timer.C
		case err, ok := <-w.Errors:
			if !ok {
				return
			}
			m.log.Warn("plugin: plugins folder watch", "dir", dir, "err", err)
		case <-fire:
			fire = nil
			// Watched before the rescan reads them, so that a save in between is not missed.
			syncPackageWatches(w, dir, watched)
			if err := m.Reload(ctx); err != nil {
				if errors.Is(err, ErrClosed) {
					return
				}
				m.log.Warn("plugin: rescan after a change in the plugins folder", "err", err)
			}
		}
	}
}

// syncPackageWatches makes w watch what packageWatches says, beside dir, and no more.
func syncPackageWatches(w *fsnotify.Watcher, dir string, watched map[string]bool) {
	want := packageWatches(dir)
	for p := range watched {
		if !want[p] {
			_ = w.Remove(p)
			delete(watched, p)
		}
	}
	for p := range want {
		if !watched[p] && w.Add(p) == nil {
			watched[p] = true
		}
	}
}

// packageWatches is what to watch in dir besides dir: in each package folder (not a dev plugin's
// link, nor a dot folder) its plugin.json, or the folder while it has none.
func packageWatches(dir string) map[string]bool {
	out := map[string]bool{}
	ents, err := os.ReadDir(dir)
	if err != nil {
		return out
	}
	for _, de := range ents {
		if !de.IsDir() || strings.HasPrefix(de.Name(), ".") {
			continue
		}
		pkg := filepath.Join(dir, de.Name())
		manifest := filepath.Join(pkg, pluginsdk.ManifestFile)
		if _, err := os.Stat(manifest); errors.Is(err, fs.ErrNotExist) {
			out[pkg] = true
		} else {
			out[manifest] = true
		}
	}
	return out
}

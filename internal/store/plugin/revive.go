package plugin

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// updateDisabled are the log lines an older Code Foundry wrote when it turned a plugin
// off itself, because an update asked for more permissions or changed its runtime. A
// plugin the user turned off says "disabled" alone.
var updateDisabled = []string{"disabled: its permissions changed", "disabled: the plugin switched between"}

// reviveWaiting turns on the plugins an older Code Foundry turned off on an update and
// left waiting for a new consent: updates never ask now. The plugins row does not say
// who turned a plugin off, so the plugin's own log does; without that line it stays off.
// Nothing writes the line any more, so a plugin is revived at most once.
func (m *Manager) reviveWaiting(ctx context.Context) error {
	rows, err := loadRows(ctx, m.opts.DB)
	if err != nil {
		return err
	}
	var errs []error
	for name, r := range rows {
		if r.Enabled || r.ConsentedAt.IsZero() || !m.packaged(name) || !m.turnedOffByUpdate(name) {
			continue
		}
		r.Enabled = true
		if err := saveRow(ctx, m.opts.DB, r, m.opts.Now()); err != nil {
			errs = append(errs, err)
			continue
		}
		m.log.Info("plugin enabled again: an update had turned it off", "plugin", name)
	}
	return errors.Join(errs...)
}

// packaged reports whether name has a package: a reinstall later starts disabled.
func (m *Manager) packaged(name string) bool {
	if _, err := os.Stat(filepath.Join(m.opts.Dir, name)); err == nil {
		return true
	}
	_, installed := m.inst.record(name)
	return m.bundles[name] != nil && !installed
}

// turnedOffByUpdate reports whether the last time name was turned off, the host did it.
func (m *Manager) turnedOffByUpdate(name string) bool {
	path := filepath.Join(m.opts.LogDir, name+".log")
	for _, p := range []string{path, path + ".1"} { // newest first
		data, err := os.ReadFile(p)
		if err != nil {
			if !errors.Is(err, fs.ErrNotExist) {
				m.log.Warn("plugin: read its log", "plugin", name, "err", err)
			}
			continue
		}
		last := ""
		lines := bufio.NewScanner(bytes.NewReader(data))
		lines.Buffer(nil, len(data)+1)
		for lines.Scan() {
			// "<time> host <text>" (formatLine); stderr and log lines have another tag.
			_, rest, _ := strings.Cut(lines.Text(), " ")
			if text, ok := strings.CutPrefix(rest, "host "); ok && (text == "disabled" || strings.HasPrefix(text, "disabled: ")) {
				last = text
			}
		}
		if last == "" {
			continue
		}
		for _, line := range updateDisabled {
			if strings.HasPrefix(last, line) {
				return true
			}
		}
		return false
	}
	return false
}

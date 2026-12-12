package plugin

import (
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pack"
)

// PageAssets belongs to the daemon. A plugin can select the entry declared
// for its surface but cannot supply paths, files or grants in view/update.
type PageAssets struct {
	UIVersion int
	Entry     string
	Files     map[string]pack.Asset
}

type pageEntries map[string]*PageAssets

func (a *actor) pageAssets(surface string) *PageAssets {
	if entries := a.assets.Load(); entries != nil {
		return (*entries)[surface]
	}
	return nil
}

// Reload only a live executable's assets, serialized with enable, disable
// and restart. A failed start still needs a full build and restart.
func (w *devWatcher) reloadPages(dir string) (bool, error) {
	m := w.m
	m.opMu.Lock()
	defer m.opMu.Unlock()
	m.mu.Lock()
	e := m.entries[w.name]
	if e == nil || e.dir != dir || e.actor == nil || e.state != StateRunning ||
		e.manifest.FrontendOnly() || !e.manifest.HasFrontend() || w.ctx.Err() != nil {
		m.mu.Unlock()
		return false, nil
	}
	a, mf := e.actor, e.manifest
	m.mu.Unlock()
	return true, a.loadPages(dir, mf)
}

// Validate the entire tree before publishing it. Views share one immutable
// snapshot. A bad save leaves every open document on the last good copy.
func (a *actor) loadPages(dir string, mf pluginsdk.Manifest) error {
	files, err := pack.ReadFrontend(dir, mf)
	if err != nil {
		return err
	}
	entries := pageEntries{}
	for _, s := range mf.Surfaces {
		if s.Entry != "" {
			entries[s.ID] = &PageAssets{Entry: s.Entry, Files: files, UIVersion: mf.UIVersion}
		}
	}
	a.assets.Store(&entries)
	for _, in := range a.m.surf.instancesOf(a.name) {
		in.mu.Lock()
		if in.assets != nil && in.page.session == a.pageSession {
			in.assets = entries[in.surfaceID]
			in.wakeLocked()
		}
		in.mu.Unlock()
	}
	return nil
}

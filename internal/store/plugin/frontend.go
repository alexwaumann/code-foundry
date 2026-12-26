package plugin

import (
	"encoding/json"
	"fmt"
	"slices"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/pack"
)

// One immutable copy of the public files per enabled installation. The actor
// still has the usual enable/restart lifetime, but never launches a process.
type frontendPackage struct {
	pageSession     string
	backgroundOwner string
	manifest        pluginsdk.Manifest
	files           map[string]pack.Asset
	stop            <-chan struct{}
}

func (a *actor) runFrontend(info spawnInfo) error {
	var files map[string]pack.Asset
	if info.bundle != nil {
		files = info.bundle.files
	} else {
		var err error
		files, err = pack.ReadFrontend(info.dir, info.manifest)
		if err != nil {
			return fmt.Errorf("%w: %w", errPermanent, err)
		}
	}
	var backgroundOwner string
	if keepsBackgroundTabs(info.manifest) {
		backgroundOwner = a.name
	}
	a.mu.Lock()
	a.logs = info.logs
	a.mu.Unlock()
	pkg := &frontendPackage{pageSession: a.pageSession, backgroundOwner: backgroundOwner, manifest: info.manifest, files: files, stop: a.stopCh}
	now := a.m.opts.Now()
	a.m.update(a.name, a, func(e *entry) {
		// Before Running is published, which lets pages open and write lines of their own; and
		// only when this actor is still the plugin's.
		info.logs.add("host", "", fmt.Sprintf("ready: %d packaged assets", len(files)))
		a.frontend = pkg
		e.state, e.startedAt, e.protocol, e.nextRestartAt = StateRunning, now, info.manifest.Protocol, time.Time{}
	})
	<-a.stopCh
	return nil
}

// keepsBackgroundTabs reports whether the manifest declares that its pages keep running
// while hidden.
func keepsBackgroundTabs(m pluginsdk.Manifest) bool {
	return frontendOnly(m) && m.Background
}

// BackgroundTabs reports whether the plugin's open tabs keep running while hidden.
func (p Plugin) BackgroundTabs() bool { return p.Enabled && keepsBackgroundTabs(p.Manifest) }

func (m *Manager) frontend(name string) *frontendPackage {
	m.mu.Lock()
	defer m.mu.Unlock()
	if e := m.entries[name]; e != nil && e.actor != nil && e.state == StateRunning {
		return e.actor.frontend
	}
	return nil
}

// FrontendPage is a page without a process. It can only be produced by the daemon, never by
// decoding a plugin's view/update.
type FrontendPage struct {
	PackageSession  string
	BackgroundOwner string
	Entry           string
	Files           map[string]pack.Asset
	Context         json.RawMessage
	owner           *frontendPackage
}

func (in *instance) openFrontend(pkg *frontendPackage) {
	in.mu.Lock()
	defer in.mu.Unlock()
	select {
	case <-pkg.stop:
		return
	default:
	}
	if len(in.watchers) == 0 || in.frontend != nil && in.frontend.owner == pkg {
		return
	}
	in.closePageLocked()
	in.endOpeningLocked()
	in.stopTimer(&in.firstView)
	in.openConn = nil
	m := pkg.manifest
	i := slices.IndexFunc(m.Surfaces, func(s pluginsdk.SurfaceSpec) bool { return s.ID == in.surfaceID })
	if i < 0 {
		in.setStateLocked(PhaseFailed, "This page is no longer in the plugin.", StateRunning)
		return
	}
	spec := m.Surfaces[i]
	contextJSON := pageModel(in.pctx, in.gallery)
	pg := &FrontendPage{PackageSession: pkg.pageSession, BackgroundOwner: pkg.backgroundOwner, owner: pkg, Entry: spec.Entry, Files: pkg.files, Context: contextJSON}
	v := &pluginsdk.Page{Key: in.surfaceID, Title: spec.Title, Summary: displayName(m) + " " + m.Version}
	in.version++
	in.forgetPageErrorsLocked()
	in.viewJSON, _ = json.Marshal(v)
	in.view, in.frontend, in.closedFor = v, pg, ""
	in.assets = nil
	in.page = bindPage(pkg.pageSession, savedKey(in), pg.Entry)
	in.setStateLocked(PhaseLive, "", StateRunning)
	in.openPageLocked(pkg.pageSession, pkg.stop)
}

package plugin

import "github.com/alexwaumann/code-foundry/pluginsdk"

// mountedPage is the running plugin behind a document the shell shows.
type mountedPage struct {
	actor   *actor
	source  string
	backend bool // the plugin's own process may read its secrets
}

// mountedPage checks that a window shows this exact document and that the plugin run that
// made it is still the current one. A model refresh leaves the binding valid.
func (m *Manager) mountedPage(in *instance, binding string) (mountedPage, error) {
	in.mu.Lock()
	page := in.page
	live := !in.hostRendered && len(in.watchers) > 0 && in.state.Phase == PhaseLive && page.session != "" && page.id() == binding
	in.mu.Unlock()
	if !live || binding == "" {
		return mountedPage{}, staleVersionError{}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	e := m.entries[in.plugin]
	if m.closed || e == nil || !e.row.Enabled || e.state != StateRunning || e.actor == nil || e.actor.stopping() || e.actor.pageSession != page.session || e.manifest.UIVersion != pluginsdk.UIVersion {
		return mountedPage{}, staleVersionError{}
	}
	return mountedPage{actor: e.actor, source: e.row.Origin, backend: !e.manifest.FrontendOnly() && e.actor.permissions().Secrets}, nil
}

// PagePlugin names the plugin of a mounted page, for what every plugin page may do.
func (m *Manager) PagePlugin(instance, binding string) (string, error) {
	in := m.surf.lookup(instance)
	if in == nil {
		return "", staleVersionError{}
	}
	page, err := m.mountedPage(in, binding)
	if err != nil {
		return "", err
	}
	return page.actor.name, nil
}

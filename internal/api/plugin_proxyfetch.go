package api

import "github.com/alexwaumann/code-foundry/internal/proxyfetch"

// WithFetch sets the client that PageService.Fetch makes a plugin page's requests with; without
// one it is Unimplemented.
func (h *Plugin) WithFetch(c *proxyfetch.Client) *Plugin {
	h.fetch = c
	return h
}

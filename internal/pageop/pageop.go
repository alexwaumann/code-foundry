// Package pageop answers the page operations declared in pluginsdk/pageapi: one file per
// operation, named after it. The plugin store decides who may read, shares a read between
// the pages that want the same one, and bounds it; a file here says what the arguments mean,
// how to read the value and what may change it.
//
// To add a read: declare it in pluginsdk/pageapi, write its file here, with an init that
// calls provide, and run `make gen`. The daemon, the page SDK's types, the app's allowlists
// and the mock's follow from those.
package pageop

import (
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// Deps is what the providers read from.
type Deps struct {
	Bus *bus.Bus
	// Gh answers as it answers the app, so a page and the app never disagree.
	Gh codefoundryv1connect.GhServiceHandler
}

var providers []func(Deps) plugin.Provider

// provide registers an operation's provider. A file calls it once from its init.
func provide(p func(Deps) plugin.Provider) { providers = append(providers, p) }

// Providers are all of them, for the plugin store's options.
func Providers(d Deps) []plugin.Provider {
	out := make([]plugin.Provider, len(providers))
	for i, p := range providers {
		out[i] = p(d)
	}
	return out
}

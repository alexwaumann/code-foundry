// Package pageop answers the page operations declared in pluginsdk/pageapi: one file per
// operation, named after it. The plugin store decides who may read, shares a read between
// the pages that want the same one, and bounds it; a file here says what the arguments mean,
// how to read the value and what may change it.
//
// To add a read: declare it in pluginsdk/pageapi, write its file here, with an init that
// calls provide, and run `make gen`. The daemon, the page SDK's types, the app's allowlists
// and the mock's follow from those. If it reads from something no provider has yet, add that
// to Deps and to the daemon's pageProviders, whose test fails until it is there.
package pageop

import (
	"fmt"
	"reflect"

	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// Deps is what the providers read from. Every field is required.
type Deps struct {
	Bus *bus.Bus
	// Gh answers as it answers the app, so a page and the app never disagree.
	Gh codefoundryv1connect.GhServiceHandler
	// Git has the projects' checkouts and what differs in them.
	Git project.CheckoutReader
	// Files reads the files a page may read (preview.PageFiles). Nothing here opens one
	// another way.
	Files *fsx.Reader
}

var providers []func(Deps) plugin.Provider

// provide registers an operation's provider. A file calls it once from its init.
func provide(p func(Deps) plugin.Provider) { providers = append(providers, p) }

// Providers are all of them, for the plugin store's options. A field of d that is nil is an
// error, since the first page to ask would find out otherwise.
func Providers(d Deps) ([]plugin.Provider, error) {
	for f, v := range reflect.ValueOf(d).Fields() {
		if v.Kind() == reflect.Interface && !v.IsNil() {
			v = v.Elem() // which can be a nil pointer
		}
		switch v.Kind() {
		case reflect.Interface, reflect.Pointer, reflect.Func:
			if v.IsNil() {
				return nil, fmt.Errorf("page operations: Deps.%s is nil", f.Name)
			}
		}
	}
	out := make([]plugin.Provider, len(providers))
	for i, p := range providers {
		out[i] = p(d)
	}
	return out, nil
}

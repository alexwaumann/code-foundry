// Package slowread lets a read say that it has to wait for something outside of this computer. Who
// asked may then go on with what else there is, instead of finding out by waiting too.
package slowread

import "context"

type key struct{}

// Tell is ctx with f to be called when what runs with it says that it waits. It may be called
// more than once, and from any goroutine.
func Tell(ctx context.Context, f func()) context.Context { return context.WithValue(ctx, key{}, f) }

// OnNetwork says that what runs with ctx waits for the network from now on.
func OnNetwork(ctx context.Context) {
	if f, ok := ctx.Value(key{}).(func()); ok {
		f()
	}
}

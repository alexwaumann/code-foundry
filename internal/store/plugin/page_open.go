package plugin

import (
	"context"
	"sync"

	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// openPage is a plugin's page while a window or an inspection has it open. What it reads,
// watches and does in the app hangs on it, the same whether the plugin has a backend or not.
type openPage struct {
	// first is the version of the page when it opened. Each model of a backend makes another
	// one, and what the page asks for does not depend on its model.
	first uint64
	done  chan struct{}
	stop  <-chan struct{} // the plugin's run
	// open ends with the page: at done, or when the plugin's run stops.
	open    func() context.Context
	actions frontendActions
}

// untilClosed is a context that ends at the first of these. It is made, with its goroutine,
// for the first read that is ForOpenPage.
func untilClosed(done, stop <-chan struct{}) func() context.Context {
	return sync.OnceValue(func() context.Context {
		ctx, end := context.WithCancel(context.Background())
		go func() {
			defer end()
			select {
			case <-done:
			case <-stop:
			}
		}()
		return ctx
	})
}

// openPageLocked opens the page that the instance shows for its watchers, if it is live, not
// open yet, and of the run called session.
func (in *instance) openPageLocked(session string, stop <-chan struct{}) {
	if in.open != nil || len(in.watchers) == 0 || in.state.Phase != PhaseLive || in.page.session != session {
		return
	}
	done := make(chan struct{})
	in.open = &openPage{first: in.version, done: done, stop: stop, open: untilClosed(done, stop)}
}

// closePageLocked ends everything that the page has under way in the app.
func (in *instance) closePageLocked() {
	if in.open != nil {
		close(in.open.done)
	}
	in.open, in.frontend = nil, nil
}

// offered are the names of the operations that the instance's page may run: its reads, and the
// actions and navigations.
func (in *instance) offered() (reads, commands []string) {
	for _, op := range in.h.m.opts.Operations {
		switch {
		case !offers(op, in.pctx):
		case op.Kind == pageapi.Read:
			reads = append(reads, op.Name)
		default:
			commands = append(commands, op.Name)
		}
	}
	return reads, commands
}

// offers says whether a page told of at, its linked thread and the file of its File tab if any,
// may run op.
func offers(op pageapi.Operation, at pluginsdk.UiContext) bool {
	switch op.Needs {
	case pageapi.LinkedThread:
		return at.ThreadID != ""
	case pageapi.OwnFile:
		return at.Path != ""
	}
	return true
}

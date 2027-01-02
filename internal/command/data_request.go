package command

import (
	"context"
	"encoding/json"
	"strings"
)

// DataRequest is a read of one of the app's resources.
type DataRequest struct {
	Resource string
	// ArgsJSON is the argument object, "" for none.
	ArgsJSON string
	// Select are the paths of the fields wanted, none for all of them.
	Select []string
	// ThreadID is the thread that the caller is about, for a resource that takes one when
	// ArgsJSON names none.
	ThreadID string
	// By is who asks, for a resource that threads are kept from.
	By Asker
}

// Asker is who reads. The zero one is the user.
type Asker struct {
	// Agent: a Claude that the daemon started, which is never the user, also when it is of no
	// thread (Context.Agent).
	Agent bool
	// Thread is the thread that asks.
	Thread string
	// Outside: a page or a plugin, by way of a command. It is never the user, also when it is
	// about no thread, and is kept from what threads other than Ember's are kept from.
	Outside bool
	// Plugin is the plugin whose page or program asks (Context.Plugin), "" for anybody else.
	Plugin string
}

type askerKey struct{}

// AskerFrom is who runs the command whose ctx this is (Invoke), for what is kept from some
// callers below the commands, such as Ember's chat in internal/api. ok is false for a call that
// no command makes.
func AskerFrom(ctx context.Context) (by Asker, ok bool) {
	by, ok = ctx.Value(askerKey{}).(Asker)
	return by, ok
}

// dataAsker is who reads for c: Outside for a page and a plugin, and for a call that names no
// origin (OriginUnknown), which is taken for neither the app nor a CLI.
func (c Context) dataAsker() Asker {
	outside := c.Origin == OriginPage || c.Origin == OriginPlugin || c.Origin == OriginUnknown
	by := Asker{Agent: c.Agent, Thread: c.CallerThreadID, Outside: !c.Agent && outside}
	if by.Outside {
		by.Plugin = c.Plugin
	}
	return by
}

// DataBackend reads the resources that pages and plugins read (pluginsdk/pageapi).
type DataBackend interface {
	ReadData(ctx context.Context, q DataRequest) (json.RawMessage, error)
}

// SelectPaths are the paths in a --select: separated by commas, or given as several flags.
func SelectPaths(v string) []string {
	var out []string
	for _, path := range strings.FieldsFunc(v, func(r rune) bool { return r == ',' || r == '\n' }) {
		if path = strings.TrimSpace(path); path != "" {
			out = append(out, path)
		}
	}
	return out
}

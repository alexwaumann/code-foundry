package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"strings"

	"google.golang.org/protobuf/encoding/protojson"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// PluginFeed is EventService as plugins subscribe to it (events/subscribe;
// internal/store/plugin/events.go): the same loop as Watch over the manifest's source
// names, every event as its protojson (the JSON the GUI's client reads). It implements
// plugin.EventFeed.
type PluginFeed struct {
	events *Events
	log    *slog.Logger
}

var _ plugin.EventFeed = PluginFeed{}

// NewPluginFeed returns the feed over h's sources.
func NewPluginFeed(h *Events, log *slog.Logger) PluginFeed {
	if log == nil {
		log = slog.Default()
	}
	return PluginFeed{events: h, log: log}
}

// pluginSources maps the manifest's event source names (pluginsdk.EventSources) to
// EventService's. Never ui or terminal.
var pluginSources = map[string]v1.EventSource{
	"project":   v1.EventSource_EVENT_SOURCE_PROJECT,
	"workspace": v1.EventSource_EVENT_SOURCE_WORKSPACE,
	"threads":   v1.EventSource_EVENT_SOURCE_THREAD_LIST,
	"thread":    v1.EventSource_EVENT_SOURCE_THREAD,
	"gh":        v1.EventSource_EVENT_SOURCE_GH,
	"gitops":    v1.EventSource_EVENT_SOURCE_GITOPS,
	"settings":  v1.EventSource_EVENT_SOURCE_SETTINGS,
	"update":    v1.EventSource_EVENT_SOURCE_UPDATE,
	"action":    v1.EventSource_EVENT_SOURCE_ACTION,
	"plugin":    v1.EventSource_EVENT_SOURCE_PLUGIN,
}

// sourceName is pluginSources reversed.
func sourceName(k v1.EventSource) string {
	for n, s := range pluginSources {
		if s == k {
			return n
		}
	}
	return ""
}

// selectPluginSources returns the daemon's sources for names, in Watch's order.
func (f PluginFeed) selectPluginSources(names []string) ([]eventSource, error) {
	var want []v1.EventSource
	for _, n := range names {
		k, ok := pluginSources[n]
		if !ok {
			return nil, fmt.Errorf("unknown event source %q (one of %s)", n, strings.Join(pluginsdk.EventSources, ", "))
		}
		want = append(want, k)
	}
	srcs := selectSources(f.events.sources(), want)
	if len(srcs) == 0 {
		return nil, fmt.Errorf("this daemon has none of the event sources %s", strings.Join(names, ", "))
	}
	return srcs, nil
}

// encode is an event's protojson, nil when it cannot be encoded (logged).
func (f PluginFeed) encode(kind v1.EventSource, ev *v1.Event, snapshot bool) (plugin.FeedEvent, bool) {
	b, err := protojson.Marshal(ev)
	if err == nil && ev.GetThreadList() != nil {
		b, err = addReadNames(ev.GetThreadList(), b)
	}
	if err != nil {
		f.log.Warn("plugin feed: encode event", "err", err)
		return plugin.FeedEvent{}, false
	}
	return plugin.FeedEvent{Source: sourceName(kind), Snapshot: snapshot, Event: b}, true
}

// addReadNames gives the threads of an event also what pageapi.ThreadSummary has of them in
// another form than the app's own message, so that a plugin's backend can follow a list it has
// read. The names that plugins always had stay as they are.
func addReadNames(list *v1.ThreadListEvent, raw []byte) ([]byte, error) {
	var name string
	var result any
	switch e := list.GetEvent().(type) {
	case *v1.ThreadListEvent_Snapshot:
		name, result = "snapshot", pageop.ThreadListResult(e.Snapshot.GetThreads())
	case *v1.ThreadListEvent_Updated:
		name, result = "updated", pageop.ThreadSummary(e.Updated)
	default:
		return raw, nil
	}
	read, err := plugin.EncodeResult(result, name)
	if err != nil {
		return nil, err
	}
	var ev, from map[string]any
	for _, m := range []struct {
		raw  []byte
		into *map[string]any
	}{{raw, &ev}, {read, &from}} {
		dec := json.NewDecoder(bytes.NewReader(m.raw))
		dec.UseNumber()
		if err := dec.Decode(m.into); err != nil {
			return nil, err
		}
	}
	threads, _ := ev["threadList"].(map[string]any)
	addMissing(threads[name], from)
	return json.Marshal(ev)
}

// addMissing gives to what from has and it has not, in the objects and lists within them too.
// A number that protojson writes as text, an int64, becomes one. What the two have of
// different kinds stays as it is.
func addMissing(to, from any) {
	switch from := from.(type) {
	case map[string]any:
		to, ok := to.(map[string]any)
		if !ok {
			return
		}
		for name, value := range from {
			_, number := value.(json.Number)
			if _, text := to[name].(string); to[name] == nil || number && text {
				to[name] = value
			} else {
				addMissing(to[name], value)
			}
		}
	case []any:
		if to, ok := to.([]any); ok && len(to) == len(from) {
			for i := range from {
				addMissing(to[i], from[i])
			}
		}
	}
}

// Feed implements plugin.EventFeed.
func (f PluginFeed) Feed(ctx context.Context, sources []string, send func(plugin.FeedEvent)) error {
	srcs, err := f.selectPluginSources(sources)
	if err != nil {
		return err
	}
	go func() {
		err := f.events.stream(ctx, srcs, 0, streamOut{send: func(kind v1.EventSource, ev *v1.Event, snapshot bool) error {
			if ev == nil {
				return nil
			}
			if fe, ok := f.encode(kind, ev, snapshot); ok {
				send(fe)
			}
			return nil
		}})
		if err != nil {
			f.log.Warn("plugin feed ended", "err", err)
		}
	}()
	return nil
}

// Snapshot implements plugin.EventFeed.
func (f PluginFeed) Snapshot(ctx context.Context, source string) []plugin.FeedEvent {
	srcs, err := f.selectPluginSources([]string{source})
	if err != nil {
		return nil
	}
	var out []plugin.FeedEvent
	for _, s := range srcs {
		for _, ev := range s.snapshot(ctx) {
			ev.Epoch = f.events.deps.Epoch
			if fe, ok := f.encode(s.kind(), ev, true); ok {
				out = append(out, fe)
			}
		}
	}
	return out
}

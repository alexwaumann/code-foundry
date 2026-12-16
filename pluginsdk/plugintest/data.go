package plugintest

import (
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"strconv"
	"strings"

	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The app's resources (pluginsdk/data.go): the fake has what the test gives it, in
// Options.Data for Init and with SetData later, which a plugin's watches then hear. Like the
// host it refuses a resource that only a page can use, one that cannot be watched and an
// unknown path of a selection, answers with the selected fields alone, and tells a watch only
// when those changed. It does not rewrite arguments: give the ones that the plugin gives.

func init() { HostCapabilities = append(HostCapabilities, pluginsdk.DataCapability) }

// Data is what a resource answers for some arguments: DataOf or DataError makes one.
type Data struct {
	key   dataKey
	value pluginsdk.DataValue
}

type dataKey struct{ resource, args string }

// DataOf is the value of resource for args:
//
//	h.SetData(plugintest.DataOf(pageapi.PRBranch, args, pageapi.GetBranchPullRequestsResponse{…}))
func DataOf[A, R any](resource pageapi.Readable[A, R], args A, value R) Data {
	raw, err := json.Marshal(value)
	if err != nil {
		panic(fmt.Sprintf("plugintest: %s: %v", resource.Declaration().Name, err))
	}
	return Data{key: keyOf(resource, args), value: pluginsdk.DataValue{Data: raw}}
}

// DataError makes resource fail for args. As in the app, a watch keeps the value from before
// beside a failure that says nothing against it (pluginsdk.Update.Kept), and no read has it.
func DataError[A, R any](resource pageapi.Readable[A, R], args A, code pageapi.ErrorCode, text string) Data {
	return Data{key: keyOf(resource, args), value: pluginsdk.DataValue{Error: text, Code: code}}
}

func keyOf[A, R any](resource pageapi.Readable[A, R], args A) dataKey {
	raw, err := json.Marshal(args)
	if err != nil {
		panic(fmt.Sprintf("plugintest: the arguments of %s: %v", resource.Declaration().Name, err))
	}
	return dataKey{resource.Declaration().Name, string(raw)}
}

// dataState is the fake's resources and the plugin's watches. Guarded by Host.mu.
type dataState struct {
	values  map[dataKey]pluginsdk.DataValue
	watches map[string]*dataWatch
	next    int
}

type dataWatch struct {
	params pluginsdk.DataParams
	heard  *pluginsdk.DataValue
}

// SetData sets what a resource answers from now on, and tells the plugin's watches of it.
func (h *Host) SetData(d Data) {
	h.record(func() {
		if h.data.values == nil {
			h.data.values = map[dataKey]pluginsdk.DataValue{}
		}
		v := d.value
		if v.Error != "" && v.Code.KeepsValue() {
			v.Data = h.data.values[d.key].Data
		}
		h.data.values[d.key] = v
	})
}

// DataWatches are the watches that the plugin has now, in no order: a surface that closed has
// none left.
func (h *Host) DataWatches() []pluginsdk.DataParams {
	h.mu.Lock()
	defer h.mu.Unlock()
	var out []pluginsdk.DataParams
	for _, w := range h.data.watches {
		out = append(out, w.params)
	}
	return out
}

func (h *Host) handleData(ctx context.Context, method string, params json.RawMessage) (any, bool, error) {
	switch method {
	case pluginsdk.MethodDataRead, pluginsdk.MethodDataWatch:
		p, err := decode[pluginsdk.DataParams](params)
		if err == nil {
			err = checkData(p, method == pluginsdk.MethodDataWatch)
		}
		if err != nil {
			return nil, true, err
		}
		if method == pluginsdk.MethodDataWatch {
			return h.watchData(p), true, nil
		}
		h.mu.Lock()
		v := h.dataOf(p)
		h.mu.Unlock()
		if v.Error != "" {
			return nil, true, pluginsdk.DataError(v.Code, v.Error)
		}
		return v, true, nil
	case pluginsdk.MethodDataNext, pluginsdk.MethodDataUnwatch:
		ref, err := decode[pluginsdk.DataWatchRef](params)
		if err != nil {
			return nil, true, err
		}
		if method == pluginsdk.MethodDataUnwatch {
			h.record(func() { delete(h.data.watches, ref.Watch) })
			return struct{}{}, true, nil
		}
		v, err := h.nextData(ctx, ref.Watch)
		return v, true, err
	}
	return nil, false, nil
}

func checkData(p pluginsdk.DataParams, watch bool) error {
	op, err := pageapi.Resource(p.Resource, watch)
	if err != nil {
		return pluginsdk.DataError(pageapi.CodeOf(err), err.Error())
	}
	paths := op.Paths()
	for _, path := range p.Select {
		if !slices.Contains(paths, path) {
			return pluginsdk.DataError(pageapi.Invalid, fmt.Sprintf("%s has no field %q to select", op.Name, path))
		}
	}
	return nil
}

func (h *Host) watchData(p pluginsdk.DataParams) pluginsdk.DataWatchRef {
	var id string
	h.record(func() {
		h.data.next++
		id = "watch-" + strconv.Itoa(h.data.next)
		if h.data.watches == nil {
			h.data.watches = map[string]*dataWatch{}
		}
		h.data.watches[id] = &dataWatch{params: p}
	})
	return pluginsdk.DataWatchRef{Watch: id}
}

// nextData waits for a value that the watch has not heard.
func (h *Host) nextData(ctx context.Context, id string) (pluginsdk.DataValue, error) {
	for {
		h.mu.Lock()
		w, ok := h.data.watches[id]
		if !ok {
			h.mu.Unlock()
			return pluginsdk.DataValue{}, pluginsdk.DataError(pageapi.NotFound, fmt.Sprintf("there is no watch %q", id))
		}
		v, changed := h.dataOf(w.params), h.changed
		if w.heard == nil || !reflect.DeepEqual(*w.heard, v) {
			w.heard = &v
			h.mu.Unlock()
			return v, nil
		}
		h.mu.Unlock()
		select {
		case <-changed:
		case <-ctx.Done():
			return pluginsdk.DataValue{}, ctx.Err()
		}
	}
}

// dataOf is what p gets now. Caller holds h.mu.
func (h *Host) dataOf(p pluginsdk.DataParams) pluginsdk.DataValue {
	v, ok := h.data.values[dataKey{p.Resource, string(p.Args)}]
	if !ok {
		return pluginsdk.DataValue{Code: pageapi.NotFound, Error: fmt.Sprintf("plugintest has no %s for %s: give it with SetData", p.Resource, p.Args)}
	}
	if v.Data == nil || len(p.Select) == 0 {
		return v
	}
	var whole any
	if err := json.Unmarshal(v.Data, &whole); err != nil {
		return pluginsdk.DataValue{Code: pageapi.Failed, Error: err.Error()}
	}
	raw, err := json.Marshal(selected(whole, p.Select))
	if err != nil {
		return pluginsdk.DataValue{Code: pageapi.Failed, Error: err.Error()}
	}
	return pluginsdk.DataValue{Data: raw, Error: v.Error, Code: v.Code}
}

// selected is what paths name of v. "" is all of it.
func selected(v any, paths []string) any {
	if slices.Contains(paths, "") {
		return v
	}
	switch v := v.(type) {
	case []any:
		out := make([]any, len(v))
		for i, e := range v {
			out[i] = selected(e, paths)
		}
		return out
	case map[string]any:
		below := map[string][]string{}
		for _, p := range paths {
			name, rest, _ := strings.Cut(p, ".")
			below[name] = append(below[name], rest)
		}
		out := map[string]any{}
		for name, rest := range below {
			if member, ok := v[name]; ok {
				out[name] = selected(member, rest)
			}
		}
		return out
	}
	return v
}

package api

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"github.com/alexwaumann/code-foundry/pluginsdk/ui"
)

var _ command.PluginPageBackend = (*Plugin)(nil)
var _ command.PluginTabBackend = (*Plugin)(nil)

func (h *Plugin) OpenPluginTab(ctx context.Context, ref *v1.SurfaceRef, pane string, focus bool, by string) (command.Result, error) {
	if err := h.needSurfaces(); err != nil {
		return command.Result{}, err
	}
	result, err := h.surfaces.OpenPluginTab(ctx, surfaceRefFromProto(ref), plugin.Placement{Pane: pane, Focus: focus, By: by})
	if err != nil {
		return command.Result{}, pluginError(err)
	}
	return result.CommandResult(ref.Surface), nil
}

// A safe projection of what the page can see. Keep the model as JSON, even
// for scalar models and integers outside JavaScript's safe integer range.
// No HTML, files, preferences, draft, or live document handle goes out.
type inspectedPage struct {
	Details   *ui.PageDetails     `json:"details,omitempty"`
	Kind      string              `json:"kind"`
	Key       string              `json:"key,omitempty"`
	Entry     string              `json:"entry,omitempty"`
	Title     string              `json:"title,omitempty"`
	Model     json.RawMessage     `json:"model"`
	Actions   []string            `json:"actions,omitempty"`
	Requests  []string            `json:"requests,omitempty"`
	Events    []string            `json:"events,omitempty"`
	Reads     []string            `json:"reads,omitempty"`
	Commands  []string            `json:"commands,omitempty"`
	Arguments map[string][]string `json:"arguments,omitempty"`
}

type pageReport struct {
	Instance string `json:"instance"`
	Version  uint64 `json:"version"`
	// PageErrors is what the page that the app shows did not catch.
	PageErrors []uncaughtError `json:"pageErrors,omitempty"`
	*inspectedPage
	Read     string          `json:"read,omitempty"`
	Invoke   string          `json:"invoke,omitempty"`
	Request  string          `json:"request,omitempty"`
	Snapshot string          `json:"snapshot,omitempty"`
	Data     json.RawMessage `json:"data,omitempty"`
	Asked    bool            `json:"asked,omitempty"`
	Message  string          `json:"message,omitempty"`
	ExitCode int             `json:"exitCode,omitempty"`
}

type uncaughtError struct {
	Message string `json:"message"`
	Failed  bool   `json:"failed,omitempty"`
	Count   int32  `json:"count"`
}

func inspectPage(v *plugin.SurfaceView) (*inspectedPage, error) {
	if f := v.Frontend; f != nil {
		p := &inspectedPage{
			Kind: "frontend", Entry: f.Entry, Model: f.Context, Actions: f.Actions,
			Events: f.Events, Reads: f.Reads, Commands: f.Commands, Arguments: map[string][]string{},
		}
		for _, names := range [][]string{f.Reads, f.Commands} {
			for _, name := range names {
				if op, ok := pageapi.Lookup(name); ok && len(op.Args()) > 0 {
					p.Arguments[name] = pageapi.Names(op.Args())
				}
			}
		}
		return p, nil
	}
	var body struct {
		Page *ui.Page `json:"page"`
	}
	if err := json.Unmarshal(v.JSON, &body); err != nil {
		return nil, fmt.Errorf("read page model: %w", err)
	}
	if body.Page == nil {
		return nil, command.Failed(errors.New("this view has no custom page. Use plugin surface without --model to inspect its elements"))
	}
	p := body.Page
	out := &inspectedPage{Kind: "inline", Details: p.Details, Key: p.Key, Title: p.Title, Model: p.Model, Actions: p.Actions}
	if p.Details != nil {
		out.Requests = p.Details.Requests
		out.Details.Requests = nil // expose the names once, alongside actions
	}
	if p.Packaged {
		out.Kind = "packaged"
		if v.PageAssets != nil {
			out.Entry = v.PageAssets.Entry
		}
	}
	return out, nil
}

// RunPluginPage is the daemon-side implementation of plugin surface's
// inspection flags and plugin act --invoke or --request. Keep the watch alive until the
// request completes, including for a surface no window has ever opened.
func (h *Plugin) RunPluginPage(ctx context.Context, q command.PluginPageRequest) (command.Result, error) {
	var out pageReport
	_, err := h.getSurface(ctx, connect.NewRequest(q.Surface), func(state *v1.SurfaceState, v *plugin.SurfaceView) error {
		if v == nil || v.HostRendered || state.GetPhase() != v1.SurfacePhase_SURFACE_PHASE_LIVE || state.GetInstance() != v.Instance {
			return command.Failed(errors.New(cmp.Or(state.GetMessage(), "the plugin has no live page")))
		}
		if q.Version != 0 && q.Version != v.Version {
			return command.Failed(fmt.Errorf("page version %d is stale (current version %d)", q.Version, v.Version))
		}
		out.Instance, out.Version = v.Instance, v.Version
		if q.Request != "" {
			out.Request = q.Request
			data, err := h.surfaces.RequestPageBackend(ctx, v.PreferencesID, pluginsdk.PageRequest{
				Instance: v.Instance, Version: v.Version, Name: q.Request, Input: json.RawMessage(q.ArgsJSON),
			})
			if err != nil {
				return pluginError(err)
			}
			out.Data = data
			return nil
		}
		if q.Read == "" && q.Invoke == "" && q.Snapshot == "" {
			for _, e := range state.GetPageErrors() {
				out.PageErrors = append(out.PageErrors, uncaughtError{Message: e.GetMessage(), Failed: e.GetFailed(), Count: e.GetCount()})
			}
			page, err := inspectPage(v)
			out.inspectedPage = page
			return err
		}
		if v.Frontend == nil || v.PreferencesID == "" {
			return command.Failed(errors.New("direct host operations require a frontend-only page. Use plugin act --key for an executable plugin"))
		}
		if q.Snapshot != "" {
			events, err := h.surfaces.FrontendSnapshot(ctx, v.Instance, v.Version, v.PreferencesID, q.Snapshot)
			if err != nil {
				return pluginError(err)
			}
			out.Snapshot = q.Snapshot
			out.Data, err = json.Marshal(events)
			return err
		}
		r, err := h.surfaces.CallFrontend(ctx, plugin.FrontendCall{
			Instance: v.Instance, Version: v.Version, Binding: v.PreferencesID,
			Command: cmp.Or(q.Read, q.Invoke), ArgsJSON: q.ArgsJSON, Select: q.Select, ReadOnly: q.Read != "", Yes: q.Yes,
		})
		if err != nil {
			return pluginError(err)
		}
		out.Read, out.Invoke = q.Read, q.Invoke
		out.Asked, out.Message, out.ExitCode = r.Asked, r.Message, r.ExitCode
		// What the operation declares, as its page gets it.
		out.Data = r.JSON
		return nil
	})
	if err != nil {
		return command.Result{}, err
	}
	data, err := json.Marshal(out)
	if err != nil {
		return command.Result{}, fmt.Errorf("encode plugin page: %w", err)
	}
	return command.Result{JSON: out, Message: string(data), ExitCode: out.ExitCode}, nil
}

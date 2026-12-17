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
	Details *pageDetails `json:"details,omitempty"`
	// Kind is "packaged" for a page with an executable, "frontend" for one without.
	Kind      string              `json:"kind"`
	Key       string              `json:"key,omitempty"`
	Entry     string              `json:"entry,omitempty"`
	Title     string              `json:"title,omitempty"`
	Model     json.RawMessage     `json:"model"`
	Actions   []string            `json:"actions,omitempty"`
	Requests  []string            `json:"requests,omitempty"`
	Reads     []string            `json:"reads,omitempty"`
	Commands  []string            `json:"commands,omitempty"`
	Arguments map[string][]string `json:"arguments,omitempty"`
}

// pageDetails is what the app shows of a page outside its document.
type pageDetails struct {
	Summary string            `json:"summary,omitempty"`
	Labels  map[string]string `json:"labels"`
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
	var page struct {
		Key, Title, Summary string
		Model               json.RawMessage
		Actions             []pluginsdk.PageAction
		Requests            []string
	}
	if err := json.Unmarshal(v.JSON, &page); err != nil {
		return nil, fmt.Errorf("read page model: %w", err)
	}
	p := &inspectedPage{Kind: "packaged", Requests: page.Requests}
	labels := make(map[string]string, len(page.Actions))
	for _, a := range page.Actions {
		p.Actions = append(p.Actions, a.Key)
		labels[a.Key] = a.Label
	}
	f := v.Frontend
	if f == nil {
		p.Key, p.Title, p.Model = page.Key, page.Title, page.Model
		p.Details = &pageDetails{Summary: page.Summary, Labels: labels}
		if v.PageAssets != nil {
			p.Entry = v.PageAssets.Entry
		}
		return p, nil
	}
	p.Kind, p.Entry, p.Model, p.Reads, p.Commands, p.Arguments = "frontend", f.Entry, f.Context, f.Reads, f.Commands, map[string][]string{}
	for _, names := range [][]string{f.Reads, f.Commands} {
		for _, name := range names {
			if op, ok := pageapi.Lookup(name); ok && len(op.Args()) > 0 {
				p.Arguments[name] = pageapi.Names(op.Args())
			}
		}
	}
	return p, nil
}

// RunPluginPage is the daemon-side implementation of plugin surface's
// inspection flags and plugin act --invoke or --request. Keep the watch alive until the
// request completes, including for a surface no window has ever opened.
func (h *Plugin) RunPluginPage(ctx context.Context, q command.PluginPageRequest) (command.Result, error) {
	var out pageReport
	_, err := h.getSurface(ctx, connect.NewRequest(q.Surface), func(state *v1.SurfaceState, v *plugin.SurfaceView) error {
		if v == nil || state.GetPhase() != v1.SurfacePhase_SURFACE_PHASE_LIVE || state.GetInstance() != v.Instance {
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
				Context: plugin.UiContextOf(contextFromProto(q.Surface.GetRef().GetContext())),
			})
			if err != nil {
				return pluginError(err)
			}
			out.Data = data
			return nil
		}
		if q.Read == "" && q.Invoke == "" {
			for _, e := range state.GetPageErrors() {
				out.PageErrors = append(out.PageErrors, uncaughtError{Message: e.GetMessage(), Failed: e.GetFailed(), Count: e.GetCount()})
			}
			page, err := inspectPage(v)
			out.inspectedPage = page
			return err
		}
		if v.Frontend == nil || v.PreferencesID == "" {
			return command.Failed(errors.New("direct host operations require a frontend-only page. Use plugin act <plugin> <surface> <action> for an executable plugin"))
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

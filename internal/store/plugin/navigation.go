package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// location is resolved before placing a tab and again when its watch
// starts. Restoring a saved layout never bypasses the current manifest.
type location struct {
	spec  pluginsdk.SurfaceSpec
	scope string
	model pluginsdk.UiContext
	// gallery is a Gallery tab's, for a gallery target; nil for another.
	gallery *pageGallery
	facts   map[string]json.RawMessage
}

func (m *Manager) locate(ref SurfaceRef) (location, error) {
	var l location
	p, ok := m.Snapshot().Plugin(ref.Plugin)
	if !ok {
		return l, fmt.Errorf("%w: no plugin %q", ErrNotFound, ref.Plugin)
	}
	spec, ok := surfaceSpec(p, ref.Surface)
	if !ok {
		return l, fmt.Errorf("%w: plugin %s has no surface %q", ErrNotFound, ref.Plugin, ref.Surface)
	}
	if !p.Enabled {
		return l, fmt.Errorf("%w: plugin %s is disabled", ErrFailedPrecondition, ref.Plugin)
	}
	l.spec = spec
	target := ref.Target
	if target == "" {
		scope, model, why := m.scopeOf(spec, ref.Context)
		if why != "" {
			return l, fmt.Errorf("%w: %s %s is not available here: %s", ErrFailedPrecondition, ref.Plugin, ref.Surface, why)
		}
		l.scope, l.model = scope, model
		// Freeze a linked PR shortcut at open time, even if the thread's
		// first PR later changes.
		if spec.Scope == pluginsdk.ScopePR {
			target = scope
		}
	}
	if word, tab, ok := strings.Cut(target, ":"); ok && word == string(scopeGallery) && spec.Provides == hostkit.ViewFile {
		scope, model, gallery, err := m.gallery(spec, tab, tabView{tab: ref.Tab, kind: SurfaceKind(ref.Plugin, ref.Surface)})
		if err != nil {
			return l, err
		}
		l.scope, l.model, l.gallery = scope, model, gallery
	} else if target != "" {
		scope, model, err := m.target(spec, target, ref.Context, tabView{tab: ref.Tab, kind: SurfaceKind(ref.Plugin, ref.Surface)})
		if err != nil {
			return l, err
		}
		l.scope, l.model = scope, model
	}
	pred, err := m.predicate(spec.When)
	if err != nil {
		return l, fmt.Errorf("%w: %s %s: its when clause does not compile: %v", ErrFailedPrecondition, ref.Plugin, ref.Surface, err)
	}
	if a := m.evalPredicate(pred, ref.Context); !a.ok {
		return l, fmt.Errorf("%w: %s %s is not available here: %s", ErrFailedPrecondition, ref.Plugin, ref.Surface, a.reason)
	}
	l.facts = m.factsJSON(pred, ref.Context)
	return l, nil
}

// OpenPluginTab is shared by direct deep links, linked PR shortcuts and
// a page opening another surface of its own plugin.
func (m *Manager) OpenPluginTab(ctx context.Context, ref SurfaceRef, at Placement) (ShowResult, error) {
	tb, err := m.surfaceTab(ref)
	if err != nil {
		return ShowResult{}, err
	}
	return m.placeTab(ctx, tb, at)
}

func (m *Manager) surfaceTab(ref SurfaceRef) (*layout.Tab, error) {
	l, err := m.locate(ref)
	// Before err, which without a target asks for one that no tab takes.
	if l.spec.Scope == pluginsdk.ScopeFile {
		return nil, fmt.Errorf("%w: a file surface has no tab of its own: it draws the app's File tabs once it is chosen in Settings, and file.open opens one", ErrFailedPrecondition)
	}
	// A view's built-in is the app's own view, in that view's tab, as showCommands has it. Before
	// err too, which for a pull request's surface asks for a target.
	if kind := m.builtIn[ref.Plugin][ref.Surface]; kind != "" {
		role, _ := hostkit.ViewRoleNamed(kind)
		return nil, fmt.Errorf("%w: %s.%s is the app's own %s, with no tab of its own: %s opens it", ErrFailedPrecondition, ref.Plugin, ref.Surface, strings.ToLower(role.Title), role.Opens)
	}
	if err != nil {
		return nil, err
	}
	tb := &layout.Tab{Kind: SurfaceKind(ref.Plugin, ref.Surface), Title: l.spec.Title}
	if l.model.Repo != "" || l.model.Item != "" {
		tb.Params = map[string]string{"scope": l.scope}
		tb.Thread = ref.Context.ActiveThreadID
		if tb.Thread != "" {
			if th, ok := m.factEnv(ref.Context).thread(); !ok || th.Archived {
				return nil, fmt.Errorf("%w: the linked thread is unavailable", ErrFailedPrecondition)
			}
		}
		if l.model.Repo != "" {
			tb.Params["scope"] = prID(l.model)
			tb.Title = fmt.Sprintf("%s #%d", tb.Title, l.model.Number)
		} else {
			tb.Title += " · " + l.model.Item
		}
	} else if threadScoped(l.spec.Scope) {
		tb.Thread = ref.Context.ActiveThreadID
	} else if l.spec.Scope != pluginsdk.ScopeGlobal {
		return nil, fmt.Errorf("%w: use the surface's show command for %s tabs", ErrFailedPrecondition, l.spec.Scope)
	}
	return tb, nil
}

func (m *Manager) placeTab(ctx context.Context, tb *layout.Tab, at Placement) (ShowResult, error) {
	if m.opts.Tabs == nil {
		return ShowResult{}, fmt.Errorf("%w: no layout available", ErrFailedPrecondition)
	}
	r, rev, err := m.opts.Tabs.OpenTab(ctx, tb, at)
	if err != nil {
		return ShowResult{}, fmt.Errorf("%w: could not open tab: %w", ErrFailedPrecondition, err)
	}
	thread := tb.Thread
	if r.Existing {
		thread = r.ExistingThread
	}
	return ShowResult{Thread: thread, Space: r.Space, Pane: r.Pane, Tab: r.Tab, Existing: r.Existing, Focused: at.Focus, Revision: rev}, nil
}

// openSurface is plugin.open, which the manager answers itself: a plugin's page opens a view of
// its own, and an HTML page the one of the plugin that it names.
func openSurface() Provider {
	op := pageapi.PluginOpen.Operation
	return Provider{op: op, act: func(m *Manager, call pageCall) (*PageAction, error) {
		a, err := checkedArgs(op, call, func(a *pageapi.PluginOpenArgs) error {
			switch {
			case call.plugin != "" && a.Plugin != "":
				return errors.New("a plugin's page opens its own views: leave plugin out")
			case call.plugin == "" && a.Plugin == "":
				return errors.New("plugin is required: the plugin whose view it opens")
			}
			if a.View == "" {
				return errors.New("a view id is required")
			}
			if a.Repo == "" && a.Number == 0 {
				return nil
			}
			repo, err := gh.NormalizeSlug(a.Repo)
			if err != nil || a.Number <= 0 || a.Item != "" {
				return errors.New("expected a repository and positive number without an item")
			}
			a.Repo = repo
			return nil
		})
		if err != nil {
			return nil, err
		}
		ref := SurfaceRef{Plugin: call.plugin, Surface: a.View, Context: command.Context{ActiveThreadID: call.thread, Origin: command.OriginPlugin}}
		if call.plugin == "" {
			ref.Plugin, ref.Context.Origin = a.Plugin, command.OriginPage
		}
		switch {
		case a.Repo != "":
			ref.Target = fmt.Sprintf("pr:%s#%d", a.Repo, a.Number)
		case a.Item != "":
			ref.Target = "item:" + a.Item
		}
		return &PageAction{key: keyOf(op, a), step: func(ctx context.Context, by actionCaller) (stepResult, error) {
			ref := ref
			if call.plugin == "" {
				// An HTML page's tab is for the thread it acts for: one of its owners and live, or none.
				ref.Context.ActiveThreadID = by.context.ActiveThreadID
			}
			tb, err := m.surfaceTab(ref)
			if err != nil {
				return stepResult{}, err
			}
			return m.openedTab(ctx, op, by, tb, false)
		}}, nil
	}}
}

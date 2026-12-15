package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// location is resolved before placing a tab and again when its watch
// starts. Restoring a saved layout never bypasses the current manifest.
type location struct {
	spec  pluginsdk.SurfaceSpec
	scope string
	model pluginsdk.UiContext
	facts map[string]json.RawMessage
}

var itemID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)

func parseTarget(scope, target string) (pluginsdk.UiContext, error) {
	var model pluginsdk.UiContext
	kind, value, ok := strings.Cut(target, ":")
	if !ok || scope != kind {
		return model, fmt.Errorf("%w: target does not match %s surface", ErrInvalidArgument, scope)
	}
	switch kind {
	case pluginsdk.ScopeItem:
		if !itemID.MatchString(value) {
			return model, fmt.Errorf("%w: expected an item id of 1 to 128 letters, digits, dots, underscores or hyphens starting with a letter or digit", ErrInvalidArgument)
		}
		model.Item = value
	case pluginsdk.ScopePR:
		slug, raw, found := strings.Cut(value, "#")
		repo, err := gh.NormalizeSlug(slug)
		n, parseErr := strconv.ParseInt(raw, 10, 32)
		if !found || err != nil || parseErr != nil || n < 1 || strconv.FormatInt(n, 10) != raw {
			return model, fmt.Errorf("%w: expected owner/name and a positive pull request number", ErrInvalidArgument)
		}
		model.Repo, model.Number = repo, int32(n)
	case pluginsdk.ScopeFile:
		if err := checkFilePath(value); err != nil {
			return model, err
		}
		model.Path = value
	default:
		return model, fmt.Errorf("%w: a %s surface takes no target", ErrInvalidArgument, scope)
	}
	return model, nil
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
	if target != "" && p.Manifest.UIVersion != pluginsdk.UIVersion {
		return l, fmt.Errorf("%w: parameterized tabs require UI 2", ErrFailedPrecondition)
	}
	if target == "" {
		scope, model, why := m.scopeOf(spec, ref.Context)
		if why != "" {
			return l, fmt.Errorf("%w: %s %s is not available here: %s", ErrFailedPrecondition, ref.Plugin, ref.Surface, why)
		}
		l.scope, l.model = scope, model
		// Freeze a linked PR shortcut at open time, even if the thread's
		// first PR later changes. Older surfaces keep their original contract.
		if spec.Scope == pluginsdk.ScopePR && p.Manifest.UIVersion == pluginsdk.UIVersion {
			target = scope
		}
	}
	if target != "" {
		model, err := parseTarget(spec.Scope, target)
		if err != nil {
			return l, err
		}
		l.model, l.scope = model, target
		if model.Repo != "" {
			l.scope = fmt.Sprintf("pr:%s#%d", model.Repo, model.Number)
		}
		if model.Path != "" {
			if l.scope, l.model, err = m.fileSurface(model.Path, ref.Context); err != nil {
				return l, err
			}
		}
	}
	pred, err := m.predicate(spec.When)
	if err != nil {
		return l, fmt.Errorf("%w: %s %s: its when clause does not compile: %v", ErrFailedPrecondition, ref.Plugin, ref.Surface, err)
	}
	if a := m.evalPredicate(pred, ref.Context); !a.ok {
		return l, fmt.Errorf("%w: %s %s is not available here: %s", ErrFailedPrecondition, ref.Plugin, ref.Surface, a.reason)
	}
	l.facts = m.factsJSON(pred, ref.Context)
	if spec.Scope == pluginsdk.ScopePR {
		var pr PullRequestRef
		if l.model.Repo != "" {
			pr = PullRequestRef{Slug: l.model.Repo, Number: int(l.model.Number), URL: fmt.Sprintf("https://github.com/%s/pull/%d", l.model.Repo, l.model.Number)}
		} else {
			pr, _ = m.factEnv(ref.Context).pullRequest()
		}
		if l.facts == nil {
			l.facts = map[string]json.RawMessage{}
		}
		l.facts["pr"], _ = json.Marshal(map[string]any{"repo": pr.Slug, "number": pr.Number, "url": pr.URL})
	}
	return l, nil
}

// OpenPluginTab is shared by direct deep links, linked PR shortcuts and
// a page opening another surface of its own plugin.
func (m *Manager) OpenPluginTab(ctx context.Context, ref SurfaceRef, pane string, focus bool) (ShowResult, error) {
	tb, err := m.surfaceTab(ref)
	if err != nil {
		return ShowResult{}, err
	}
	return m.placeTab(ctx, tb, pane, focus)
}

func (m *Manager) surfaceTab(ref SurfaceRef) (*layout.Tab, error) {
	l, err := m.locate(ref)
	// Before err, which without a target asks for one that no tab takes.
	if l.spec.Scope == pluginsdk.ScopeFile {
		return nil, fmt.Errorf("%w: a file surface has no tab of its own: it draws the app's File tabs once it is chosen in Settings, and view.open.file opens one", ErrFailedPrecondition)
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

func (m *Manager) placeTab(ctx context.Context, tb *layout.Tab, pane string, focus bool) (ShowResult, error) {
	if m.opts.Tabs == nil {
		return ShowResult{}, fmt.Errorf("%w: no layout available", ErrFailedPrecondition)
	}
	r, err := m.opts.Tabs.OpenTab(ctx, tb, pane, focus)
	if err != nil {
		return ShowResult{}, fmt.Errorf("%w: could not open tab: %w", ErrFailedPrecondition, err)
	}
	thread := tb.Thread
	if r.Existing {
		thread = r.ExistingThread
	}
	return ShowResult{Thread: thread, Space: r.Space, Pane: r.Pane, Tab: r.Tab, Existing: r.Existing, Focused: focus}, nil
}

// openSurface is surface.open, which the manager answers itself since it is about the plugin
// whose page calls: the surface, the tab's thread and the pane are never another's.
func openSurface() Provider {
	op := pageapi.SurfaceOpen.Operation
	return Provider{op: op, act: func(m *Manager, call pageCall) (*PageAction, error) {
		a, err := checkedArgs(op, call, func(a *pageapi.SurfaceOpenArgs) error {
			if a.Surface == "" {
				return errors.New("a surface id is required")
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
		ref := SurfaceRef{Plugin: call.plugin, Surface: a.Surface, Context: command.Context{ActiveThreadID: call.thread, Origin: command.OriginPlugin}}
		switch {
		case a.Repo != "":
			ref.Target = fmt.Sprintf("pr:%s#%d", a.Repo, a.Number)
		case a.Item != "":
			ref.Target = "item:" + a.Item
		}
		return &PageAction{key: keyOf(op, a), step: func(ctx context.Context, by actionCaller) (stepResult, error) {
			tb, err := m.surfaceTab(ref)
			if err != nil {
				return stepResult{}, err
			}
			return m.openedTab(ctx, op, by, tb)
		}}, nil
	}}
}

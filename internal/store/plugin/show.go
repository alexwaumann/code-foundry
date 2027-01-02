package plugin

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"sync"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Availability in the command registry: a manifest command's when clause is its When,
// and every surface gets plugin.<name>.show.<surface>, whose availability is the
// surface's. CommandService.List carries both to the GUI (and the CLI), so the GUI
// learns which plugin tabs a selection offers from the command list it already syncs.

// TabOpener opens a tab in the window shell's layout. The daemon adapts the layout store. It gives
// the layout's revision with the tab where it is: the commit's, or the layout's as it is when the
// tab was there already.
type TabOpener interface {
	OpenTab(ctx context.Context, tb *layout.Tab, at Placement) (layout.Result, uint64, error)
}

// Placement is how a tab opens.
type Placement struct {
	// Pane is where (a pane's "+" menu). Without one the placement rules say where, and a tab
	// of the same identity that is open is shown where it is.
	Pane string
	// Index, Edge and Size place it as layout.OpenSurface does: at Index in Pane's strip, or in a
	// new pane on Edge of Pane (of the whole pane area without one) that takes Size of the room.
	Index *int
	Edge  layout.Edge
	Size  float64
	// Focus takes the user's focus to the tab.
	Focus bool
	// Keyboard: with Focus, the windows move the keyboard there too (layout's
	// ApplyOptions.Keyboard): a call that is not a window's own controls.
	Keyboard bool
	// By is the thread that asked (layout.OpenSurface.By).
	By string
	// Merge: the tab has only the params that were asked for, and an open one keeps its others
	// (layout.OpenSurface.Merge).
	Merge bool
	// Own is the tab of the page that asks: one with the same identity is that tab, where it is
	// (layout.OpenSurface.Own).
	Own string
}

// ShowResult is a show command's JSON when it opened a tab, as plugin.open prints it.
type ShowResult = command.PluginTab

// threadScoped reports whether a surface of scope shows a thread's: its tab is linked to that
// thread (a pull request surface is the thread's pull request's).
func threadScoped(scope pageapi.PluginScope) bool {
	return scope == pluginsdk.ScopeThread || scope == pluginsdk.ScopePR
}

// ShowCommand is the name of the command that shows a surface.
func ShowCommand(plugin, surface string) string { return Prefix(plugin) + "show." + surface }

// SurfaceKind is a surface's GUI kind: plugin.<plugin>.<surface>. Its ShowView name is
// "panel." + the kind, with the context as a query (ShowViewName).
func SurfaceKind(plugin, surface string) string { return "plugin." + plugin + "." + surface }

// ShowViewName is the UiIntent.ShowView name a show command emits: panel.<kind>, plus
// "?thread=<id>", "?project=<id>", "?workspace=<id>" or "?worktree=<path>" when the surface's scope reads
// one (the GUI shows the tab in that selection's panel).
func ShowViewName(plugin, surface string, scope pageapi.PluginScope, uctx command.Context) string {
	name := "panel." + SurfaceKind(plugin, surface)
	q := url.Values{}
	switch scope {
	case pluginsdk.ScopeGlobal:
	case pluginsdk.ScopeProject:
		if uctx.ActiveProjectID != "" {
			q.Set("project", uctx.ActiveProjectID)
		}
	case pluginsdk.ScopeWorkspace:
		if uctx.ActiveWorkspaceID != "" {
			q.Set("workspace", uctx.ActiveWorkspaceID)
		}
	case pluginsdk.ScopeWorktree:
		if uctx.ActiveWorktreePath != "" {
			q.Set("worktree", uctx.ActiveWorktreePath)
		}
	default:
		if uctx.ActiveThreadID != "" {
			q.Set("thread", uctx.ActiveThreadID)
		}
	}
	if len(q) > 0 {
		name += "?" + q.Encode()
	}
	return name
}

// predicates caches compiled when clauses by source.
type predicates struct {
	mu sync.Mutex
	m  map[string]predResult
}

type predResult struct {
	p   *Predicate
	err error
}

// predicate compiles a when clause (cached); "" is nil, always true.
func (m *Manager) predicate(src string) (*Predicate, error) {
	if src == "" {
		return nil, nil
	}
	m.preds.mu.Lock()
	defer m.preds.mu.Unlock()
	if r, ok := m.preds.m[src]; ok {
		return r.p, r.err
	}
	if m.preds.m == nil {
		m.preds.m = map[string]predResult{}
	}
	p, err := CompilePredicate(src)
	m.preds.m[src] = predResult{p, err}
	return p, err
}

// predicateIssues are a manifest's when clauses that do not compile.
func (m *Manager) predicateIssues(mf pluginsdk.Manifest) []string {
	var out []string
	for i, c := range mf.Commands {
		if _, err := m.predicate(c.When); err != nil {
			out = append(out, fmt.Sprintf("commands[%d].when: %v (the command is never available)", i, err))
		}
	}
	for i, s := range mf.Surfaces {
		if _, err := m.predicate(s.When); err != nil {
			out = append(out, fmt.Sprintf("surfaces[%d].when: %v (the surface is never available)", i, err))
		}
	}
	return out
}

// commandWhen is a manifest command's When, WhyUnavailable and WhenUnknown; nils without a
// when clause.
func (m *Manager) commandWhen(src string) (func(command.Context) bool, func(command.Context) string, func(command.Context) bool) {
	if src == "" {
		return nil, nil, nil
	}
	p, err := m.predicate(src)
	if err != nil {
		why := "its when clause does not compile: " + err.Error()
		return func(command.Context) bool { return false }, func(command.Context) string { return why }, nil
	}
	return func(uctx command.Context) bool { return m.evalPredicate(p, uctx).ok },
		func(uctx command.Context) string { return m.evalPredicate(p, uctx).reason },
		func(uctx command.Context) bool { return m.evalPredicate(p, uctx).unknown }
}

// showCommands are a manifest's plugin.<name>.show.<surface> commands. A surface that is a view's
// built-in has none: the app's command for the view opens it (pr.dashboard.open, diff.open, ...),
// and a second "Show" row would open the same view as a tab of its own.
func (m *Manager) showCommands(name string, mf pluginsdk.Manifest) []command.Command {
	out := make([]command.Command, 0, len(mf.Surfaces))
	for _, s := range mf.Surfaces {
		if m.builtIn[name][s.ID] != "" {
			continue
		}
		spec := s
		if spec.Scope == "" {
			spec.Scope = pluginsdk.ScopeThread
		}
		var args []command.ArgSpec
		switch spec.Scope {
		case pluginsdk.ScopeThread, pluginsdk.ScopePR:
			args = []command.ArgSpec{{Name: "thread", Type: command.String, Context: command.ContextThread, ID: command.ThreadID,
				Description: "Thread id; the tab opens beside it without taking the user's focus" + command.IDHelp},
				{Name: "focus", Type: command.Bool, Description: "Also take the user's focus to the tab; only when the user asked to be taken there"}}
		case pluginsdk.ScopeProject:
			args = []command.ArgSpec{{Name: "project", Type: command.String, Context: command.ContextProject, Description: "Project id"}}
		case pluginsdk.ScopeWorkspace:
			args = []command.ArgSpec{{Name: "workspace", Type: command.String, Context: command.ContextWorkspace, Description: "Workspace id"}}
		case pluginsdk.ScopeWorktree:
			args = []command.ArgSpec{{Name: "worktree", Type: command.Path, Context: command.ContextWorktree, Description: "Worktree path"}}
		}
		args = append(args, command.ArgSpec{Name: "pane", Type: command.String, ID: command.PaneID,
			Description: "Open the tab in this pane (the pane's + menu); an open one is focused where it is" + command.IDHelp})
		// A thread's surface is a tab linked to the thread, placed by the layout's rules
		// (openSurfaceTab); the others go to the windows as before.
		as := "as a tab"
		if threadScoped(spec.Scope) {
			as = "as a tab linked to the thread, beside it by the app's placement rules (an open one is found, not doubled)"
		}
		out = append(out, command.Command{
			Name:  ShowCommand(name, spec.ID),
			Title: "Show " + spec.Title,
			Description: fmt.Sprintf("Open %s's %s surface %s (%s scope). Available where the surface is: "+
				"`code-foundry plugin check %s %s` prints its view.", displayName(mf), spec.Title, as, spec.Scope, name, spec.ID),
			Category:       displayName(mf),
			Args:           args,
			When:           func(uctx command.Context) bool { return m.surfaceAvailability(spec, uctx).ok },
			WhyUnavailable: func(uctx command.Context) string { return m.surfaceAvailability(spec, uctx).reason },
			WhenUnknown:    func(uctx command.Context) bool { return m.surfaceAvailability(spec, uctx).unknown },
			Run: func(ctx context.Context, uctx command.Context, a command.Args) (command.Result, error) {
				if m.opts.Tabs != nil && (threadScoped(spec.Scope) || a.String("pane") != "") {
					return m.openSurfaceTab(ctx, uctx, a, name, spec)
				}
				if m.opts.Emitter == nil {
					return command.Result{}, errors.New("no GUI to show it in")
				}
				view := ShowViewName(name, spec.ID, spec.Scope, uctx)
				return command.EmitTo(m.opts.Emitter, &v1.UiIntent{Intent: &v1.UiIntent_ShowView_{ShowView: &v1.UiIntent_ShowView{Name: view}}}).CLIResult(uctx), nil
			},
		})
	}
	return out
}

// openSurfaceTab is a show command with a layout for a thread or pull request surface, or for
// any surface given --pane: a tab of the surface, linked to the thread when the surface is a
// thread's, placed by the rules beside it like the view.open verbs', or in the pane given (a
// pane's "+" menu). Its identity is per surface and thread, or per target for UI 2 PRs. A
// surface of another scope opened in a pane is the space's one unlinked tab of it, as the
// window opens it. The user's own call focuses it; a thread's, a page's or a plugin's never
// does without --focus.
func (m *Manager) openSurfaceTab(ctx context.Context, uctx command.Context, a command.Args, name string, spec pluginsdk.SurfaceSpec) (command.Result, error) {
	thread := ""
	if threadScoped(spec.Scope) {
		thread = uctx.ActiveThreadID
	}
	focus := uctx.FromUser()
	if a.Given("focus") {
		focus = a.Bool("focus")
	}
	tb := &layout.Tab{Kind: SurfaceKind(name, spec.ID), Thread: thread, Title: spec.Title}
	at := Placement{Pane: a.String("pane"), Focus: focus, Keyboard: focus && !uctx.FromWindow(), By: uctx.AskingThread()}
	var out ShowResult
	var err error
	if spec.Scope == pluginsdk.ScopePR {
		out, err = m.OpenPluginTab(ctx, SurfaceRef{Plugin: name, Surface: spec.ID, Context: uctx}, at)
	} else {
		out, err = m.placeTab(ctx, tb, at)
	}
	if err != nil {
		return command.Result{}, err
	}
	return ShowCommandResult(out, spec.Title), nil
}

// ShowCommandResult is the result of a command that opened r, a tab of the surface titled title.
func ShowCommandResult(r ShowResult, title string) command.Result {
	verb := "opened"
	if r.Existing {
		verb = "found"
	}
	msg := fmt.Sprintf("%s %s as tab %s in pane %s", verb, title, r.Tab, r.Pane)
	switch {
	case r.Pane == "":
		msg = fmt.Sprintf("%s %s as tab %s beside thread %s", verb, title, r.Tab, r.Thread)
	case r.Thread != "":
		msg = fmt.Sprintf("%s %s for thread %s as tab %s in pane %s", verb, title, r.Thread, r.Tab, r.Pane)
	}
	res := command.Result{Message: msg, JSON: r}
	if !r.Focused {
		res.Message += " (the user's focus did not move)"
	} else if r.Tab != "" {
		// For the app's window alone: the keyboard goes into this tab's page (command.Result.LayoutTab).
		res.LayoutRevision, res.LayoutTab = int64(r.Revision), r.Tab
	}
	return res
}

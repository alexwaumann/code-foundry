package plugin

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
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
	l, err := m.locate(ref)
	// Before err, which without a target asks for one that no tab takes.
	if l.spec.Scope == pluginsdk.ScopeFile {
		return ShowResult{}, fmt.Errorf("%w: a file surface has no tab of its own: it draws the app's File tabs once it is chosen in Settings, and view.open.file opens one", ErrFailedPrecondition)
	}
	if err != nil {
		return ShowResult{}, err
	}
	tb := &layout.Tab{Kind: SurfaceKind(ref.Plugin, ref.Surface), Title: l.spec.Title}
	if l.model.Repo != "" || l.model.Item != "" {
		tb.Params = map[string]string{"scope": l.scope}
		tb.Thread = ref.Context.ActiveThreadID
		if tb.Thread != "" {
			if th, ok := m.factEnv(ref.Context).thread(); !ok || th.Archived {
				return ShowResult{}, fmt.Errorf("%w: the linked thread is unavailable", ErrFailedPrecondition)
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
		return ShowResult{}, fmt.Errorf("%w: use the surface's show command for %s tabs", ErrFailedPrecondition, l.spec.Scope)
	}
	return m.placeTab(ctx, tb, pane, focus)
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

// The caller can neither choose another installation nor supply an
// arbitrary tab, thread, pane, or layout operation.
func (m *Manager) navigate(ctx context.Context, g pageCaller, req FrontendCall) (FrontendResult, error) {
	caller := navigationCaller{plugin: g.in.plugin, thread: g.uctx.ThreadID, name: g.actor.frontend.manifest.DisplayNameOr()}
	return m.navigatePage(ctx, caller, g.op, req)
}

// The caller comes from the host. Only installed plugins can open their own
// surfaces or carry a linked thread. Artifact actions start with neither.
type navigationCaller struct{ plugin, thread, name string }

func (m *Manager) navigatePage(ctx context.Context, caller navigationCaller, op pageapi.Operation, req FrontendCall) (FrontendResult, error) {
	failed := func(why string) (FrontendResult, error) {
		return FrontendResult{}, fmt.Errorf("%w: %s", ErrInvalidArgument, why)
	}
	if req.ConfirmationID != "" {
		return failed("navigation has no confirmation")
	}
	var surface, repo, item, path, kind, link, head string
	var number int32
	fields, err := pageFields(req, op, map[string]any{
		"surface": &surface, "repo": &repo, "number": &number, "item": &item, "path": &path, "kind": &kind,
		"url": &link, "headSha": &head,
	})
	if err != nil {
		return FrontendResult{}, err
	}
	hasPR := fields["repo"] != nil || fields["number"] != nil
	var target string
	if hasPR {
		repo, err = gh.NormalizeSlug(repo)
		if err != nil || number <= 0 || fields["item"] != nil {
			return failed("expected a repository and positive number without an item")
		}
		target = fmt.Sprintf("pr:%s#%d", repo, number)
	} else if fields["item"] != nil {
		target = "item:" + item
	}
	var out ShowResult
	switch req.Command {
	case "surface.open":
		if caller.plugin == "" || surface == "" {
			return failed("a surface id is required")
		}
		ref := SurfaceRef{Plugin: caller.plugin, Surface: surface, Target: target, Context: command.Context{ActiveThreadID: caller.thread, Origin: command.OriginPlugin}}
		out, err = m.OpenPluginTab(ctx, ref, "", req.Interactive)
	case "pr.thread.link", "pr.thread.ask", "pr.thread.explain", "pr.thread.fix", "pr.thread.task":
		// This only opens the host's chooser. Neither a destination nor
		// a prompt crosses the page boundary, even on an approved call.
		if !req.Interactive || !hasPR {
			return failed("expected a user gesture and a pull request")
		}
		if req.Command == "pr.thread.task" {
			switch kind {
			case "checks", "review", "conversations", "conflicts", "behind", "review-request":
			default:
				return failed("expected a pull request task kind")
			}
		}
		raw, err := json.Marshal(struct {
			Repo   string `json:"repo"`
			Number int32  `json:"number"`
			Caller string `json:"caller"`
			Kind   string `json:"kind,omitempty"`
		}{repo, number, caller.name, kind})
		return FrontendResult{CommandResult: pluginsdk.CommandResult{JSON: raw}}, err
	case "pr.link.open", "pr.branch.copy":
		if !req.Interactive || !hasPR {
			return failed("expected a user gesture and a pull request")
		}
		return m.detailDestination(ctx, caller, req.Command, repo, number, link, head)
	case "pr.search.open":
		// Only the two host-built project searches. Resolve against the
		// current snapshot, without renewing a lease or trusting a page URL.
		if !req.Interactive || (kind != "open" && kind != "merged") {
			return failed("expected a user gesture and an open or merged project search")
		}
		d, err := askGitHub(ctx, m.opts.GitHub, GitHub.GetDashboard, &v1.GetDashboardRequest{})
		if err != nil {
			return FrontendResult{}, err
		}
		link := d.GetProjectOpen().GetSearchUrl()
		if kind == "merged" {
			link = d.GetProjectMerged().GetSearchUrl()
		}
		if d.GetDashboardsDisabled() || !strings.HasPrefix(link, "https://github.com/search?") {
			return FrontendResult{}, fmt.Errorf("%w: project search unavailable", ErrFailedPrecondition)
		}
		raw, err := json.Marshal(link)
		return FrontendResult{CommandResult: pluginsdk.CommandResult{JSON: raw}}, err
	case "pr.github.open", "pr.link.copy":
		// Only the interactive shell can perform this operation. Derive the
		// link here, after authorization. A page cannot supply a URL or text.
		if !req.Interactive || !hasPR {
			return failed("expected a user gesture and a pull request")
		}
		raw, err := json.Marshal(fmt.Sprintf("https://github.com/%s/pull/%d", repo, number))
		return FrontendResult{CommandResult: pluginsdk.CommandResult{JSON: raw}}, err
	case "pr.show", "pr.diff.show":
		if !hasPR {
			return failed("expected a repository and number")
		}
		n := strconv.Itoa(int(number))
		tb := &layout.Tab{Kind: "pullrequest", Title: "#" + n, Thread: caller.thread, Params: map[string]string{"slug": repo, "number": n}}
		if req.Command == "pr.diff.show" {
			tb.Kind, tb.Title = "prdiff", "Diff #"+n
			if path != "" {
				if !gh.IsRepoPath(path) {
					return failed("expected a repository-relative file path")
				}
				tb.Params["path"] = path
			}
		}
		out, err = m.placeTab(ctx, tb, "", req.Interactive)
	default:
		return failed("unknown navigation command")
	}
	if err != nil {
		return FrontendResult{}, err
	}
	raw, err := json.Marshal(map[string]bool{"existing": out.Existing, "focused": out.Focused})
	return FrontendResult{CommandResult: pluginsdk.CommandResult{JSON: raw}}, err
}

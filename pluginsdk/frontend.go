package pluginsdk

import (
	"fmt"
	"path"
	"regexp"
	"slices"
	"strings"
)

// LegacyUI reports whether the plugin needs migration before the legacy
// layout renderer is retired. A command-only executable has no UI to migrate.
func (m Manifest) LegacyUI() bool {
	return len(m.Surfaces) != 0 && m.UIVersion < UIVersion
}

// FrontendOnly reports whether the manifest declares packaged pages in place
// of an executable. Use it on a validated manifest.
func (m Manifest) FrontendOnly() bool {
	return len(m.Exec) == 0 && len(m.Surfaces) > 0 && m.Surfaces[0].Entry != ""
}

// HasFrontend reports whether any surface uses the package's public ui/ tree.
func (m Manifest) HasFrontend() bool {
	return slices.ContainsFunc(m.Surfaces, func(s SurfaceSpec) bool { return s.Entry != "" })
}

var frontendPart = regexp.MustCompile(`^[A-Za-z0-9_@-][A-Za-z0-9_@.-]*$`)

// FrontendPath names a public asset. Use the same spelling on disk, in the
// manifest and in the document. No URL escapes, dot components or hidden files.
func FrontendPath(name string) bool {
	if !strings.HasPrefix(name, "ui/") || len(name) > 512 {
		return false
	}
	for _, part := range strings.Split(name, "/") {
		if !frontendPart.MatchString(part) {
			return false
		}
	}
	return true
}

func (m Manifest) validateFrontend(bad func(string, string, ...any)) {
	if len(m.Commands) > 0 || len(m.Wakes) > 0 {
		bad("exec", "commands and wakes need an executable")
	}
	p := m.Permissions
	p.Capabilities, p.Events, p.Commands = nil, nil, nil
	if !p.Empty() {
		bad("permissions", "frontend-only plugins can only request capabilities, events and supported page commands")
	}
	for i, cmd := range m.Permissions.Commands {
		if _, ok := PageCommand(cmd); !ok && cmd != "terminal.new" && cmd != "thread.open" {
			bad(fmt.Sprintf("permissions.commands[%d]", i), "%q is not a supported page command", cmd)
		}
	}
}

func (s SurfaceSpec) validateEntry(f string, bad func(string, string, ...any)) {
	if !FrontendPath(s.Entry) || path.Ext(s.Entry) != ".html" {
		bad(f+".entry", "expected a package path such as ui/index.html")
	}
	if slices.Contains(s.Placement, PlacementSettings) {
		bad(f+".placement", "a frontend page needs a panel")
	}
}

// PageCommandSpec lists the only arguments a document may supply. Thread
// commands get their target from the mounted surface. The host supplies
// identity, availability, argument types and confirmation.
type PageCommandSpec struct {
	// Resource identifies a snapshot backed by the host cache.
	Resource bool
	// OneShot snapshots are pinned to a revision and do not support watches.
	OneShot bool
	// Navigation routes a tab or authorizes a window action on a PR link.
	Navigation bool
	ReadOnly   bool
	Thread     bool
	Args       []string
}

// PageCommand is the exact subset of host commands exposed to packaged
// documents. Linked tab actions keep their original, argument-free API.
func PageCommand(name string) (PageCommandSpec, bool) {
	if op := CompanionOp(name); op.Valid() {
		return PageCommandSpec{ReadOnly: op == CompanionStatus, Args: []string{"task"}}, true
	}
	switch name {
	case "surface.open":
		return PageCommandSpec{Navigation: true, Args: []string{"surface", "repo", "number", "item"}}, true
	case "pr.link.open":
		return PageCommandSpec{Navigation: true, Args: []string{"repo", "number", "url"}}, true
	case "pr.branch.copy":
		return PageCommandSpec{Navigation: true, Args: []string{"repo", "number", "headSha"}}, true
	case "pr.search.open":
		return PageCommandSpec{Navigation: true, Args: []string{"kind"}}, true
	case "pr.diff.show":
		return PageCommandSpec{Navigation: true, Args: []string{"repo", "number", "path"}}, true
	case "pr.thread.task":
		return PageCommandSpec{Navigation: true, Args: []string{"repo", "number", "kind"}}, true
	case "pr.show", "pr.github.open", "pr.link.copy", "pr.thread.link", "pr.thread.ask", "pr.thread.explain", "pr.thread.fix":
		return PageCommandSpec{Navigation: true, Args: []string{"repo", "number"}}, true
	case "pr.diff":
		return PageCommandSpec{Resource: true, ReadOnly: true, OneShot: true, Args: []string{"repo", "number", "headSha", "part", "revision"}}, true
	case "pr.image":
		return PageCommandSpec{Resource: true, ReadOnly: true, OneShot: true, Args: []string{"repo", "number", "url"}}, true
	case "pr.file":
		return PageCommandSpec{Resource: true, ReadOnly: true, OneShot: true, Args: []string{"repo", "number", "headSha", "path"}}, true
	case "pr.viewer":
		return PageCommandSpec{Resource: true, ReadOnly: true}, true
	case "pr.dashboard":
		return PageCommandSpec{Resource: true, ReadOnly: true, Args: []string{"projects"}}, true
	case "pr.branch":
		return PageCommandSpec{Resource: true, ReadOnly: true, Args: []string{"repo", "branch"}}, true
	case "pr.detail":
		return PageCommandSpec{Resource: true, ReadOnly: true, Args: []string{"repo", "number"}}, true
	case "pr.reviewers":
		return PageCommandSpec{Resource: true, ReadOnly: true, Args: []string{"repo", "number", "query"}}, true
	case "pr.refresh", "pr.close", "pr.reopen", "pr.ready", "pr.draft", "pr.revert":
		return PageCommandSpec{Args: []string{"repo", "number"}}, true
	case "pr.checkbox":
		return PageCommandSpec{Args: []string{"repo", "number", "index", "text", "checked"}}, true
	case "pr.review.request":
		return PageCommandSpec{Args: []string{"repo", "number", "login", "kind", "requested"}}, true
	case "pr.review":
		return PageCommandSpec{Args: []string{"repo", "number", "verdict", "body"}}, true
	case "pr.comment":
		return PageCommandSpec{Args: []string{"repo", "number", "body"}}, true
	case "pr.merge":
		return PageCommandSpec{Args: []string{"repo", "number", "headSha", "method", "deleteBranch"}}, true
	case "pr.auto-merge":
		return PageCommandSpec{Args: []string{"repo", "number", "headSha", "method", "off"}}, true
	case "project.list", "workspace.list":
		return PageCommandSpec{ReadOnly: true}, true
	case "thread.list":
		return PageCommandSpec{ReadOnly: true, Args: []string{"archived", "status", "state", "project", "workspace", "label", "limit"}}, true
	case "pr.checks":
		return PageCommandSpec{ReadOnly: true, Args: []string{"repo-slug", "number"}}, true
	case "thread.get":
		return PageCommandSpec{ReadOnly: true, Thread: true}, true
	case "thread.rename":
		return PageCommandSpec{Thread: true, Args: []string{"name"}}, true
	case "thread.pin":
		return PageCommandSpec{Thread: true, Args: []string{"pinned"}}, true
	case "thread.archive":
		return PageCommandSpec{Thread: true}, true
	}
	return PageCommandSpec{}, false
}

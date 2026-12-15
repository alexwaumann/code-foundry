package pluginsdk

import (
	"maps"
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
	// Plugin operations need an installed plugin. No HTML page outside one has them.
	Plugin bool
	Args   []string
}

// pageCommands is every host operation a page may call, by name: the one list for a
// plugin's page and a trusted HTML page. Neither can reach a command that is not here.
var pageCommands = map[string]PageCommandSpec{
	"surface.open":          {Navigation: true, Plugin: true, Args: []string{"surface", "repo", "number", "item"}},
	"pr.link.open":          {Navigation: true, Args: []string{"repo", "number", "url"}},
	"pr.branch.copy":        {Navigation: true, Args: []string{"repo", "number", "headSha"}},
	"pr.search.open":        {Navigation: true, Args: []string{"kind"}},
	"pr.diff.show":          {Navigation: true, Args: []string{"repo", "number", "path"}},
	"pr.thread.task":        {Navigation: true, Args: []string{"repo", "number", "kind"}},
	"pr.show":               {Navigation: true, Args: []string{"repo", "number"}},
	"pr.github.open":        {Navigation: true, Args: []string{"repo", "number"}},
	"pr.link.copy":          {Navigation: true, Args: []string{"repo", "number"}},
	"pr.thread.link":        {Navigation: true, Args: []string{"repo", "number"}},
	"pr.thread.ask":         {Navigation: true, Args: []string{"repo", "number"}},
	"pr.thread.explain":     {Navigation: true, Args: []string{"repo", "number"}},
	"pr.thread.fix":         {Navigation: true, Args: []string{"repo", "number"}},
	"pr.diff":               {Resource: true, ReadOnly: true, OneShot: true, Args: []string{"repo", "number", "headSha", "part", "revision"}},
	"pr.image":              {Resource: true, ReadOnly: true, OneShot: true, Args: []string{"repo", "number", "url"}},
	"pr.file":               {Resource: true, ReadOnly: true, OneShot: true, Args: []string{"repo", "number", "headSha", "path"}},
	"pr.viewer":             {Resource: true, ReadOnly: true},
	"pr.dashboard":          {Resource: true, ReadOnly: true, Args: []string{"projects"}},
	"pr.branch":             {Resource: true, ReadOnly: true, Args: []string{"repo", "branch"}},
	"pr.detail":             {Resource: true, ReadOnly: true, Args: []string{"repo", "number"}},
	"pr.reviewers":          {Resource: true, ReadOnly: true, Args: []string{"repo", "number", "query"}},
	"pr.refresh":            {Args: []string{"repo", "number"}},
	"pr.close":              {Args: []string{"repo", "number"}},
	"pr.reopen":             {Args: []string{"repo", "number"}},
	"pr.ready":              {Args: []string{"repo", "number"}},
	"pr.draft":              {Args: []string{"repo", "number"}},
	"pr.revert":             {Args: []string{"repo", "number"}},
	"pr.checkbox":           {Args: []string{"repo", "number", "index", "text", "checked"}},
	"pr.review.request":     {Args: []string{"repo", "number", "login", "kind", "requested"}},
	"pr.review":             {Args: []string{"repo", "number", "verdict", "body"}},
	"pr.comment":            {Args: []string{"repo", "number", "body"}},
	"pr.merge":              {Args: []string{"repo", "number", "headSha", "method", "deleteBranch"}},
	"pr.auto-merge":         {Args: []string{"repo", "number", "headSha", "method", "off"}},
	"project.list":          {ReadOnly: true},
	"workspace.list":        {ReadOnly: true},
	"thread.list":           {ReadOnly: true, Args: []string{"archived", "status", "state", "project", "workspace", "label", "limit"}},
	"pr.checks":             {ReadOnly: true, Args: []string{"repo-slug", "number"}},
	"thread.get":            {ReadOnly: true, Thread: true},
	"thread.rename":         {Thread: true, Args: []string{"name"}},
	"thread.pin":            {Thread: true, Args: []string{"pinned"}},
	"thread.archive":        {Thread: true},
	string(CompanionStatus): {ReadOnly: true, Plugin: true, Args: []string{"task"}},
	string(CompanionOpen):   {Plugin: true, Args: []string{"task"}},
	string(CompanionFocus):  {Plugin: true, Args: []string{"task"}},
	string(CompanionDetach): {Plugin: true, Args: []string{"task"}},
}

// PageCommand is the named page operation.
func PageCommand(name string) (PageCommandSpec, bool) {
	spec, ok := pageCommands[name]
	spec.Args = slices.Clone(spec.Args)
	return spec, ok
}

// PageCommands names every page operation, sorted.
func PageCommands() []string {
	return slices.Sorted(maps.Keys(pageCommands))
}

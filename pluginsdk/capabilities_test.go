package pluginsdk

import (
	"slices"
	"strings"
	"testing"
)

func capabilityPage(groups ...string) Manifest {
	return Manifest{Name: "sample", Version: "1.0.0", Protocol: 1, UIVersion: 2,
		Permissions: Permissions{Capabilities: groups},
		Surfaces:    []SurfaceSpec{{ID: "home", Title: "Home", Entry: "ui/index.html"}}}
}

func TestCapabilityCatalog(t *testing.T) {
	seen := map[string]string{}
	for _, c := range Capabilities() {
		m := capabilityPage(c.Name)
		if err := m.Validate(); err != nil {
			t.Fatal(err)
		}
		if !KnownCapability(c.Name) || c.Description == "" || strings.ContainsAny(c.Description, "\r\n") {
			t.Fatalf("invalid consent for %s", c.Name)
		}
		p := m.RuntimePermissions()
		for _, op := range p.Commands {
			if op == "surface.open" {
				continue
			}
			if _, ok := PageCommand(op); !ok && op != "thread.open" && op != "terminal.new" {
				t.Errorf("unsupported operation %s in %s", op, c.Name)
			}
			if other := seen[op]; other != "" {
				t.Errorf("%s also granted by %s", op, other)
			}
			seen[op] = c.Name
		}
		for _, source := range p.Events {
			if !slices.Contains(EventSources, source) {
				t.Errorf("%s has unknown event source %s", c.Name, source)
			}
		}
	}
	// Returned slices must not allow a caller to modify the host policy.
	Capabilities()[0].Commands[0] = "plugin.enable"
	if capabilityPage("pr.read").RuntimePermissions().AllowsCommand("plugin.enable") {
		t.Fatal("catalog is mutable")
	}
}

func TestCapabilityBoundary(t *testing.T) {
	for _, tc := range []struct {
		group       string
		allow, deny []string
	}{
		{"", []string{"surface.open"}, []string{"thread.open", "pr.show", "terminal.new"}},
		{"pr.read", []string{"pr.detail", "pr.branch", "pr.checks", "pr.refresh"}, []string{"pr.merge", "pr.review", "pr.thread.fix"}},
		{"pr.review", []string{"pr.comment", "pr.review.request"}, []string{"pr.dashboard", "pr.close", "pr.merge"}},
		{"pr.manage", []string{"pr.merge", "pr.auto-merge"}, []string{"pr.file", "pr.review", "pr.thread.link"}},
		{"pr.tasks", []string{"pr.thread.task"}, []string{"thread.get", "thread.send", "pr.merge"}},
		{"threads.read", []string{"thread.get", "thread.list"}, []string{"thread.rename", "thread.pin", "thread.send"}},
		{"terminals.open", []string{"terminal.new", "companion.focus"}, []string{"terminal.send", "terminal.read"}},
	} {
		t.Run(tc.group, func(t *testing.T) {
			m := capabilityPage()
			if tc.group != "" {
				m.Permissions.Capabilities = []string{tc.group}
			}
			p := m.RuntimePermissions()
			for _, op := range tc.allow {
				if !p.AllowsCommand(op) {
					t.Errorf("missing %s", op)
				}
			}
			for _, op := range append(tc.deny, "plugin.enable", "pr.future") {
				if p.AllowsCommand(op) {
					t.Errorf("unexpected %s", op)
				}
			}
		})
	}
	m := capabilityPage("threads.read", "terminals.open", "pr.read")
	m.Exec = []string{"bin/run"}
	if err := m.Validate(); err != nil {
		t.Fatal(err)
	}
	p := m.RuntimePermissions()
	if !p.AllowsCommand("companion.open") || !p.AllowsCommand("thread.list") || !slices.Contains(p.Events, "gh") {
		t.Fatalf("shared operations missing %+v", p)
	}
	for _, name := range []string{"surface.open", "pr.link.open", "terminal.new", "thread.open", "pr.file"} {
		if p.AllowsCommand(name) {
			t.Errorf("page operation exposed to host/invoke: %s", name)
		}
	}
	m.Permissions.Capabilities = []string{"pr.tasks"}
	if m.Validate() == nil {
		t.Error("accepted a page-only group for an executable")
	}
}

func TestCapabilityConsent(t *testing.T) {
	for _, name := range []string{"", "pr.*", "api", "threads.all", "PR.read"} {
		m := capabilityPage(name)
		if m.Validate() == nil || m.Permissions.Within(m.Permissions) {
			t.Errorf("accepted unknown capability %q", name)
		}
	}
	m := capabilityPage("pr.review", "pr.read", "pr.read")
	p := m.Permissions
	read := capabilityPage("pr.read").Permissions
	if p.Empty() || !read.Within(p) || p.Within(read) || !p.Equal(capabilityPage("pr.read", "pr.review").Permissions) {
		t.Fatal("group comparison lost or widened access")
	}
	if read.Within(m.RuntimePermissions()) || read.Within(Permissions{Commands: []string{"**"}}) || m.RuntimePermissions().Within(p) {
		t.Fatal("inferred consent across grant formats")
	}
	lines := p.Describe()
	if len(lines) != 2 || !strings.Contains(lines[0], "read pull requests") || !strings.Contains(lines[1], "comment") {
		t.Fatal(lines)
	}
	m.Permissions.Commands = []string{"pr.viewer", "thread.pin"}
	m.Permissions.Events = []string{"gh"}
	resolved := m.RuntimePermissions()
	if !resolved.AllowsCommand("thread.pin") || !slices.Equal(resolved.Events, []string{"gh"}) || len(slices.Compact(slices.Clone(resolved.Commands))) != len(resolved.Commands) {
		t.Fatal("mixed grants", resolved)
	}
	if len(m.Permissions.Capabilities) != 3 || len(m.Permissions.Commands) != 2 {
		t.Fatal("mutated declaration")
	}
}

func TestBackgroundActive(t *testing.T) {
	m := capabilityPage(BackgroundActive)
	if m.Permissions.Within(Permissions{Commands: []string{"*"}}) {
		t.Fatal("commands cannot authorize background use")
	}
	if p := m.RuntimePermissions(); len(p.Events) != 0 || !slices.Equal(p.Commands, []string{"surface.open"}) {
		t.Fatalf("acquired data access: %+v", p)
	}
	m.UIVersion = 0
	if err := m.Validate(); err == nil || !strings.Contains(err.Error(), BackgroundActive) {
		t.Fatalf("legacy page: %v", err)
	}
	m.UIVersion, m.Exec = UIVersion, []string{"bin/demo"}
	if err := m.Validate(); err == nil || !strings.Contains(err.Error(), "frontend-only") {
		t.Fatalf("executable: %v", err)
	}
}

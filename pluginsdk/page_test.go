package pluginsdk

import (
	"strings"
	"testing"
)

func TestUIVersion(t *testing.T) {
	for _, tc := range []struct {
		name                       string
		version                    int
		exec, entry, valid, legacy bool
	}{
		{"unversioned layout", 0, true, false, true, true},
		{"legacy packaged", 1, true, true, true, true},
		{"legacy web only", 0, false, true, true, true},
		{"packaged", 2, true, true, true, false},
		{"web only", 2, false, true, true, false},
		{"revision alone cannot migrate", 2, true, false, false, false},
		{"newer client needed", 3, true, true, false, false},
		{"invalid", -1, false, true, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := Manifest{Name: "sample", Protocol: ProtocolVersion, Version: "1.0.0", UIVersion: tc.version, Surfaces: []SurfaceSpec{{ID: "one", Title: "Counter", Scope: ScopeGlobal}, {ID: "two", Title: "Linked", Entry: "ui/linked.html", Scope: ScopeThread}}}
			if tc.exec {
				m.Exec = []string{"app"}
			}
			if tc.entry {
				m.Surfaces[0].Entry = "ui/index.html"
			}
			if err := m.Validate(); (err == nil) != tc.valid || tc.valid && m.LegacyUI() != tc.legacy {
				t.Fatalf("legacy=%t, validate=%v", m.LegacyUI(), err)
			}
		})
	}
	m := Manifest{Name: "worker", Protocol: 1, Version: "1.0.0", Exec: []string{"app"}}
	if err := m.Validate(); err != nil || m.LegacyUI() {
		t.Fatalf("worker should have no UI requirement: %v", err)
	}
}

func TestPage(t *testing.T) {
	for _, tc := range []struct {
		name string
		edit func(*Page)
	}{
		{"reserved page key", func(p *Page) { p.Key = "cf-error" }},
		{"empty key", func(p *Page) { p.Key = "" }},
		{"missing title", func(p *Page) { p.Title = " " }},
		{"long summary", func(p *Page) { p.Summary = strings.Repeat("x", 1025) }},
		{"bad model", func(p *Page) { p.Model = make(chan int) }},
		{"large model", func(p *Page) { p.Model = strings.Repeat("x", 256<<10) }},
		{"reserved", func(p *Page) { p.Actions[0].Key = "cf-host" }},
		{"blank label", func(p *Page) { p.Actions[0].Label = " " }},
		{"duplicate", func(p *Page) { p.Actions = append(p.Actions, p.Actions[0]) }},
		{"request and action share key", func(p *Page) { p.Requests = []string{"start"} }},
		{"reserved request", func(p *Page) { p.Requests = []string{"cf-call"} }},
		{"duplicate request", func(p *Page) { p.Requests = []string{"ask", "ask"} }},
		{"too many", func(p *Page) { p.Actions = make([]PageAction, 129) }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := Page{Key: "status", Title: "Status", Model: map[string]int{"count": 0}, Actions: []PageAction{{Key: "start", Label: "Start"}}}
			if err := p.Validate(); err != nil {
				t.Fatal(err)
			}
			tc.edit(&p)
			if err := p.Validate(); err == nil {
				t.Fatal("invalid page accepted")
			}
		})
	}
}

package pluginsdk

import (
	"strings"
	"testing"
)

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
		{"reserved", func(p *Page) { p.Actions[0].Name = "cf-host" }},
		{"blank label", func(p *Page) { p.Actions[0].Label = " " }},
		{"duplicate", func(p *Page) { p.Actions = append(p.Actions, p.Actions[0]) }},
		{"request and action share a name", func(p *Page) { p.Requests = []PageRequest{{Name: "start"}} }},
		{"reserved request", func(p *Page) { p.Requests = []PageRequest{{Name: "cf-call"}} }},
		{"duplicate request", func(p *Page) { p.Requests = []PageRequest{{Name: "ask"}, {Name: "ask"}} }},
		{"too many", func(p *Page) { p.Actions = make([]PageAction, 129) }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := Page{Key: "status", Title: "Status", Model: map[string]int{"count": 0}, Actions: []PageAction{{Name: "start", Label: "Start"}}}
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

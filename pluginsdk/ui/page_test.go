package ui

import (
	"strings"
	"testing"
)

func TestPage(t *testing.T) {
	event := EventButton("retry", "Retry", "run")
	disabled := event
	disabled.Disabled = true
	busy := event
	busy.Busy = true
	for _, tc := range []struct {
		name string
		node Node
		want string
	}{
		{"enabled", NewActions("bar", event), ""},
		{"disabled", NewActions("bar", disabled), "page.actions"},
		{"busy", NewActions("bar", busy), "page.actions"},
		{"form", NewForm("form", &event), "page.actions"},
		{"command", NewActions("bar", CommandButton("retry", "Delete", "thread.archive", nil)), "page.actions"},
		{"url", NewActions("bar", URLButton("retry", "URL", "https://example.org")), "page.actions"},
		{"missing", NewActions("bar", EventButton("other", "Run", "run")), "page.actions"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			page, err := NewPage("custom", "Compare", "<p>Builds</p>", []int{42}, "retry")
			if err != nil || string(page.Model) != "[42]" {
				t.Fatalf("new page = %+v, %v", page, err)
			}
			err = (View{Page: page, Nodes: []Node{tc.node}}).Validate()
			if tc.want == "" && err != nil || tc.want != "" && (err == nil || !strings.Contains(err.Error(), tc.want)) {
				t.Fatalf("Validate() = %v, want %q", err, tc.want)
			}
		})
	}
	if _, err := NewPage("custom", "Compare", "x", make(chan int)); err == nil {
		t.Fatal("accepted a model that cannot be encoded")
	}
}

func TestPackagedView(t *testing.T) {
	retry := EventButton("retry", "Retry", "run").WithData("42")
	busy := EventButton("busy", "Running", "run")
	busy.Busy = true
	v, err := NewPackagedView("compare", "Compare", []int{42}, retry, busy)
	if err != nil {
		t.Fatal(err)
	}
	if !v.Page.Packaged || v.Page.HTML != "" || string(v.Page.Model) != "[42]" ||
		len(v.Page.Actions) != 1 || v.Page.Actions[0] != "retry" ||
		v.Nodes[1].Actions.Buttons[0].Action.Data != "42" {
		t.Fatalf("unexpected fallback or action binding: %+v", v)
	}
	if _, err := NewPackagedView("readonly", "Read only", nil); err != nil {
		t.Fatal(err)
	}
	if _, err := NewPackagedView("invalid", "Bad model", make(chan int)); err == nil {
		t.Fatal("invalid model accepted")
	}
	if _, err := NewPackagedView("invalid", "Bad action", nil, URLButton("link", "Link", "https://example.org")); err == nil {
		t.Fatal("non-event action accepted")
	}
}

func TestPageLimits(t *testing.T) {
	for _, tc := range []struct {
		name string
		page Page
		want string
	}{
		{"empty", Page{}, "page.html"},
		{"ambiguous", Page{Key: "compare", Title: "Compare", HTML: "text", Packaged: true}, "page.html"},
		{"size", Page{Key: "compare", Title: "Compare", HTML: strings.Repeat("x", MaxViewBytes)}, "bytes encoded"},
		{"duplicate", Page{Key: "compare", Title: "Compare", HTML: "x", Actions: []string{"a", "a"}}, "duplicate"},
		{"collision", Page{Key: "a", Title: "Compare", HTML: "x"}, "already used"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			err := (View{Page: &tc.page, Nodes: []Node{NewActions("bar", EventButton("a", "Try", "go"))}}).Validate()
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("Validate() = %v, want %s", err, tc.want)
			}
		})
	}
}

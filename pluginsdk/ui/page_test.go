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

func TestPageLimits(t *testing.T) {
	for _, tc := range []struct {
		name string
		page Page
		want string
	}{
		{"empty", Page{}, "page.html"},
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

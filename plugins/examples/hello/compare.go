package main

import (
	_ "embed"

	"github.com/alexwaumann/code-foundry/pluginsdk/ui"
)

//go:embed compare.html
var compareHTML string

// Each run carries only its display data and an optional Rerun button key.
// The event and its arguments stay in the standard table.
type compareRun struct {
	ID      int       `json:"id"`
	Seconds int       `json:"seconds"`
	State   ui.Status `json:"state"`
	Branch  string    `json:"branch"`
	By      string    `json:"by"`
	Retry   string    `json:"retry,omitempty"`
	Queued  int       `json:"queued,omitempty"`
}

func comparePage(runs []compareRun) *ui.Page {
	var actions []string
	for _, run := range runs {
		if run.Retry != "" {
			actions = append(actions, run.Retry)
		}
	}
	// The model contains only strings and integers.
	page, _ := ui.NewPage("compare", "Compare", compareHTML, runs, actions...)
	return page
}

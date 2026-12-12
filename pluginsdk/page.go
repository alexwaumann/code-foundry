package pluginsdk

import (
	"encoding/json"
	"fmt"
	"strings"
	"unicode/utf8"
)

// PageCapability is the UI 2 model and action contract carried by view/update.
const PageCapability = "view.page.v2"

// Page describes one revision of a packaged surface. The document comes
// from the manifest. Keep Key stable across model updates to preserve
// focus and local state. Summary is plain text for the host's Details view.
type Page struct {
	Key     string       `json:"key"`
	Title   string       `json:"title"`
	Summary string       `json:"summary,omitempty"`
	Model   any          `json:"model,omitempty"`
	Actions []PageAction `json:"actions,omitempty"`
}

// PageAction is an enabled operation. Its key becomes SurfaceAct.Action
// and SurfaceAct.Key. Omit actions that are unavailable in this revision.
// The host uses Label for inspection and recovery outside the document.
type PageAction struct {
	Key   string `json:"key"`
	Label string `json:"label"`
}

// Validate checks the same contract in the SDK and daemon.
func (p Page) Validate() error {
	if !namePattern.MatchString(p.Key) || strings.HasPrefix(p.Key, "cf-") {
		return fmt.Errorf("page.key: expected a lowercase name of up to 64 characters without the reserved cf- prefix")
	}
	valid := func(s string, max int) bool { return utf8.ValidString(s) && utf8.RuneCountInString(s) <= max }
	if strings.TrimSpace(p.Title) == "" || !valid(p.Title, MaxTitle) {
		return fmt.Errorf("page.title: required, at most %d characters", MaxTitle)
	}
	if !valid(p.Summary, 1024) {
		return fmt.Errorf("page.summary: at most 1024 characters")
	}
	if len(p.Actions) > 128 {
		return fmt.Errorf("page.actions: at most 128 operations")
	}
	seen := make(map[string]bool)
	for i, a := range p.Actions {
		if !namePattern.MatchString(a.Key) || strings.HasPrefix(a.Key, "cf-") || seen[a.Key] {
			return fmt.Errorf("page.actions[%d].key: invalid, reserved or duplicate key %q", i, a.Key)
		}
		if strings.TrimSpace(a.Label) == "" || !valid(a.Label, MaxTitle) {
			return fmt.Errorf("page.actions[%d].label: required, at most %d characters", i, MaxTitle)
		}
		seen[a.Key] = true
	}
	raw, err := json.Marshal(p)
	if err != nil {
		return fmt.Errorf("page: %w", err)
	}
	if len(raw) > 256<<10 {
		return fmt.Errorf("page: at most 256 KiB encoded")
	}
	return nil
}

// UpdatePage publishes a model and the actions that can be invoked on
// this revision, without a Go layout. Declare uiVersion 2 in plugin.json.
func (h *Host) UpdatePage(instance string, page Page) error {
	if !h.HasCapability(PageCapability) {
		return fmt.Errorf("this page requires UI %d. Update Code Foundry", UIVersion)
	}
	return h.updateView(instance, page, UIVersion)
}

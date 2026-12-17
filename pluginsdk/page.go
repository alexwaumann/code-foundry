package pluginsdk

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"
)

// PageCapability is the model and action contract carried by view/update.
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
	// Requests names the operations that accept input and return JSON
	// through PageRequester on this revision.
	Requests []string `json:"requests,omitempty"`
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
	if len(p.Actions)+len(p.Requests) > 128 {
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
	for i, name := range p.Requests {
		if !namePattern.MatchString(name) || strings.HasPrefix(name, "cf-") || seen[name] {
			return fmt.Errorf("page.requests[%d]: invalid, reserved or duplicate name %q", i, name)
		}
		seen[name] = true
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

// updateTimeout bounds one view/update round trip.
const updateTimeout = 10 * time.Second

// UpdatePage publishes the model, the actions and the requests of one revision of a
// surface instance. It waits for the host's answer, so calls from one goroutine arrive in
// order, and returns the host's refusal.
func (h *Host) UpdatePage(instance string, page Page) error {
	if !h.HasCapability(PageCapability) {
		return fmt.Errorf("this page requires UI %d. Update Code Foundry", UIVersion)
	}
	if len(page.Requests) != 0 && !h.HasCapability(PageRequestCapability) {
		return fmt.Errorf("this page requires %s. Update Code Foundry", PageRequestCapability)
	}
	if err := page.Validate(); err != nil {
		return fmt.Errorf("pluginsdk: page for %s: %w", instance, err)
	}
	raw, err := json.Marshal(page)
	if err != nil {
		return fmt.Errorf("pluginsdk: encode page: %w", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), updateTimeout)
	defer cancel()
	return h.conn.Call(ctx, MethodViewUpdate, ViewUpdateParams{Instance: instance, View: raw, UIVersion: UIVersion}, nil)
}

package pluginsdk

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// Page describes one revision of a packaged surface. The document comes
// from the manifest. Keep Key stable across model updates to preserve
// focus and local state. Summary is plain text for the host's Details view.
type Page struct {
	// Key names what the page shows. The same Key is the same page with another model.
	Key string `json:"key"`
	// Title is what the tab is called, in at most MaxTitle characters.
	Title string `json:"title"`
	// Summary says in plain text what the page shows, in at most 1024 characters.
	Summary string `json:"summary,omitempty"`
	// Model is what the document gets to draw, as any JSON. The whole Page has at most 256 KiB.
	Model any `json:"model,omitempty"`
	// Actions are what the user can run now without input (Surface.Act).
	Actions []PageAction `json:"actions,omitempty"`
	// Requests are the operations that take input and answer JSON (SurfaceRequester).
	Requests []PageRequest `json:"requests,omitempty"`
}

// PageAction is an operation without input that the user can run on this revision. Its
// name comes back as SurfaceAct.Name. Omit actions that are unavailable now.
// The host uses Label for inspection and recovery outside the document.
type PageAction struct {
	// Name names it, by the rule of Manifest.Name, and does not start with cf-.
	Name string `json:"name"`
	// Label is what a button for it says, in at most MaxTitle characters.
	Label string `json:"label"`
}

// PageRequest is an operation with input that the page can call on this revision. Its name
// comes back as SurfaceRequest.Name.
type PageRequest struct {
	// Name names it, by the rule of PageAction.Name.
	Name string `json:"name"`
}

// Validate checks the same contract in the SDK and daemon.
func (p Page) Validate() error {
	if !hostkit.ValidOperation(p.Key) {
		return fmt.Errorf("page.key: %q %s, and not start with cf-", p.Key, hostkit.NameRule)
	}
	valid := func(s string, max int) bool { return utf8.ValidString(s) && utf8.RuneCountInString(s) <= max }
	if strings.TrimSpace(p.Title) == "" || !valid(p.Title, MaxTitle) {
		return fmt.Errorf("page.title: required, at most %d characters", MaxTitle)
	}
	if !valid(p.Summary, 1024) {
		return fmt.Errorf("page.summary: at most 1024 characters")
	}
	if len(p.Actions)+len(p.Requests) > 128 {
		return fmt.Errorf("page.actions: at most 128 actions and requests")
	}
	// One name is one operation: an action and a request never share it.
	seen := make(map[string]bool)
	for i, a := range p.Actions {
		if !hostkit.ValidOperation(a.Name) || seen[a.Name] {
			return fmt.Errorf("page.actions[%d].name: invalid, reserved or duplicate name %q", i, a.Name)
		}
		if strings.TrimSpace(a.Label) == "" || !valid(a.Label, MaxTitle) {
			return fmt.Errorf("page.actions[%d].label: required, at most %d characters", i, MaxTitle)
		}
		seen[a.Name] = true
	}
	for i, r := range p.Requests {
		if !hostkit.ValidOperation(r.Name) || seen[r.Name] {
			return fmt.Errorf("page.requests[%d].name: invalid, reserved or duplicate name %q", i, r.Name)
		}
		seen[r.Name] = true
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
// order, and returns the host's refusal. A goroutine that outlives the call which started it
// needs a context of its own.
func (h *Host) UpdatePage(ctx context.Context, instance string, page Page) error {
	if err := page.Validate(); err != nil {
		return fmt.Errorf("pluginsdk: page for %s: %w", instance, err)
	}
	raw, err := json.Marshal(page)
	if err != nil {
		return fmt.Errorf("pluginsdk: encode page: %w", err)
	}
	ctx, cancel := context.WithTimeout(ctx, updateTimeout)
	defer cancel()
	return h.conn.Call(ctx, hostkit.MethodViewUpdate, hostkit.ViewUpdateParams{Instance: instance, View: raw}, nil)
}

package ui

import (
	"encoding/json"
	"fmt"
)

// PageCapability is advertised by hosts that accept a custom document as the
// body of a panel. Keep sending Nodes for older clients, shots and fallback.
const PageCapability = "view.page.v1"

// PackagedPageCapability lets an executable reference its surface's entry.
const PackagedPageCapability = "view.page.packaged.v1"

// Page is one HTML document for the active tab. The host owns
// the surrounding chrome. It keeps the document mounted as Model changes.
// The key and inline HTML or packaged entry identify the document. Title labels its view selector.
//
// The document receives Model and the listed event button keys through
// window.cfView. An activation names a key, never the event or its arguments.
// The model and any inline HTML share the enclosing view's size limit.
// Packaged files have a separate budget.
type Page struct {
	// Details is filled by the host from a UI 2 page update. It cannot
	// be set by a legacy view to bypass button validation.
	Details  *PageDetails    `json:"details,omitempty"`
	Key      string          `json:"key"`
	Title    string          `json:"title"`
	HTML     string          `json:"html,omitempty"`
	Packaged bool            `json:"packaged,omitempty"`
	Model    json.RawMessage `json:"model,omitempty"`
	Actions  []string        `json:"actions,omitempty"`
}

// PageDetails is presentation-independent fallback information. Keys
// for buttons are ordered by Page.Actions. Only the backend accepts Requests.
type PageDetails struct {
	Requests []string          `json:"requests,omitempty"`
	Summary  string            `json:"summary,omitempty"`
	Labels   map[string]string `json:"labels"`
}

// NewPage encodes the page model separately from the document. For Go plugins
// the HTML can be a //go:embed string.
func NewPage(key, title, html string, model any, actions ...string) (*Page, error) {
	data, err := json.Marshal(model)
	if err != nil {
		return nil, fmt.Errorf("encode page model: %w", err)
	}
	return &Page{Key: key, Title: title, HTML: html, Model: data, Actions: actions}, nil
}

// NewPackagedPage uses the surface entry in plugin.json. The executable sends
// only the model and keys of enabled event buttons in its standard view.
func NewPackagedPage(key, title string, model any, actions ...string) (*Page, error) {
	p, err := NewPage(key, title, "", model, actions...)
	if err != nil {
		return nil, err
	}
	p.Packaged = true
	return p, nil
}

// NewPackagedView builds a complete view without a second layout. The same
// event buttons are available to the page, CLI and standard renderer.
// The generated nodes reserve the keys page-title and page-controls.
func NewPackagedView(key, title string, model any, buttons ...Button) (View, error) {
	var actions []string
	for _, b := range buttons {
		if !b.Busy && !b.Disabled {
			actions = append(actions, b.Key)
		}
	}
	p, err := NewPackagedPage(key, title, model, actions...)
	if err != nil {
		return View{}, err
	}
	v := View{Page: p, Nodes: []Node{NewText("page-title", Plain(title))}}
	if len(buttons) != 0 {
		v.Nodes = append(v.Nodes, NewActions("page-controls", buttons...))
	}
	return v, v.Validate()
}

// Check the references only after all the buttons have been seen. A page
// cannot run a host command, open a URL or submit a form by naming its key.
func (c *checker) page(p *Page) {
	if p.Details != nil {
		c.bad("page.details", "reserved for the host")
	}
	c.key("page", p.Key)
	c.required("page.title", p.Title)
	c.str("page.title", p.Title, MaxTabTitle)
	if !p.Packaged {
		c.required("page.html", p.HTML)
	} else if p.HTML != "" {
		c.bad("page.html", "omit HTML for a packaged page")
	}
	if len(p.Actions) > MaxElements {
		c.bad("page.actions", "at most %d keys", MaxElements)
		return
	}
	seen := make(map[string]bool)
	for i, key := range p.Actions {
		path := fmt.Sprintf("page.actions[%d]", i)
		if !c.pageButtons[key] {
			c.bad(path, "%q must name an enabled event button in this view", key)
		} else if seen[key] {
			c.bad(path, "duplicate key %q", key)
		}
		seen[key] = true
	}
}

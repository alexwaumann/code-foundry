package ui

import (
	"encoding/json"
	"fmt"
)

// PageCapability is advertised by hosts that accept a custom document as the
// body of a panel. Keep sending Nodes for older clients, shots and fallback.
const PageCapability = "view.page.v1"

// Page is one self-contained HTML document for the active tab. The host owns
// the surrounding chrome. It keeps the document mounted as Model changes.
// Key and HTML identify the document. Title labels its view selector.
//
// The document receives Model and the listed event button keys through
// window.cfView. An activation names a key, never the event or its arguments.
// The page shares the enclosing view's size and element limits.
type Page struct {
	Key     string          `json:"key"`
	Title   string          `json:"title"`
	HTML    string          `json:"html"`
	Model   json.RawMessage `json:"model,omitempty"`
	Actions []string        `json:"actions,omitempty"`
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

// Check the references only after all the buttons have been seen. A page
// cannot run a host command, open a URL or submit a form by naming its key.
func (c *checker) page(p *Page) {
	c.key("page", p.Key)
	c.required("page.title", p.Title)
	c.str("page.title", p.Title, MaxTabTitle)
	c.required("page.html", p.HTML)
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

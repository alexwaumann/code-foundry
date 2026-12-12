package plugin

import (
	"bytes"
	"encoding/json"
	"fmt"

	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/ui"
)

// Decode UI 2 separately. The model declares action and request names
// without layout nodes or host commands. Keep the existing numbered
// view stream, asset binding, rate limits and headless action path.
func validatePage(raw json.RawMessage) (*ui.View, []byte, []string) {
	if len(raw) > maxRawView {
		return nil, nil, []string{fmt.Sprintf("page: at most %d bytes", maxRawView)}
	}
	var page pluginsdk.Page
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	dec.DisallowUnknownFields()
	if err := dec.Decode(&page); err != nil {
		return nil, nil, []string{"UI 2 requires UpdatePage: " + err.Error()}
	}
	if err := page.Validate(); err != nil {
		return nil, nil, []string{err.Error()}
	}
	model, err := json.Marshal(page.Model)
	if err != nil {
		return nil, nil, []string{err.Error()}
	}
	p := &ui.Page{Key: page.Key, Title: page.Title, Packaged: true, Model: model, Details: &ui.PageDetails{
		Summary: page.Summary, Requests: page.Requests, Labels: make(map[string]string, len(page.Actions)),
	}}
	for _, a := range page.Actions {
		p.Actions = append(p.Actions, a.Key)
		p.Details.Labels[a.Key] = a.Label
	}
	v := &ui.View{Page: p, Nodes: []ui.Node{}}
	canon, err := json.Marshal(v)
	if err != nil {
		return nil, nil, []string{err.Error()}
	}
	return v, canon, nil
}

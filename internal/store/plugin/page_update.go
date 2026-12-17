package plugin

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// decodePage is a view/update's page, with the JSON that viewers get. A plugin built with an
// SDK from before pages sends another kind of view, without the version.
func decodePage(p pluginsdk.ViewUpdateParams) (*pluginsdk.Page, []byte, error) {
	if p.UIVersion != pluginsdk.UIVersion {
		return nil, nil, fmt.Errorf("this view is not an HTML page: build the plugin with a current pluginsdk and send it with Host.UpdatePage (uiVersion %d)", pluginsdk.UIVersion)
	}
	if len(p.View) > maxRawPage {
		return nil, nil, fmt.Errorf("page: at most %d bytes", maxRawPage)
	}
	if b := bytes.TrimSpace(p.View); len(b) == 0 || b[0] != '{' {
		return nil, nil, errors.New("page: must be a JSON object")
	}
	var page pluginsdk.Page
	dec := json.NewDecoder(bytes.NewReader(p.View))
	dec.UseNumber()
	dec.DisallowUnknownFields()
	if err := dec.Decode(&page); err != nil {
		return nil, nil, fmt.Errorf("page: %w", err)
	}
	if err := page.Validate(); err != nil {
		return nil, nil, err
	}
	canon, err := json.Marshal(page)
	if err != nil {
		return nil, nil, fmt.Errorf("page: %w", err)
	}
	return &page, canon, nil
}

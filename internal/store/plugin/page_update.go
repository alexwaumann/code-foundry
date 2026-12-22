package plugin

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// decodePage is a view/update's page, with the JSON that viewers get.
func decodePage(p hostkit.ViewUpdateParams) (*pluginsdk.Page, []byte, error) {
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

package pluginsdk

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

const (
	MethodPageRequest = "surface/request"
	MaxPageInput      = 8 << 10
	MaxPageReply      = 256 << 10
)

// PageRequester is optional on a Surface. Only names in the current
// Page.Requests are callable. Check business rules in the handler. The
// response is visible to the document and to plugin act --request.
type PageRequester interface {
	Request(ctx context.Context, req PageRequest) (any, error)
}

// PageRequest carries input from one document. The host binds Instance
// and Version. Use the surface's own state for any target or credentials.
type PageRequest struct {
	Instance string `json:"instance"`
	// Context is what the tab with the document shows, as SurfaceAct has it: a shared
	// instance learns from it which thread a request came from.
	Context UiContext       `json:"context"`
	Version uint64          `json:"version"`
	Name    string          `json:"name"`
	Input   json.RawMessage `json:"input"`
}

// Validate checks the envelope shared by the SDK, daemon and test host.
func (r PageRequest) Validate() error {
	if r.Instance == "" || r.Version == 0 || !namePattern.MatchString(r.Name) || strings.HasPrefix(r.Name, "cf-") {
		return fmt.Errorf("expected a bound page and a valid request name")
	}
	raw := bytes.TrimSpace(r.Input)
	if len(r.Input) > MaxPageInput || len(raw) == 0 || raw[0] != '{' || !json.Valid(r.Input) {
		return fmt.Errorf("expected an input object of at most 8 KiB")
	}
	return nil
}

// DecodePageInput decodes into a struct, rejecting unknown fields.
// Check required fields and allowed values in the handler.
func DecodePageInput[T any](r PageRequest) (T, error) {
	var result T
	if err := r.Validate(); err != nil {
		return result, err
	}
	d := json.NewDecoder(bytes.NewReader(r.Input))
	d.DisallowUnknownFields()
	d.UseNumber()
	if err := d.Decode(&result); err != nil {
		return result, fmt.Errorf("invalid input for %s: %w", r.Name, err)
	}
	return result, nil
}

func answerPage(ctx context.Context, s Surface, req PageRequest) (json.RawMessage, error) {
	if err := req.Validate(); err != nil {
		return nil, NewError(CodeInvalidParams, "%v", err)
	}
	handler, ok := s.(PageRequester)
	if !ok {
		return nil, NewError(CodeMethodNotFound, "this page has no request handler")
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	value, err := handler.Request(ctx, req)
	if err != nil {
		return nil, err
	}
	raw, err := json.Marshal(value)
	if err != nil {
		return nil, NewError(CodeInternal, "cannot encode the page reply")
	}
	if len(raw) > MaxPageReply {
		return nil, NewError(CodeInvalidParams, "page reply exceeds 256 KiB")
	}
	return raw, nil
}

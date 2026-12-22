package pluginsdk

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// MaxPageReply is how many bytes of JSON the answer to a page's request may have.
const MaxPageReply = 256 << 10

// SurfaceRequester is optional on a Surface. Only names in the current
// Page.Requests are callable. Check business rules in the handler. The
// response is visible to the document and to plugin act --request.
type SurfaceRequester interface {
	// Request answers one request with what the document gets as JSON, at most MaxPageReply
	// bytes of it. The document gets an error's message.
	Request(ctx context.Context, req SurfaceRequest) (any, error)
}

// SurfaceRequest is surface/request's params: input from one document. The host binds Instance
// and Version. Use the surface's own state for any target or credentials.
type SurfaceRequest struct {
	// Instance is the surface instance that the document belongs to.
	Instance string `json:"instance"`
	// Context is what the tab with the document shows, as SurfaceAct has it: a shared
	// instance learns from it which thread a request came from.
	Context UiContext `json:"context"`
	// Version is the revision of the page that the document showed.
	Version uint64 `json:"version"`
	// Name is the PageRequest's.
	Name string `json:"name"`
	// Input is the JSON object that the document sent, at most 8 KiB: DecodePageInput reads it.
	Input json.RawMessage `json:"input"`
}

func (r SurfaceRequest) check() error {
	return hostkit.CheckPageRequest(r.Instance, r.Version, r.Name, r.Input)
}

// DecodePageInput decodes into a struct, rejecting unknown fields.
// Check required fields and allowed values in the handler.
func DecodePageInput[T any](r SurfaceRequest) (T, error) {
	var result T
	if err := r.check(); err != nil {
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

func answerPage(ctx context.Context, s Surface, req SurfaceRequest) (json.RawMessage, error) {
	if err := req.check(); err != nil {
		return nil, NewError(CodeInvalidParams, "%v", err)
	}
	handler, ok := s.(SurfaceRequester)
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

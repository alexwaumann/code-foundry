package plugin

import (
	"encoding/json"

	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// encodeResult writes a declared result as its type promises it to a page (publicrecord.Encode).
func encodeResult[R any](op pageapi.Operation) func(R) (json.RawMessage, error) {
	return func(r R) (json.RawMessage, error) { return EncodeResult(r, op.Name) }
}

// EncodeResult writes a value of a declared result type, also for an event that has what a
// read returns. An error names the value by what.
func EncodeResult(result any, what string) (json.RawMessage, error) {
	return publicrecord.Encode(result, what)
}

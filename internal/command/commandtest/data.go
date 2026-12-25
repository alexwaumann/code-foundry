package commandtest

import (
	"context"
	"encoding/json"
	"sync"

	"github.com/alexwaumann/code-foundry/internal/command"
)

// Data is the app's resources as the commands read them (command.DataBackend): what a test
// gave for a resource. A read of one thing by its id that a test gave nothing for is that
// thing with its id alone ({"id": …}), a list read for one item by its id (byID) is a list of
// that item alone, and any other read is JSON null, the zero value of the resource's type. It
// keeps what it was asked.
type Data struct {
	mu      sync.Mutex
	answers map[string]func(args json.RawMessage) (any, error)
	asked   []command.DataRequest
}

// byID is the argument of a list read that names one item of it.
var byID = map[string]string{"terminal.list": "terminal", "action.list": "action", "action.runs": "run"}

// NewData returns a Data that answers every resource with null.
func NewData() *Data { return &Data{answers: map[string]func(json.RawMessage) (any, error){}} }

// WithData gives r a new Data and returns it.
func WithData(r *command.Registry) *Data {
	d := NewData()
	r.SetData(d)
	return d
}

// Answer makes resource read as v, whatever its args.
func (d *Data) Answer(resource string, v any) *Data {
	return d.AnswerFunc(resource, func(json.RawMessage) (any, error) { return v, nil })
}

// AnswerFunc makes resource read as what f gives for its args.
func (d *Data) AnswerFunc(resource string, f func(args json.RawMessage) (any, error)) *Data {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.answers[resource] = f
	return d
}

// Asked is what was read, in order.
func (d *Data) Asked() []command.DataRequest {
	d.mu.Lock()
	defer d.mu.Unlock()
	return append([]command.DataRequest(nil), d.asked...)
}

// ReadData answers a read.
func (d *Data) ReadData(_ context.Context, q command.DataRequest) (json.RawMessage, error) {
	d.mu.Lock()
	d.asked = append(d.asked, q)
	f := d.answers[q.Resource]
	d.mu.Unlock()
	if f == nil {
		var args map[string]any
		_ = json.Unmarshal([]byte(q.ArgsJSON), &args)
		if id, ok := args[byID[q.Resource]].(string); ok && id != "" {
			return json.Marshal(map[string]any{"items": []map[string]string{{"id": id}}})
		}
		if id, ok := args["id"].(string); ok && id != "" {
			return json.Marshal(map[string]string{"id": id})
		}
		return json.RawMessage("null"), nil
	}
	v, err := f(json.RawMessage(q.ArgsJSON))
	if err != nil {
		return nil, err
	}
	return json.Marshal(v)
}

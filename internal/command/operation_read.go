package command

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

// readOperation is what the page operation name gives for args, as a page reads it: what a
// command that makes or changes a thing prints, the thing as the read of it has it, so a
// script learns one shape whichever door it goes through (readAs). Without the app's data
// (SetData) it fails: these commands have nothing else to print.
func readOperation[T any](ctx context.Context, r *Registry, name string, args any) (T, error) {
	var out T
	m := map[string]any{}
	if args != nil {
		js, err := json.Marshal(args)
		if err != nil {
			return out, fmt.Errorf("read %s: %w", name, err)
		}
		if err := json.Unmarshal(js, &m); err != nil {
			return out, fmt.Errorf("read %s: %w", name, err)
		}
	}
	out, ok, err := readAs[T](ctx, r, Context{}, name, m)
	if err != nil {
		return out, err
	}
	if !ok {
		return out, Failed(errors.New("the app's data cannot be read here"))
	}
	return out, nil
}

// timeOf is ts as a time, the zero time for none, which --json leaves out.
func timeOf(ts interface {
	AsTime() time.Time
	IsValid() bool
}) time.Time {
	if ts == nil || !ts.IsValid() {
		return time.Time{}
	}
	return ts.AsTime()
}

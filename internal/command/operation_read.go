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

// changed is res, the result of a change that is made, with as its JSON what the read name
// gives for args now (readOperation), through record when it is not nil. The change stands
// whatever the read gives: a read that fails then is no failure of the command, which would
// tell a caller to make the change again. res is then left without JSON, with a warning that
// says which read failed.
func changed[T any](ctx context.Context, r *Registry, res Result, name string, args any, record func(T) any) Result {
	v, err := readOperation[T](ctx, r, name, args)
	if err != nil {
		return readFailed(res, name, err)
	}
	res.JSON = any(v)
	if record != nil {
		res.JSON = record(v)
	}
	return res
}

// changedRecord is withRecord for res of a change that is made: a read that fails leaves res
// as it is, with a warning (changed).
func changedRecord[R any](ctx context.Context, r *Registry, uctx Context, res Result, name string, args map[string]any) Result {
	out, err := withRecord[R](ctx, r, uctx, res, name, args)
	if err != nil {
		return readFailed(res, name, err)
	}
	return out
}

// readFailed is res of a change that is made when name, the read of what it made, failed with err.
func readFailed(res Result, name string, err error) Result {
	res.Warnings = append(res.Warnings, fmt.Sprintf("done, but %s, which reads the result, failed: %v", name, err))
	return res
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

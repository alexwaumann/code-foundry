package command

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

var (
	pageArgsArg    = ArgSpec{Name: "args", Type: String, Description: `Typed arguments for the page operation as a JSON object, e.g. {"task":"review"}`}
	pageVersionArg = ArgSpec{Name: "version", Type: Int, Description: "Require this page or view version (default: current)"}
)

// PluginPageRequest names one operation. No operation means describe the
// page. The host obtains the document binding from its own live watch.
type PluginPageRequest struct {
	Surface                                   *v1.GetSurfaceRequest
	Version                                   uint64
	Read, Invoke, Request, Snapshot, ArgsJSON string
	// Select are the paths of the fields that Read returns, none for all of them.
	Select []string
	// Yes answers the question of the command behind Invoke (the CLI's --yes).
	Yes bool
}

// PluginPageBackend is local to the daemon's registry. The CLI uses the
// command service. It never receives a document binding or a package.
type PluginPageBackend interface {
	RunPluginPage(context.Context, PluginPageRequest) (Result, error)
}

func pluginPage(ctx context.Context, b PluginSurfaceBackend, c Context, a Args, settle time.Duration) (Result, error) {
	if c.Origin != OriginCLI {
		return Result{}, Failed(errors.New("headless page operations require the CLI"))
	}
	if a.Bool("watch") || a.Has("shot") || a.Has("design") {
		return Result{}, InvalidArg("surface", "inspect a page separately from --shot, --design and --watch")
	}
	if a.Has("action") || a.Has("key") || a.Has("value") || a.Has("values") || a.Has("asked") {
		return Result{}, InvalidArg("surface", "choose either an element or a page operation")
	}
	n := 0
	if a.Bool("model") {
		n++
	}
	for _, flag := range []string{"read", "invoke", "request", "snapshot"} {
		if a.Has(flag) {
			if a.String(flag) == "" {
				return Result{}, InvalidArg(flag, "name the operation or source")
			}
			n++
		}
	}
	if n != 1 {
		return Result{}, InvalidArg("surface", "choose one operation (--model, --read or --snapshot on plugin surface, --invoke or --request on plugin act)")
	}
	if a.Has("select") && !a.Has("read") {
		return Result{}, InvalidArg("select", "requires --read")
	}
	if a.Has("version") && a.Int("version") < 1 {
		return Result{}, InvalidArg("version", "expected a positive version")
	}
	raw := "{}"
	if a.Has("args") {
		if !a.Has("read") && !a.Has("invoke") && !a.Has("request") {
			return Result{}, InvalidArg("args", "requires --read, --invoke or --request")
		}
		raw = a.String("args")
		var obj map[string]json.RawMessage
		if len(raw) > 8<<10 || json.Unmarshal([]byte(raw), &obj) != nil || obj == nil {
			return Result{}, InvalidArg("args", "expected a JSON object up to 8 KiB")
		}
	}
	p, ok := b.(PluginPageBackend)
	if !ok {
		return Result{}, Failed(errors.New("this host cannot inspect plugin pages"))
	}
	ref, err := surfaceRef(c, a)
	if err != nil {
		return Result{}, err
	}
	return p.RunPluginPage(ctx, PluginPageRequest{
		Surface: &v1.GetSurfaceRequest{Ref: ref, SettleMs: int32(settle.Milliseconds())},
		Version: uint64(a.Int("version")), Read: a.String("read"), Invoke: a.String("invoke"), Request: a.String("request"), Snapshot: a.String("snapshot"), ArgsJSON: raw,
		Select: SelectPaths(a.String("select")),
		Yes:    ConfirmedIn(ctx), // the CLI's --yes: the backend takes nobody else
	})
}

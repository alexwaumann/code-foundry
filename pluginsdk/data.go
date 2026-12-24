package pluginsdk

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// DataParams name a resource and what is wanted of it. Args is its argument object, {} if
// absent, and Select the paths of the fields wanted, all of them if empty.
type DataParams struct {
	// Resource is the resource's name: "pr.get" for pageapi.PRGet.
	Resource string `json:"resource"`
	// Args are its arguments as a JSON object.
	Args json.RawMessage `json:"args,omitempty"`
	// Select are the paths of fields of the result, as Read takes them.
	Select []string `json:"select,omitempty"`
}

// Read reads one of the app's resources, such as pageapi.PRReviewers: what pages read, with the
// same arguments and the same result.
//
//	pr, err := pluginsdk.Read(ctx, h, pageapi.PRReviewers, pageapi.PRReviewersArgs{PullRequestTarget: pageapi.PullRequestTarget{Repo: "o/r", Number: 7}})
//
// With paths it selects fields of the result: dotted names as they are in JSON, which go
// through a list to each of its elements ("items.login", "items.requested").
// The result has those fields alone, and the others are zero. A path that the result does not
// have is refused.
//
// The error has a code that says what to do next (pageapi.CodeOf). What only an open page can
// use, such as pageapi.FileURL, is refused.
func Read[A, R any](ctx context.Context, h *Host, resource pageapi.Readable[A, R], args A, paths ...string) (R, error) {
	var out R
	op := resource.Declaration()
	params, err := dataParams(op, args, paths)
	if err != nil {
		return out, err
	}
	var res hostkit.DataValue
	if err := h.conn.Call(ctx, hostkit.MethodDataRead, params, &res); err != nil {
		return out, dataError(err)
	}
	return dataValue[R](op, res)
}

// Update is what a watch has to say: the whole value as it is now, or why it cannot be read now.
type Update[R any] struct {
	// Value is the resource's value, the zero one if there is none to show (Kept).
	Value R
	// Err has a code (pageapi.CodeOf). The watch goes on, and the next update may have a new
	// value: one that is unavailable is tried again by itself, and any other error stays until
	// something changes.
	Err error
	// Kept, beside an Err: Value is the last one that was read, and nothing says that it is wrong,
	// as while the user is offline. Show it. Without it there is nothing to show, also not what an
	// earlier update had: it is gone, or not for this user any more.
	Kept bool
}

// Watch follows one of the app's resources. The channel gets its value now and each later one
// in which something is different, always whole: a receiver that is slow misses the values in
// between and never the newest. With paths, as Read has them, it gets the selected fields, and
// hears of nothing but a change in those. Everybody who watches the same resource with the same
// arguments shares the host's work, whatever they select.
//
//	updates, err := pluginsdk.Watch(ctx, h, pageapi.PRReviewers, args, "items.login")
//	for u := range updates {
//
// It ends, and the channel closes, with ctx or the plugin's process. The process ends with the
// daemon or the plugin's own restart, so start what must always run in Plugin.Init, which runs
// again in the next one. Init may wait for the first update.
//
// Use a context that ends when the watch is not needed any more, as when the surface it is for
// closes. A plugin has a limited number of them at a time, and the watch is one of them until
// its channel closes.
func Watch[A, R any](ctx context.Context, h *Host, resource pageapi.WatchOp[A, R], args A, paths ...string) (<-chan Update[R], error) {
	op := resource.Declaration()
	params, err := dataParams(op, args, paths)
	if err != nil {
		return nil, err
	}
	// The calls of a watch outlive ctx, since an answer that nobody waits for would be a watch
	// that nobody ends. They end with the connection.
	calls := context.WithoutCancel(ctx)
	var ref hostkit.DataWatchRef
	if err := h.conn.Call(calls, hostkit.MethodDataWatch, params, &ref); err != nil {
		return nil, dataError(err)
	}
	out := make(chan Update[R], 1)
	// The host answers the data/next that waits once the watch is over.
	context.AfterFunc(ctx, func() { _ = h.insist(calls, hostkit.MethodDataUnwatch, ref, nil) })
	go func() {
		defer close(out)
		for {
			var next hostkit.DataValue
			if err := h.insist(calls, hostkit.MethodDataNext, ref, &next); err != nil {
				return
			}
			if ctx.Err() != nil {
				continue // until the host says that it is over, which is what the close tells
			}
			var u Update[R]
			u.Value, u.Err = dataValue[R](op, next)
			if next.Error != "" && len(next.Data) > 0 {
				last, err := dataValue[R](op, hostkit.DataValue{Data: next.Data})
				u.Value, u.Kept = last, err == nil
			}
			// Only this goroutine sends, so there is room once the last one is out.
			select {
			case <-out:
			default:
			}
			out <- u
		}
	}()
	return out, nil
}

// busyPause is how long a call of a watch waits after the host had no room for it.
const busyPause = 20 * time.Millisecond

// insist is a call that is made again while the host has too many others of this plugin under
// way. Those are none of the watch's doing, and it must not be lost to them, nor go on at the
// host when it is over here.
func (h *Host) insist(ctx context.Context, method string, params, result any) error {
	for {
		err := h.conn.Call(ctx, method, params, result)
		if ErrorCode(err) != CodeRateLimited {
			return err
		}
		select {
		case <-time.After(busyPause):
		case <-h.conn.Done():
			return ErrClosed
		}
	}
}

func dataParams(op pageapi.Operation, args any, paths []string) (DataParams, error) {
	raw, err := json.Marshal(args)
	if err != nil {
		return DataParams{}, pageapi.Errorf(pageapi.Invalid, "%s: the arguments: %w", op.Name, err)
	}
	return DataParams{Resource: op.Name, Args: raw, Select: paths}, nil
}

func dataValue[R any](op pageapi.Operation, v hostkit.DataValue) (R, error) {
	var out R
	if v.Error != "" {
		return out, &pageapi.Error{Code: v.Code, Err: errors.New(v.Error)}
	}
	if err := json.Unmarshal(v.Data, &out); err != nil {
		return out, pageapi.Errorf(pageapi.Failed, "%s: %w", op.Name, err)
	}
	return out, nil
}

// dataError gives the failure of a call its code: the host's, or one that says that the call
// did not get that far.
func dataError(err error) error {
	var e *Error
	switch {
	case errors.Is(err, ErrClosed):
		return &pageapi.Error{Code: pageapi.Unavailable, Err: err}
	case errors.Is(err, context.DeadlineExceeded):
		return &pageapi.Error{Code: pageapi.Timeout, Err: err}
	case errors.Is(err, ErrTooLong):
		return &pageapi.Error{Code: pageapi.Invalid, Err: err}
	case !errors.As(err, &e):
		return err
	case e.Code == CodeRateLimited:
		return &pageapi.Error{Code: pageapi.Unavailable, Err: err}
	}
	var d hostkit.DataErrorData
	if json.Unmarshal(e.Data, &d) != nil || d.Code == "" {
		d.Code = pageapi.Failed
	}
	return &pageapi.Error{Code: d.Code, Err: err}
}

package pluginsdk

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// DataCapability is announced by a host that answers the requests below.
const DataCapability = "data"

// The app's data for a plugin's backend (Read, Watch): the same resources, arguments and
// values as a page's, by the declarations in pageapi.
const (
	// MethodDataRead (plugin → host) reads a resource once (DataParams); the answer is a
	// DataValue. A failure is a JSON-RPC error whose data is a DataErrorData.
	MethodDataRead = "data/read"
	// MethodDataWatch (plugin → host) starts a watch of a resource (DataParams) and answers
	// with its id (DataWatchRef). It is the plugin's until data/unwatch, or until its process
	// ends.
	MethodDataWatch = "data/watch"
	// MethodDataNext (plugin → host, DataWatchRef) waits until the watch has a value that it
	// has not answered with yet, and answers with the newest (DataValue): values in between
	// are skipped. An error is an answer too, with the last value if that still stands, and the
	// watch goes on after it. The plugin asks
	// again when it has taken the answer, so a slow one never has values waiting for it.
	MethodDataNext = "data/next"
	// MethodDataUnwatch (plugin → host, DataWatchRef) ends a watch, and its data/next. Once it
	// is answered, the watch no longer counts as one of the plugin's.
	MethodDataUnwatch = "data/unwatch"
)

// DataParams name a resource and what is wanted of it. Args is its argument object, {} if
// absent, and Select the paths of the fields wanted, all of them if empty.
type DataParams struct {
	Resource string          `json:"resource"`
	Args     json.RawMessage `json:"args,omitempty"`
	Select   []string        `json:"select,omitempty"`
}

// DataWatchRef is a watch.
type DataWatchRef struct {
	Watch string `json:"watch"`
}

// DataValue is one whole value of a resource, or why it cannot be read now: Error, and Code
// beside it. A watch then has the last value as Data, unless the failure is that there is none
// any more (pageapi.ErrorCode.KeepsValue).
type DataValue struct {
	Data  json.RawMessage   `json:"data,omitempty"`
	Error string            `json:"error,omitempty"`
	Code  pageapi.ErrorCode `json:"code,omitempty"`
}

// DataErrorData is the data of the JSON-RPC error of a read or a watch that failed.
type DataErrorData struct {
	Code pageapi.ErrorCode `json:"code"`
}

// Read reads one of the app's resources, such as pageapi.PRDetail: what pages read, with the
// same arguments and the same result.
//
//	pr, err := pluginsdk.Read(ctx, h, pageapi.PRDetail, pageapi.PullRequestTarget{Repo: "o/r", Number: 7})
//
// With paths it selects fields of the result: dotted names as they are in JSON, which go
// through a list to each of its elements ("detail.summary.title", "detail.commit.checkRuns.name").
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
	var res DataValue
	if err := h.conn.Call(ctx, MethodDataRead, params, &res); err != nil {
		return out, h.dataError(op, err)
	}
	return dataValue[R](op, res)
}

// Update is what a watch has to say: the whole value as it is now, or why it cannot be read now.
type Update[R any] struct {
	Value R
	// Err has a code (pageapi.CodeOf). The watch goes on, and the next update may have a new
	// value: one that is unavailable is tried again by itself, and any other error stays until
	// something changes.
	Err error
	// Kept, beside an Err: Value is the last one that was read, and nothing says that it is wrong,
	// as while the user is offline. Show it. Without it there is nothing to show, also not what an
	// earlier update had: it is gone, or not for this user any more. A Code Foundry from before
	// this never sets it, and gives no Value with an Err.
	Kept bool
}

// Watch follows one of the app's resources. The channel gets its value now and each later one
// in which something is different, always whole: a receiver that is slow misses the values in
// between and never the newest. With paths, as Read has them, it gets the selected fields, and
// hears of nothing but a change in those. Everybody who watches the same resource with the same
// arguments shares the host's work, whatever they select.
//
//	updates, err := pluginsdk.Watch(ctx, h, pageapi.PRDetail, target, "detail.summary.title")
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
	var ref DataWatchRef
	if err := h.conn.Call(calls, MethodDataWatch, params, &ref); err != nil {
		return nil, h.dataError(op, err)
	}
	out := make(chan Update[R], 1)
	// The host answers the data/next that waits once the watch is over.
	context.AfterFunc(ctx, func() { _ = h.insist(calls, MethodDataUnwatch, ref, nil) })
	go func() {
		defer close(out)
		for {
			var next DataValue
			if err := h.insist(calls, MethodDataNext, ref, &next); err != nil {
				return
			}
			if ctx.Err() != nil {
				continue // until the host says that it is over, which is what the close tells
			}
			var u Update[R]
			u.Value, u.Err = dataValue[R](op, next)
			if next.Error != "" && len(next.Data) > 0 {
				last, err := dataValue[R](op, DataValue{Data: next.Data})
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

func dataValue[R any](op pageapi.Operation, v DataValue) (R, error) {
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
func (h *Host) dataError(op pageapi.Operation, err error) error {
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
	case e.Code == CodeMethodNotFound && !h.HasCapability(DataCapability):
		return pageapi.Errorf(pageapi.Unavailable, "%s: this Code Foundry is too old to give a plugin's backend its data: %w", op.Name, err)
	case e.Code == CodeRateLimited:
		return &pageapi.Error{Code: pageapi.Unavailable, Err: err}
	}
	var d DataErrorData
	if json.Unmarshal(e.Data, &d) != nil || d.Code == "" {
		d.Code = pageapi.Failed
	}
	return &pageapi.Error{Code: d.Code, Err: err}
}

// DataError is the JSON-RPC error of a read or a watch that failed with err, for a host:
// its data has the code (DataErrorData).
func DataError(code pageapi.ErrorCode, text string) *Error {
	e := &Error{Code: CodeInternal, Message: text}
	switch code {
	case pageapi.Invalid:
		e.Code = CodeInvalidParams
	case pageapi.NotFound:
		e.Code = CodeNotFound
	case pageapi.Unavailable, pageapi.Timeout, pageapi.TooMany:
		e.Code = CodeUnavailable
	}
	e.Data = json.RawMessage(fmt.Sprintf(`{"code":%q}`, string(code)))
	return e
}

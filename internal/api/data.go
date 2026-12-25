package api

import (
	"context"
	"encoding/json"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// DataSource is the app's resources for a caller without a page (*plugin.Manager).
type DataSource interface {
	ReadData(ctx context.Context, c plugin.DataCall) plugin.ResourceSnapshot
	WatchData(ctx context.Context, c plugin.DataCall) (<-chan plugin.ResourceSnapshot, error)
}

// Data implements codefoundryv1connect.DataServiceHandler, and the reads of data.read.
type Data struct{ source DataSource }

var (
	_ codefoundryv1connect.DataServiceHandler = (*Data)(nil)
	_ command.DataBackend                     = (*Data)(nil)
	_ DataSource                              = (*plugin.Manager)(nil)
)

// NewData returns a DataService handler.
func NewData(source DataSource) *Data { return &Data{source: source} }

// Route mounts the service.
func (h *Data) Route(opts ...connect.HandlerOption) Route {
	path, handler := codefoundryv1connect.NewDataServiceHandler(h, opts...)
	return Route{Path: path, Handler: handler}
}

// dataFailure is a refused or failed read, with the resource's own code as a detail. Connect's
// is one of two whatever went wrong: CodeCanceled would say that the daemon is gone, and the
// CLI would look for another.
func dataFailure(err error) error {
	code, about := connect.CodeFailedPrecondition, plugin.ReadErrorCode(err)
	if about == pageapi.Invalid {
		code = connect.CodeInvalidArgument
	}
	return saying(connect.NewError(code, errors.New(plugin.PageErrorText(err))), about)
}

// tooLarge is err for what is over a size limit. Connect has one code for that and for a rate
// limit, which without this detail it means to a page and to the CLI.
func tooLarge(err error) error {
	return saying(connect.NewError(connect.CodeResourceExhausted, err), pageapi.TooLarge)
}

// saying is err with the code that a page and the CLI read, where Connect's is not enough.
func saying(err *connect.Error, code pageapi.ErrorCode) *connect.Error {
	if d, derr := connect.NewErrorDetail(&v1.PageCallFailure{Code: string(code)}); derr == nil {
		err.AddDetail(d)
	}
	return err
}

// ReadData answers data.read.
func (h *Data) ReadData(ctx context.Context, q command.DataRequest) (json.RawMessage, error) {
	got := h.source.ReadData(ctx, plugin.DataCall{Resource: q.Resource, Args: q.ArgsJSON, Select: q.Select, Thread: q.ThreadID, By: q.By})
	if got.Err != nil {
		return nil, dataFailure(got.Err)
	}
	return got.Data, nil
}

// Watch follows a resource until the caller goes. The thread that a request names is the one it
// is about; who asks is the thread of its token, as for data.read.
func (h *Data) Watch(ctx context.Context, req *connect.Request[v1.WatchDataRequest], stream *connect.ServerStream[v1.WatchDataResponse]) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	q := req.Msg
	ch, err := h.source.WatchData(ctx, plugin.DataCall{
		Resource: q.Resource, Args: q.ArgsJson, Select: q.Select, Thread: q.ThreadId,
		By: command.Asker{Agent: capability.CallerFromContext(ctx).Agent, Thread: asker(ctx, q.ThreadId)},
	})
	if err != nil {
		return dataFailure(err)
	}
	return sendWatch(ctx, ch, stream.Send)
}

// sendWatch sends what ch has until it closes or the caller goes, with a heartbeat first and
// whenever nothing else was sent for a while. A watch costs nothing once it returns: ctx, which
// the caller's going ends, ends what fills ch.
func sendWatch(ctx context.Context, ch <-chan plugin.ResourceSnapshot, send func(*v1.WatchDataResponse) error) error {
	if err := send(&v1.WatchDataResponse{Heartbeat: &v1.StreamHeartbeat{}}); err != nil {
		return err
	}
	beat := newHeartbeat(0)
	defer beat.Stop()
	for {
		msg := &v1.WatchDataResponse{}
		select {
		case <-ctx.Done():
			return nil
		case <-beat.C():
			msg.Heartbeat = &v1.StreamHeartbeat{}
		case ev, ok := <-ch:
			if !ok {
				return nil
			}
			msg.DataJson, msg.Cleared = string(ev.Data), ev.Cleared
			if ev.Err != nil {
				msg.Error, msg.Code = plugin.PageErrorText(ev.Err), string(plugin.ReadErrorCode(ev.Err))
			}
		}
		beat.Reset()
		if err := send(msg); err != nil {
			return err
		}
	}
}

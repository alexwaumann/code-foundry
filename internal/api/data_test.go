package api

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// fakeData answers with what it is given, and keeps what it was asked.
type fakeData struct {
	values []plugin.ResourceSnapshot
	err    error
	asked  plugin.DataCall
}

func (f *fakeData) ReadData(_ context.Context, c plugin.DataCall) plugin.ResourceSnapshot {
	f.asked = c
	return f.values[0]
}

func (f *fakeData) WatchData(_ context.Context, c plugin.DataCall) (<-chan plugin.ResourceSnapshot, error) {
	f.asked = c
	ch := make(chan plugin.ResourceSnapshot, len(f.values))
	for _, v := range f.values {
		ch <- v
	}
	close(ch)
	return ch, f.err
}

// watchCommand serves CommandService with a registry whose command.list reads f, as caller
// by.
func watchCommand(t *testing.T, f *fakeData, by capability.Caller) codefoundryv1connect.CommandServiceClient {
	t.Helper()
	reg := command.NewRegistry()
	reg.SetData(NewData(f))
	if err := command.RegisterCommandList(reg); err != nil {
		t.Fatal(err)
	}
	srv := asIf(t, by, NewCommand(reg).WithData(f).Route())
	return codefoundryv1connect.NewCommandServiceClient(srv.Client(), srv.URL)
}

// A command's --watch sends the values and the failures with their codes, and goes on after a
// failure.
func TestWatchCommand(t *testing.T) {
	f := &fakeData{values: []plugin.ResourceSnapshot{
		{Data: json.RawMessage(`{"n":1}`)}, {Err: pageapi.Errorf(pageapi.Unavailable, "offline")}, {Data: json.RawMessage(`{"n":2}`)},
		{Data: json.RawMessage(`{"n":2}`), Err: pageapi.Errorf(pageapi.Unavailable, "offline")}, {Err: pageapi.Errorf(pageapi.NotFound, "gone"), Cleared: true},
	}}
	c := watchCommand(t, f, capability.Caller{Agent: true, Thread: "s-1"})
	watch := func() (got []string, err error) {
		t.Helper()
		s, err := c.Watch(t.Context(), connect.NewRequest(&v1.WatchCommandRequest{Name: "command.list", Args: map[string]string{"kind": "read", "select": "n"},
			Context: &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_CLI, ActiveThreadId: "s-1"}}))
		if err != nil {
			t.Fatal(err)
		}
		defer s.Close()
		for first := true; s.Receive(); first = false {
			if beat := s.Msg().Heartbeat != nil; first && !beat {
				t.Error("the first message does not say that the watch is there")
			}
			if m := told(s.Msg()); m != "" {
				got = append(got, m)
			}
		}
		return got, s.Err()
	}
	want := []string{`{"n":1}`, "unavailable: offline", `{"n":2}`, `unavailable: offline {"n":2}`, "not-found: gone cleared"}
	if got, err := watch(); err != nil || !slices.Equal(got, want) {
		t.Errorf("got %q %v, want %q", got, err, want)
	}
	if want := (plugin.DataCall{Resource: "command.list", Args: `{"kind":"read"}`, Select: []string{"n"}, Thread: "s-1", By: command.Asker{Agent: true, Thread: "s-1"}}); !reflect.DeepEqual(f.asked, want) {
		t.Errorf("asked %+v, want %+v", f.asked, want)
	}
	f.err = pageapi.Errorf(pageapi.Invalid, "no such field")
	if got, err := watch(); got != nil || connect.CodeOf(err) != connect.CodeInvalidArgument || failureCode(t, err) != "invalid" {
		t.Errorf("refused: %q %v", got, err)
	}
}

// A failed read has its code as a detail, and never a code of Connect's that says the daemon
// is gone: the CLI would go and look for it.
func TestReadDataFailures(t *testing.T) {
	for _, tc := range []struct {
		err  error
		code string
		want connect.Code
	}{
		{pageapi.Errorf(pageapi.Invalid, "why"), "invalid", connect.CodeInvalidArgument},
		{pageapi.Errorf(pageapi.Unavailable, "why"), "unavailable", connect.CodeFailedPrecondition},
		{&pageapi.Error{Code: pageapi.Unavailable, Err: connect.NewError(connect.CodeUnavailable, errors.New("why"))}, "unavailable", connect.CodeFailedPrecondition},
		{connect.NewError(connect.CodeCanceled, errors.New("why")), "failed", connect.CodeFailedPrecondition},
	} {
		_, err := NewData(&fakeData{values: []plugin.ResourceSnapshot{{Err: tc.err}}}).ReadData(t.Context(), command.DataRequest{Resource: "pr.list"})
		var ce *connect.Error
		if !errors.As(err, &ce) || ce.Code() != tc.want || ce.Message() != "why" || failureCode(t, err) != tc.code {
			t.Errorf("%v: got %v (%s), want %v (%s)", tc.err, err, failureCode(t, err), tc.want, tc.code)
		}
	}
}

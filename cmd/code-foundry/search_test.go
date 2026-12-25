package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// endedSearch is a daemon whose searches have ended when they are followed.
type endedSearch struct {
	codefoundryv1connect.UnimplementedCommandServiceHandler
	entry pageapi.SearchEntry
	gone  bool // forgotten before it is followed
}

func (s endedSearch) Invoke(_ context.Context, req *connect.Request[v1.InvokeCommandRequest]) (*connect.Response[v1.InvokeCommandResponse], error) {
	if req.Msg.GetName() != "search.start" || req.Msg.GetArgs()["wait"] != "false" {
		return nil, connect.NewError(connect.CodeInvalidArgument, fmt.Errorf("unexpected %s %v", req.Msg.GetName(), req.Msg.GetArgs()))
	}
	running := s.entry
	running.State = "running"
	js, err := json.Marshal(running)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&v1.InvokeCommandResponse{ResultJson: string(js)}), nil
}

func (s endedSearch) Watch(_ context.Context, req *connect.Request[v1.WatchCommandRequest], stream *connect.ServerStream[v1.WatchCommandResponse]) error {
	if req.Msg.GetName() != "search.list" || req.Msg.GetArgs()["search"] != s.entry.ID {
		return connect.NewError(connect.CodeInvalidArgument, fmt.Errorf("unexpected %s %v", req.Msg.GetName(), req.Msg.GetArgs()))
	}
	if s.gone {
		return stream.Send(&v1.WatchCommandResponse{Error: "no search q-1", Code: string(pageapi.NotFound)})
	}
	js, err := json.Marshal(pageapi.SearchHistory{Items: []pageapi.SearchEntry{s.entry}})
	if err != nil {
		return err
	}
	return stream.Send(&v1.WatchCommandResponse{DataJson: string(js)})
}

// A search that failed is a failed call, with --json as without, and one that is gone says so.
func TestAgentSearchEnds(t *testing.T) {
	for _, tt := range []struct {
		name   string
		state  pageapi.SearchState
		why    string
		gone   bool
		json   bool
		exit   int
		stdout string // what it starts with
	}{
		{"done, json", "done", "", false, true, 0, `{"id":"q-1",`},
		{"failed", "failed", "signed out", false, false, 1, ""},
		{"failed, json", "failed", "signed out", false, true, 1, `{"error":"signed out","code":"failed","data":{"id":"q-1",`},
		{"forgotten meanwhile, json", "running", "", true, true, 1, `{"error":"no search q-1","code":"not-found"}`},
	} {
		t.Run(tt.name, func(t *testing.T) {
			_, h := codefoundryv1connect.NewCommandServiceHandler(endedSearch{entry: pageapi.SearchEntry{
				ID: "q-1", Mode: "agent", Query: "where", State: tt.state, Error: tt.why, Hits: []pageapi.SearchHit{}, Steps: []pageapi.SearchStep{}}, gone: tt.gone})
			srv := httptest.NewUnstartedServer(h)
			srv.EnableHTTP2 = true
			srv.StartTLS()
			defer srv.Close()
			c := &client.Client{Command: codefoundryv1connect.NewCommandServiceClient(srv.Client(), srv.URL)}
			cl, stdout, stderr := newTestCLI()
			cl.asJSON = tt.json
			code := cl.finish(presentAgentSearch(t.Context(), cl, c, nil, map[string]string{"question": "where"}, tt.json))
			if code != tt.exit || !strings.HasPrefix(stdout.String(), tt.stdout) || strings.Count(stdout.String(), "\n") != 1 {
				t.Errorf("exit code %d, want %d; stdout %q, stderr %q", code, tt.exit, stdout.String(), stderr.String())
			}
		})
	}
}

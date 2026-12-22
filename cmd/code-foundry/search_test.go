package main

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/client"
)

// endedSearch is a daemon whose searches have ended when they are asked for.
type endedSearch struct {
	codefoundryv1connect.UnimplementedSearchServiceHandler
	entry *v1.SearchEntry
}

func (s endedSearch) StartAgent(context.Context, *connect.Request[v1.StartAgentSearchRequest]) (*connect.Response[v1.StartAgentSearchResponse], error) {
	return connect.NewResponse(&v1.StartAgentSearchResponse{Entry: s.entry}), nil
}

func (s endedSearch) Watch(context.Context, *connect.Request[v1.WatchSearchRequest], *connect.ServerStream[v1.SearchWatchEvent]) error {
	return nil
}

func (s endedSearch) Get(context.Context, *connect.Request[v1.GetSearchRequest]) (*connect.Response[v1.GetSearchResponse], error) {
	return connect.NewResponse(&v1.GetSearchResponse{Entry: s.entry}), nil
}

// A search that failed is a failed call, with --json as without.
func TestAgentSearchEnds(t *testing.T) {
	for _, tt := range []struct {
		name   string
		status v1.SearchStatus
		why    string
		json   bool
		exit   int
		stdout string // what it starts with
	}{
		{"done, json", v1.SearchStatus_SEARCH_STATUS_DONE, "", true, 0, `{"id":"q-1",`},
		{"failed", v1.SearchStatus_SEARCH_STATUS_FAILED, "signed out", false, 1, ""},
		{"failed, json", v1.SearchStatus_SEARCH_STATUS_FAILED, "signed out", true, 1, `{"error":"signed out","code":"failed","data":{"id":"q-1",`},
	} {
		t.Run(tt.name, func(t *testing.T) {
			_, h := codefoundryv1connect.NewSearchServiceHandler(endedSearch{entry: &v1.SearchEntry{
				Id: "q-1", Mode: v1.SearchMode_SEARCH_MODE_AGENT, Query: "where", Status: tt.status, Error: tt.why}})
			srv := httptest.NewServer(h)
			defer srv.Close()
			c := &client.Client{Search: codefoundryv1connect.NewSearchServiceClient(srv.Client(), srv.URL)}
			cl, stdout, stderr := newTestCLI()
			cl.asJSON = tt.json
			code := cl.finish(presentAgentSearch(t.Context(), cl, c, nil, map[string]string{"question": "where"}, tt.json))
			if code != tt.exit || !strings.HasPrefix(stdout.String(), tt.stdout) || strings.Count(stdout.String(), "\n") != 1 {
				t.Errorf("exit code %d, want %d; stdout %q, stderr %q", code, tt.exit, stdout.String(), stderr.String())
			}
		})
	}
}

package pageop

import (
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// What thread.search takes beside role user, and what full holds it to.
func TestThreadSearchArgs(t *testing.T) {
	n := func(v int32) *int32 { return &v }
	for _, tt := range []struct {
		name  string
		args  pageapi.ThreadSearchArgs
		limit int32
		err   string
	}{
		{name: "one thread", args: pageapi.ThreadSearchArgs{Role: "user", Thread: " s-1 "}, limit: 50},
		{name: "whole, at most 50", args: pageapi.ThreadSearchArgs{Role: "user", Full: true}, limit: 50},
		{name: "whole, over that", args: pageapi.ThreadSearchArgs{Role: "user", Full: true, Limit: n(51)}, err: "at most 50"},
		{name: "without a project and in projects", args: pageapi.ThreadSearchArgs{Role: "user", NoProject: true, Projects: []string{"web"}}, err: "not with projects"},
		{name: "a thread without role user", args: pageapi.ThreadSearchArgs{Query: "fix", Thread: "s-1"}, err: "go with role user"},
		{name: "full without role user", args: pageapi.ThreadSearchArgs{Query: "fix", Full: true}, err: "go with role user"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			a := tt.args
			err := threadSearch{}.Normalize(&a)
			if tt.err != "" {
				if err == nil || !strings.Contains(err.Error(), tt.err) {
					t.Fatalf("err = %v, want %q", err, tt.err)
				}
				return
			}
			if err != nil || *a.Limit != tt.limit || strings.TrimSpace(a.Thread) != a.Thread {
				t.Errorf("err %v, limit %d, thread %q", err, *a.Limit, a.Thread)
			}
		})
	}
}

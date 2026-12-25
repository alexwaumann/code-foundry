package command_test

import (
	"encoding/json"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// withListOne registers thread.list on reg, over b, with a read that gives a row for each
// thread named. thread.list with one thread prints all that b knows of it.
func withListOne(t *testing.T, reg *command.Registry, b command.ThreadBackend) *commandtest.Data {
	t.Helper()
	if err := command.RegisterThreadList(reg, command.ThreadListDeps{Thread: b, Project: &commandtest.Project{}}); err != nil {
		t.Fatal(err)
	}
	return commandtest.WithData(reg).AnswerFunc("thread.list", func(args json.RawMessage) (any, error) {
		var a struct {
			Thread []string `json:"thread"`
		}
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, err
		}
		out := pageapi.ThreadListResult{Items: []pageapi.ThreadSummary{}}
		for _, id := range a.Thread {
			out.Items = append(out.Items, pageapi.ThreadSummary{ID: id})
		}
		out.Total = int32(len(out.Items))
		return out, nil
	})
}

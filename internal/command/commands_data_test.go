package command_test

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// dataReads answers data.read and keeps what it was asked.
type dataReads struct {
	asked []command.DataRequest
	err   error
}

func (d *dataReads) ReadData(_ context.Context, q command.DataRequest) (json.RawMessage, error) {
	d.asked = append(d.asked, q)
	return json.RawMessage(`{"title":"a <b>","n":[1,2]}`), d.err
}

func dataRegistry(t *testing.T) (*command.Registry, *dataReads) {
	t.Helper()
	r, b := command.NewRegistry(), &dataReads{}
	if err := command.RegisterData(r, b); err != nil {
		t.Fatal(err)
	}
	return r, b
}

func TestDataList(t *testing.T) {
	r, _ := dataRegistry(t)
	list := func(args map[string]string) command.Result {
		t.Helper()
		res, err := r.Invoke(t.Context(), command.Context{}, "data.list", args)
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	all := list(nil)
	lines := strings.Split(all.Message, "\n")
	if len(lines) != len(pageapi.Resources())+1 {
		t.Errorf("%d lines for %d resources", len(lines), len(pageapi.Resources()))
	}
	for _, want := range []string{"pr.detail", "thread.get"} {
		if !strings.Contains(all.Message, "\n"+want+" ") {
			t.Errorf("%s is not listed", want)
		}
	}
	for _, page := range []string{"file.url", "companion.status", "pr.merge"} {
		if strings.Contains(all.Message, "\n"+page+" ") {
			t.Errorf("%s is listed, and only a page can call it", page)
		}
	}

	one := list(map[string]string{"resource": "thread.list", "paths": "true"}).Message
	for _, want := range []string{
		"thread.list (read and watch): The user's threads",
		"\n  [status]: busy or idle or attention or error\n",
		"\n  [limit]: number. At most this many",
		"\nfields:\n  items\n  items.id\n",
		"\n  items.checkouts.path\n",
	} {
		if !strings.Contains(one, want) {
			t.Errorf("no %q in\n%s", want, one)
		}
	}
	if got := list(map[string]string{"resource": "thread.search"}).Message; !strings.HasPrefix(got, "thread.search (read only): ") {
		t.Errorf("thread.search cannot be watched:\n%s", got)
	}
	// An object's own fields stand where it is declared, and a thread is the caller's if left out.
	if got := list(map[string]string{"resource": "git.compare"}).Message; !strings.Contains(got, "[base]: {") {
		t.Errorf("no members of base in\n%s", got)
	}
	if got := list(map[string]string{"resource": "pr.checks"}).Message; !strings.Contains(got, "[thread]: string. The thread's id. Yours if left out.") {
		t.Errorf("no thread in\n%s", got)
	}

	if _, err := r.Invoke(t.Context(), command.Context{}, "data.list", map[string]string{"resource": "file.url"}); !errors.Is(err, command.ErrInvalidArgs) || !strings.Contains(err.Error(), "open page") {
		t.Errorf("file.url: %v", err)
	}
}

func TestDataRead(t *testing.T) {
	r, b := dataRegistry(t)
	res, err := r.Invoke(t.Context(), command.Context{ActiveThreadID: "s-1"}, "data.read",
		map[string]string{"resource": "pr.detail", "args": `{"number":7}`, "select": "a.b, c\nd,"})
	if err != nil {
		t.Fatal(err)
	}
	want := []command.DataRequest{{Resource: "pr.detail", ArgsJSON: `{"number":7}`, Select: []string{"a.b", "c", "d"}, ThreadID: "s-1", By: command.Asker{Thread: "s-1"}}}
	if !reflect.DeepEqual(b.asked, want) {
		t.Errorf("asked %+v, want %+v", b.asked, want)
	}
	if want := "{\n  \"title\": \"a <b>\",\n  \"n\": [\n    1,\n    2\n  ]\n}"; res.Message != want {
		t.Errorf("prints %s, want %s", res.Message, want)
	}
	if js, err := res.EncodeJSON(); err != nil || !json.Valid([]byte(js)) || strings.Contains(js, "\n") {
		t.Errorf("--json gives %s, %v", js, err)
	}
	b.err = pageapi.Errorf(pageapi.NotFound, "no such pull request")
	if _, err := r.Invoke(t.Context(), command.Context{}, "data.read", map[string]string{"resource": "pr.detail"}); pageapi.CodeOf(err) != pageapi.NotFound {
		t.Errorf("a failed read: %v", err)
	}
}

// Invoke has no way to print more than once.
func TestDataWatchIsTheCLIs(t *testing.T) {
	r, b := dataRegistry(t)
	if _, err := r.Invoke(t.Context(), command.Context{}, "data.watch", map[string]string{"resource": "pr.viewer"}); err == nil || len(b.asked) != 0 {
		t.Errorf("data.watch: %v, asked %v", err, b.asked)
	}
}

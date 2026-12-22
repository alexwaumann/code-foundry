package pageop_test

import (
	"context"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"

	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/all"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/pageop/pageoptest"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func deps() pageop.Deps { return pageoptest.Deps() }

func providers(t *testing.T, d pageop.Deps) []plugin.Provider {
	t.Helper()
	out, err := pageop.Providers(d)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// Every declared read and action has exactly one provider, every provider a declaration, and
// what each read answers with the declared fields.
func TestEveryOperationHasAProvider(t *testing.T) {
	if err := plugintest.CheckProviders(providers(t, deps())); err != nil {
		t.Fatal(err)
	}
}

// Without one of its sources a provider would fail at the first page that asks.
func TestDepsAreRequired(t *testing.T) {
	for i := range reflect.TypeFor[pageop.Deps]().NumField() {
		d := deps()
		reflect.ValueOf(&d).Elem().Field(i).SetZero()
		name := reflect.TypeFor[pageop.Deps]().Field(i).Name
		if _, err := pageop.Providers(d); err == nil || !strings.Contains(err.Error(), "Deps."+name+" is nil") {
			t.Errorf("without %s: %v", name, err)
		}
	}
	d := deps()
	d.Gh = (*codefoundryv1connect.UnimplementedGhServiceHandler)(nil)
	if _, err := pageop.Providers(d); err == nil {
		t.Error("a nil pointer for the GitHub service")
	}
}

// A message that is not the declared result is found here, not by a page.
func TestAnotherMessageIsFound(t *testing.T) {
	for _, tc := range []struct {
		op      pageapi.Operation
		message proto.Message
		want    string
	}{
		{pageapi.PRBranch.Operation, &v1.GetViewerResponse{}, "pr.branch"},
		{pageapi.PRViewer.Operation, &v1.GetBranchPullRequestsResponse{}, "pr.viewer"},
	} {
		if err := plugintest.CheckMessage(tc.op, tc.message); err == nil || !strings.HasPrefix(err.Error(), tc.want) {
			t.Errorf("%s as a %T: %v", tc.op.Name, tc.message, err)
		}
	}
	all := providers(t, deps())
	for i, p := range all {
		if p.Operation() == pageapi.PRBranch.Operation {
			all[i] = plugin.WatchedMessage(pageapi.PRBranch, wrongMessage{})
		}
	}
	if err := plugintest.CheckProviders(all); err == nil {
		t.Error("a provider that answers with another message")
	}
}

type wrongMessage struct{}

func (wrongMessage) Normalize(*pageapi.PRBranchArgs) error        { return nil }
func (wrongMessage) Changes(pageapi.PRBranchArgs) []plugin.Change { return nil }
func (wrongMessage) Read(context.Context, pageapi.PRBranchArgs) (*v1.GetViewerResponse, error) {
	return nil, nil
}

type noWindows struct{}

func (noWindows) Emit(*v1.UiIntent) int { return 0 }
func (noWindows) Windows() int          { return 0 }

// A command that answers an action exists and has the action's arguments, of the same type.
func TestActionsMatchTheirCommands(t *testing.T) {
	reg := command.NewRegistry()
	if err := all.Register(reg, all.Deps{Emitter: noWindows{}}); err != nil {
		t.Fatal(err)
	}
	for _, p := range providers(t, deps()) {
		fixed, ok := p.Command()
		if !ok {
			continue
		}
		op := p.Operation()
		cmd, ok := reg.Get(op.Name)
		if !ok || cmd.ReadOnly {
			t.Errorf("%s: command found %v, read-only %v", op.Name, ok, cmd.ReadOnly)
			continue
		}
		for _, f := range op.OutsideArgs() {
			if err := matches(cmd, f); err != nil {
				t.Errorf("%s: %v", op.Name, err)
			}
		}
		for name := range fixed {
			if !slices.ContainsFunc(cmd.Args, func(a command.ArgSpec) bool { return a.Name == name }) {
				t.Errorf("%s: the command has no argument --%s", op.Name, name)
			}
		}
	}
}

// The longest comment a page may send is the longest that GitHub takes.
func TestCommentLimit(t *testing.T) {
	for _, op := range []pageapi.Operation{pageapi.PRComment.Operation, pageapi.PRReview.Operation} {
		for _, f := range op.Args() {
			if f.Name == "body" && f.Max != gh.MaxCommentChars {
				t.Errorf("%s takes %d characters, GitHub %d", op.Name, f.Max, gh.MaxCommentChars)
			}
		}
	}
}

func matches(cmd command.Command, f pageapi.Field) error {
	name := plugin.CommandArg(f.Name)
	if f.Type.Kind() == reflect.Pointer {
		f.Type = f.Type.Elem()
	}
	for _, a := range cmd.Args {
		if a.Name != name {
			continue
		}
		values := pageapi.Values(f.Type)
		want := command.String
		switch {
		case values != nil:
			want = command.Enum
		case f.Type.Kind().String() == "bool":
			want = command.Bool
		case f.Type.Kind().String() != "string":
			want = command.Int
		}
		// The page's path is absolute, so there is no folder for the command to resolve it from.
		if a.Type != want && (a.Type != command.Enum && a.Type != command.Path || want != command.String) {
			return fmt.Errorf("--%s is a %s, declared a %s", name, a.Type, want)
		}
		for _, v := range values {
			if len(a.Enum) > 0 && !strings.Contains(" "+strings.Join(a.Enum, " ")+" ", " "+v+" ") {
				return fmt.Errorf("--%s does not take %q", name, v)
			}
		}
		return nil
	}
	return fmt.Errorf("no argument --%s for %s", name, f.Name)
}

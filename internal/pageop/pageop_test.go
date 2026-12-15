package pageop_test

import (
	"fmt"
	"strings"
	"testing"

	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/all"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Every declared read has exactly one provider, and every provider a declaration.
func TestEveryReadHasAProvider(t *testing.T) {
	if err := plugin.CheckProviders(pageop.Providers(pageop.Deps{})); err != nil {
		t.Fatal(err)
	}
}

// The declared results that are the app's own messages have the same fields and values. A
// field added to a message is a decision about the page API: declare it, or stop sending it.
func TestResultsMatchTheirMessages(t *testing.T) {
	for _, tc := range []struct {
		op      pageapi.Operation
		message proto.Message
	}{
		{pageapi.PRBranch.Operation, &v1.GetBranchPullRequestsResponse{}},
		{pageapi.PRDashboard.Operation, &v1.GetDashboardResponse{}},
		{pageapi.PRDetail.Operation, &v1.GetPullRequestDetailResponse{}},
		{pageapi.PRFile.Operation, &v1.GetPullRequestFileResponse{}},
		{pageapi.PRReviewers.Operation, &v1.ListReviewerCandidatesResponse{}},
		{pageapi.PRViewer.Operation, &v1.GetViewerResponse{}},
	} {
		t.Run(tc.op.Name, func(t *testing.T) {
			check := func(every bool) {
				t.Helper()
				raw, err := plugin.ProtoJSON(tc.message)
				if err != nil {
					t.Fatal(err)
				}
				if err := plugintest.CheckResult(tc.op, raw, every); err != nil {
					t.Fatal(err)
				}
			}
			check(false)
			for n := range 12 { // more than any enum has values
				proto.Reset(tc.message)
				plugintest.Fill(tc.message, n)
				check(true)
			}
		})
	}
}

type noWindows struct{}

func (noWindows) Emit(*v1.UiIntent) int { return 0 }
func (noWindows) Windows() int          { return 0 }

// What runs the command of the same name takes arguments that command has, of the same type.
func TestOperationsMatchTheirCommands(t *testing.T) {
	reg := command.NewRegistry()
	if err := all.Register(reg, all.Deps{Emitter: noWindows{}}); err != nil {
		t.Fatal(err)
	}
	provided := map[string]bool{}
	for _, p := range pageop.Providers(pageop.Deps{}) {
		provided[p.Operation().Name] = true
	}
	for _, op := range pageapi.Operations() {
		cmd, ok := reg.Get(op.Name)
		if strings.HasPrefix(op.Name, "companion.") || op.Kind == pageapi.Navigation {
			continue // the host's own
		}
		if op.Kind == pageapi.Read && (provided[op.Name] || !ok) {
			continue // a provider's, or one the bridge reads without a command
		}
		if !ok || cmd.ReadOnly != (op.Kind == pageapi.Read) {
			t.Errorf("%s: command found %v, read-only %v", op.Name, ok, cmd.ReadOnly)
			continue
		}
		for _, f := range op.OutsideArgs() {
			if err := matches(cmd, f); err != nil {
				t.Errorf("%s: %v", op.Name, err)
			}
		}
	}
}

func matches(cmd command.Command, f pageapi.Field) error {
	name := plugin.CommandArg(f.Name)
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
		if a.Type != want && (a.Type != command.Enum || want != command.String) {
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

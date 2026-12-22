package command_test

import (
	"errors"
	"maps"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
)

// What does not say which commit its user saw merges, approves and arms nothing, and the user is
// not asked about it either, whatever the caller says yes to. That is what a page does that looks
// for the commit where a pull request's data no longer has it: cf.run leaves the undefined value
// out. A merge and a review need the commit from anybody; auto-merge from a page, while the
// command line may leave it to the daemon.
func TestAPageNamesTheCommit(t *testing.T) {
	page, cli := command.Context{Origin: command.OriginPage}, command.Context{Origin: command.OriginCLI}
	for _, tc := range []struct {
		cmd     string
		args    map[string]string
		callers map[string]command.Context
		without bool // the command line may leave the commit out
	}{
		{"pr.merge", map[string]string{"method": "squash"}, map[string]command.Context{"page": page, "cli": cli}, false},
		{"pr.auto-merge", map[string]string{"method": "squash"}, map[string]command.Context{"page": page}, true},
		{"pr.review", map[string]string{"verdict": "approve"}, map[string]command.Context{"page": page, "cli": cli}, false},
		{"pr.review", map[string]string{"verdict": "comment", "body": "Nice"}, map[string]command.Context{"page": page, "cli": cli}, false},
	} {
		args := map[string]string{"repo": "o/r", "number": "142"}
		maps.Copy(args, tc.args)
		for who, uctx := range tc.callers {
			for name, opts := range map[string][]command.InvokeOption{"asked": nil, "confirmed": {command.Confirmed(true)}, "yes": {command.Yes("page")}} {
				t.Run(tc.cmd+" "+who+" "+name, func(t *testing.T) {
					reg, be := newPullRequestRegistry(t)
					_, err := reg.Invoke(t.Context(), uctx, tc.cmd, args, opts...)
					if !errors.Is(err, command.ErrInvalidArgs) || !strings.Contains(err.Error(), "head-sha") || len(be.Requests()) > 0 {
						t.Errorf("%v, and GitHub was asked %v", err, be.Requests())
					}
				})
			}
		}
		named := maps.Clone(args)
		named["head-sha"] = strings.Repeat("a", 40)
		calls := map[string]struct {
			uctx command.Context
			args map[string]string
		}{"a page with the commit": {page, named}, "the command line with": {cli, named}}
		if tc.without {
			calls["the command line without"] = struct {
				uctx command.Context
				args map[string]string
			}{cli, args}
		}
		for name, call := range calls {
			t.Run(tc.cmd+" "+name, func(t *testing.T) {
				reg, be := newPullRequestRegistry(t)
				if _, err := reg.Invoke(t.Context(), call.uctx, tc.cmd, call.args, command.Confirmed(true)); err != nil || len(be.Requests()) != 1 {
					t.Errorf("%v, and GitHub was asked %v", err, be.Requests())
				}
			})
		}
	}
	t.Run("off", func(t *testing.T) {
		reg, be := newPullRequestRegistry(t)
		if _, err := reg.Invoke(t.Context(), page, "pr.auto-merge", map[string]string{"repo": "o/r", "number": "142", "on": "false"}); err != nil || len(be.Requests()) != 1 {
			t.Errorf("%v, and GitHub was asked %v", err, be.Requests())
		}
	})
}

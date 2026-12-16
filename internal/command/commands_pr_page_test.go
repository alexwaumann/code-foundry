package command_test

import (
	"errors"
	"maps"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
)

// A page that does not say which commit its user saw merges, approves and arms nothing, and the
// user is not asked about it either, whatever the page says yes to. That is what a page does that
// looks for the commit where a pull request's data no longer has it: cf.run leaves the undefined
// value out. Anybody else may still leave the commit to the daemon.
func TestAPageNamesTheCommit(t *testing.T) {
	page := command.Context{Origin: command.OriginPage}
	for _, tc := range []struct {
		cmd  string
		args map[string]string
	}{
		{"pr.merge", map[string]string{"method": "squash"}},
		{"pr.auto-merge", map[string]string{"method": "squash"}},
		{"pr.review", map[string]string{"verdict": "approve"}},
		{"pr.review", map[string]string{"verdict": "comment", "body": "Nice"}},
	} {
		args := map[string]string{"repo-slug": "o/r", "number": "142"}
		maps.Copy(args, tc.args)
		for name, opts := range map[string][]command.InvokeOption{"asked": nil, "confirmed": {command.Confirmed(true)}, "yes": {command.Yes("page")}} {
			t.Run(tc.cmd+" "+name, func(t *testing.T) {
				reg, be := newPullRequestRegistry(t)
				_, err := reg.Invoke(t.Context(), page, tc.cmd, args, opts...)
				if !errors.Is(err, command.ErrInvalidArgs) || !strings.Contains(err.Error(), "commit.headSha of pr.detail") || len(be.Requests()) > 0 {
					t.Errorf("%v, and GitHub was asked %v", err, be.Requests())
				}
			})
		}
		named := maps.Clone(args)
		named["head-sha"] = strings.Repeat("a", 40)
		for name, call := range map[string]struct {
			uctx command.Context
			args map[string]string
		}{"a page with the commit": {page, named}, "the command line without": {command.Context{Origin: command.OriginCLI}, args}} {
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
		if _, err := reg.Invoke(t.Context(), page, "pr.auto-merge", map[string]string{"repo-slug": "o/r", "number": "142", "off": "true"}); err != nil || len(be.Requests()) != 1 {
			t.Errorf("%v, and GitHub was asked %v", err, be.Requests())
		}
	})
}

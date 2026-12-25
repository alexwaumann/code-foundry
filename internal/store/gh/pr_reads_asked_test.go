package gh_test

import (
	"slices"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/daemon/daemontest"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
)

// What each read of a pull request asks of GitHub. pr.list and pr.get took the place of six
// reads (renamed.go), and each part asks no more than the read it replaced: the lists and a listed row are the app's copy,
// the checks alone ask for the checks, and only the rest asks for the whole detail.
func TestPullRequestReadsAskOnlyForWhatIsSelected(t *testing.T) {
	config, asked := gh.AskedGitHub()
	d := daemontest.Start(t, func(o *gh.Options) {
		config(o)
		o.PollInterval = 100 * time.Hour // nothing but the reads asks GitHub, after the first poll
		o.HotPollInterval = -1
	})
	run := func(name string, args map[string]string) {
		t.Helper()
		if _, err := d.Command.Invoke(t.Context(), connect.NewRequest(&v1.InvokeCommandRequest{
			Name: name, Args: args, Context: &v1.UiContext{ActiveView: "settings"}, Yes: true, Confirmed: true})); err != nil {
			t.Fatalf("%s %v: %v", name, args, err)
		}
	}
	// A read through its own command, with only the fields selected.
	read := func(name string, args map[string]string, selected string) {
		t.Helper()
		flags := map[string]string{"select": selected}
		for k, v := range args {
			flags[k] = v
		}
		run(name, flags)
	}
	// The first poll, which the daemon makes at its start, has the user's lists: fresh waits for it.
	run("pr.list", map[string]string{"fresh": "true"})
	if first := asked(); !slices.Contains(first, "Poll") {
		t.Fatalf("the first poll asked %q", first)
	}

	pr := map[string]string{"repo": "o/web", "number": "1"}
	for _, tt := range []struct {
		name string
		read func()
		want []string
	}{
		{"the user's lists", func() { read("pr.list", nil, "") }, nil},
		{"one list, the account", func() { read("pr.list", map[string]string{"relation": "authored"}, "account.login\nitems.number") }, nil},
		{"a branch's", func() { read("pr.list", map[string]string{"repo": "o/web", "branch": "feature"}, "items.number") }, nil},
		{"a listed pull request's row", func() { read("pr.get", pr, "pullRequest") }, nil},
		{"its checks", func() { read("pr.get", pr, "commit.sha\ncommit.checks\nfetchedAt\nerror") }, []string{"PullRequest"}},
		{"all of it", func() { read("pr.get", pr, "") }, []string{"PullRequestFull"}},
		{"all of it again, while the copy is young", func() { read("pr.get", pr, "") }, nil},
		{"all of it, fresh", func() { run("pr.get", map[string]string{"repo": "o/web", "number": "1", "fresh": "true"}) }, []string{"PullRequestFull"}},
		{"the lists, fresh again within 10 s", func() { run("pr.list", map[string]string{"fresh": "true"}) }, nil},
	} {
		tt.read()
		got := slices.DeleteFunc(asked(), func(op string) bool { return op == "PollProjects" || op == "Viewer" })
		if !slices.Equal(got, tt.want) {
			t.Errorf("%s asked GitHub %q, want %q", tt.name, got, tt.want)
		}
	}
}

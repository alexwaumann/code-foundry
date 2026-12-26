package main

import (
	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// interrupted is a call that the user stopped from here (Ctrl-C, or a TERM) before the daemon
// answered. The daemon's own answer never reaches a call that has gone, so the CLI says what is
// true of the command's kind there, and never that something was undone:
//   - a read changed nothing;
//   - a wait (thread.wait, the wait of thread.send --wait, action.output --watch) leaves what it
//     waited for going;
//   - action.run --wait stops a background run with it (internal/command stopAbandoned) and
//     leaves one in a terminal, which is on screen;
//   - any other command may go on to its end without the caller, as Git operations, changes on
//     GitHub, a removed worktree and a published project do (internal/detached), or stop part
//     way where its work follows the call's context. What it did stays done.
//
// A clone (project.add --repo) is presentClone's, and search.start's run presentAgentSearch's:
// each stops what it started.
func (cl *cli) interrupted(cmd *v1.Command, vals map[string]string) *failure {
	return cl.failedWith(cmd.GetName(), pageapi.Cancelled, stoppedHere(cmd, vals))
}

func stoppedHere(cmd *v1.Command, vals map[string]string) string {
	switch name := cmd.GetName(); {
	case name == "thread.wait":
		return "stopped waiting here; the thread goes on"
	case name == "thread.send" && vals["wait"] == "true":
		return "stopped here; a message that was sent stays sent, and the thread goes on with it"
	case name == "action.run" && vals["wait"] == "true":
		return "stopped waiting here; a run in the background stops with it, and one in a terminal goes on there"
	case name == "action.output" && vals["watch"] == "true":
		return "stopped following here; the run goes on"
	case cmd.GetReadOnly():
		return "stopped here; it only reads, so nothing changed"
	}
	return "stopped here before the daemon answered; in the daemon it may still go on to its end, as a push or a merge does, " +
		"or have stopped part way, and nothing it did is undone"
}

package capability

import (
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"

	v1connect "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
)

// ErrThread is the refusal of a procedure that a thread's token does not open.
var ErrThread = errors.New("a thread's credential does not open this procedure")

// threadProcedures are the RPCs that a thread's token opens: the ones that the CLI calls when a
// thread runs it (cmd/code-foundry's TestThreadProcedures holds the two together). A thread does
// everything else with a command, since that is where it is decided what a thread is refused, and
// who asks. So a procedure belongs here only if a command cannot do its work, such as a stream,
// and then its handler refuses a thread what the command does.
var threadProcedures = map[string]bool{
	// Whether the daemon answers, and which version it is.
	v1connect.HealthServicePingProcedure:    true,
	v1connect.HealthServiceVersionProcedure: true,

	// Every verb. The registry decides what a thread may run (command.Context).
	v1connect.CommandServiceListProcedure:    true,
	v1connect.CommandServiceMissingProcedure: true,
	v1connect.CommandServiceInvokeProcedure:  true,
	// A command's --watch: the read of its name, refused what Invoke refuses the command, and
	// what the read keeps from the thread of the token.
	v1connect.CommandServiceWatchProcedure: true,

	// data watch. What threads are kept from goes by the token's thread (plugin.ThreadGuard), as
	// for data.read.
	v1connect.DataServiceWatchProcedure: true,

	// events. It only reads, has no event of Ember or of dictation, and an agent's stream is never
	// a window's (api.Events).
	v1connect.EventServiceWatchProcedure: true,

	// project clone, with its progress. It makes a checkout and a project; the command does the
	// same and is open to threads.
	v1connect.ProjectServiceCloneProcedure: true,

	// search start, with its progress: search.start, search.list and search.stop, which are open to
	// threads. StartAgent starts a search and Stop ends one.
	v1connect.SearchServiceStartAgentProcedure: true,
	v1connect.SearchServiceWatchProcedure:      true,
	v1connect.SearchServiceGetProcedure:        true,
	v1connect.SearchServiceStopProcedure:       true,

	// plugin check, plugin install and plugin logs, for writing a plugin. They only read: a page as
	// it changes, a picture of one, and what the plugin logs, as plugin.logs prints it.
	v1connect.PluginServiceWatchSurfaceProcedure: true,
	v1connect.PluginServiceShotSurfaceProcedure:  true,
	v1connect.PluginServiceFollowLogsProcedure:   true,
}

// ThreadProcedures are the paths of the RPCs that a thread's token opens, sorted.
func ThreadProcedures() []string { return slices.Sorted(maps.Keys(threadProcedures)) }

// AllowThread reports, as nil or an ErrThread error that says what to use instead, whether a
// thread's token opens path (an HTTP request path, /codefoundry.v1.Service/Method). Every path
// that is not on the list is refused, an RPC or not.
func AllowThread(path string) error {
	if threadProcedures[path] {
		return nil
	}
	return fmt.Errorf("%w (%s): run a command instead (`code-foundry commands` lists them), or read with `code-foundry data` (`code-foundry data list`)",
		ErrThread, strings.TrimPrefix(path, "/codefoundry.v1."))
}

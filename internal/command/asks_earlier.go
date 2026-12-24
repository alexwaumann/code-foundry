package command

import (
	"maps"

	"github.com/alexwaumann/code-foundry/internal/store/request"
)

// earlierCall is a call that a request of an earlier version holds, as this version names it.
// A request that waited over the update to 1.0.0 is carried out as the user saw it: plugin.dev
// was plugin.install of a folder with --enable, and plugin.enable and skill.install named what
// they were about name. The question's other values, the consent digest among them, are the
// same. "Allow in this thread" remembers the call as it was, so an answer of before matches
// no call of now and is asked again. Any other call is as it was.
func earlierCall(call request.Call) request.Call {
	old := call.Args
	switch name, named := old["name"]; {
	case call.Command == "plugin.dev":
		call.Args = maps.Clone(old)
		delete(call.Args, "path")
		call.Args["ref"], call.Args["enable"] = old["path"], "true"
		call.Command = "plugin.install"
	case call.Command == "plugin.enable" && named:
		call.Args = maps.Clone(old)
		delete(call.Args, "name")
		call.Args["plugin"], call.Args["enabled"] = name, "true"
	case call.Command == "skill.install" && named:
		call.Args = maps.Clone(old)
		delete(call.Args, "name")
		call.Args["skill"] = name
	}
	return call
}

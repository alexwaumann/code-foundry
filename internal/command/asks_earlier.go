package command

import (
	"encoding/json"
	"maps"

	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// earlierCall is a call that a request of an earlier version holds, as this version names it.
// A request that waited over the update to 1.0.0 is carried out as the user saw it: plugin.dev
// was plugin.install of a folder with --enable, and plugin.enable and skill.install named what
// they were about name; terminal.rerun was terminal.send --run, and action.add and action.edit
// took --in-terminal where they take --mode; data.read of terminal.text, whose question was to
// read a terminal, is terminal.text of that terminal. The question's other values, the consent
// digest among them, are the same. "Allow in this thread" remembers the call as it was, so an answer
// of before matches no call of now and is asked again. Any other call is as it was.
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
	case call.Command == "terminal.rerun":
		call.Args = maps.Clone(old)
		renameArg(call.Args, "id", "terminal")
		renameArg(call.Args, "command", "run")
		call.Command = "terminal.send"
	case call.Command == "data.read" && old["resource"] == pageapi.TerminalText.Name:
		var target pageapi.TerminalTarget
		_ = json.Unmarshal([]byte(old["args"]), &target) // the question named the terminal it read
		call.Args = map[string]string{"terminal": target.Terminal}
		for _, kept := range []string{"select", "reason"} {
			if v, ok := old[kept]; ok {
				call.Args[kept] = v
			}
		}
		call.Command = pageapi.TerminalText.Name
	case call.Command == "action.add" || call.Command == "action.edit":
		if in, ok := old["in-terminal"]; ok {
			call.Args = maps.Clone(old)
			delete(call.Args, "in-terminal")
			call.Args["mode"] = "terminal"
			if in == "false" {
				call.Args["mode"] = "background"
			}
		}
	}
	return call
}

// renameArg moves the value of from to to in args, when there is one.
func renameArg(args map[string]string, from, to string) {
	if v, ok := args[from]; ok {
		delete(args, from)
		args[to] = v
	}
}

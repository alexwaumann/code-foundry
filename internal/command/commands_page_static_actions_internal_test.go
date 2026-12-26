package command

import (
	"fmt"
	"slices"
	"strings"
	"testing"
)

func TestUnknownActions(t *testing.T) {
	const bridged, self = `<script src="/cf/v1/bridge.js"></script>`, "<!-- cf:artifact v1 -->"
	for _, tc := range []struct {
		name, page string
		want       []string
	}{
		{"actions with their arguments", bridged + `cf.invoke("thread.archive", {thread: t.id, archived: true}); cf.invoke('pr.merge', {repo, number, method: "squash", head: pr.head.sha}, {yes: true})`, nil},
		{"a verb of the CLI", bridged + `cf.invoke("thread.wait", {text})`, []string{`cf.invoke("thread.wait") (no such action)`}},
		{"twice", bridged + `cf.invoke("thread.wait", {text}); cf.invoke("thread.wait", {text})`, []string{`cf.invoke("thread.wait") (no such action)`}},
		{"a plugin's command", bridged + `cf.invoke("plugin.notes.add", {text}); cf.run("plugin.notes.add", {text})`, []string{`cf.invoke("plugin.notes.add") (no such action; a plugin's command goes through cf.run)`}},
		{"a flag of the verb of that name", bridged + `cf.invoke("thread.open", {thread: t.id, pane: "p-1"})`, []string{`cf.invoke("thread.open") (does not take pane; it takes thread, item, focus)`}},
		{"an operation with cf.run", bridged + `cf.run("thread.archive", {id}); cf.run("thread.list").then(show); cf.run("thread.wait", {text}); app.run("thread.list")`, []string{
			`cf.run("thread.archive") (an action: use cf.invoke, with its arguments in camelCase)`, `cf.run("thread.list") (a read: use cf.read or cf.watch)`,
			`cf.run("thread.wait") (cf.run runs a plugin's own commands alone, plugin.<name>.<command>)`}},
		{"a flag's own spelling", bridged + "cf.invoke(\n  \"pr.merge\",\n  { repo, number, method: 'merge', \"head-sha\": sha })", []string{`cf.invoke("pr.merge") (does not take head-sha; it takes repo, number, method, head, deleteBranch)`}},
		{"a read", bridged + `cf.invoke("pr.get", {repo, number})`, []string{`cf.invoke("pr.get") (a read: use cf.read or cf.watch)`}},
		{"a read of the commands", bridged + `cf.invoke("command.list", {})`, []string{`cf.invoke("command.list") (a read: use cf.read or cf.watch)`}},
		{"what is inside a value is no argument", bridged + `cf.invoke("composer.stage", {text: fmt({focus: 1, x: [a, b]}, "a, b: c"), /* who, which: */ thread: cf.thread.id, ...more, [key]: 1})`, nil},
		{"a name or arguments that are not written out", bridged + `cf.invoke(name, {focus: 1}); cf.invoke("thread." + verb, {focus: 1}); cf.invoke("thread.open", args)`, nil},
		{"no arguments, and a call that does not close", bridged + `cf.invoke("pr.revert"); cf.invoke("thread.open", {focus: true`, nil},
		{"cfView in a self-contained page, which has no cf.run", self + `cfView.invoke("thread.wait", {text})`, []string{`cfView.invoke("thread.wait") (no such action)`}},
		{"the SDK's view", self + `import { view } from "@cf/view"; view.invoke("thread.open", {thread, pane})`, []string{`view.invoke("thread.open") (does not take pane; it takes thread, item, focus)`}},
		{"a view of the page's own", bridged + `view.invoke("save", {name})`, nil},
	} {
		if got := unknownActions(pageOf(tc.page)); !slices.Equal(got, tc.want) {
			t.Errorf("%s: %q, want %q", tc.name, got, tc.want)
		}
	}
	var many strings.Builder
	for i := range unknownActionMax + 2 {
		fmt.Fprintf(&many, "cf.invoke(\"no.%d\");", i)
	}
	if got := unknownActions(pageOf(many.String())); len(got) != unknownActionMax+1 || got[unknownActionMax] != "…" {
		t.Errorf("many: %q", got)
	}
}

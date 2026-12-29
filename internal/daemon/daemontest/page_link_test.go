package daemontest

import (
	"strings"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A page links a pull request to the thread that the user picked in it at once, as the CLI does,
// and is refused what the CLI is refused for the thread.
func TestAPageLinksThePickedThread(t *testing.T) {
	d := Start(t, nil)
	w := &world{Daemon: d, t: t, ids: map[string]string{"Root": d.Root}}
	claude("text-table.jsonl")(t, w)
	id := at(t, d.command(t, false, "thread.new", map[string]any{"no-project": true, "prompt": "Hello", "name": "Links"}), "thread.id")
	p := openPage(t, d)
	link := func(number int, thread string, more map[string]any) error {
		t.Helper()
		args := map[string]any{"repo": "o/web", "number": number, "thread": thread}
		for k, v := range more {
			args[k] = v
		}
		_, err := p.act(t, "thread.pr.link", args)
		return err
	}
	linked := func(number string) bool {
		return strings.Contains(d.command(t, false, "thread.list", map[string]any{"thread": id}), "o/web/pull/"+number)
	}

	for range 2 { // the second changes nothing
		if err := link(2, id, nil); err != nil || !linked("2") {
			t.Fatalf("the link: %v, linked %t", err, linked("2"))
		}
	}
	// Without it the page asks (ask), which the window's run ends (internal/command's dialog tests).
	if _, err := p.act(t, "thread.pr.link", map[string]any{"repo": "o/web", "number": 3}); readCode(err) != string(pageapi.Invalid) ||
		!strings.Contains(err.Error(), "pass { ask: true }") || linked("3") {
		t.Errorf("no thread: %v", err)
	}

	// The page is told its code (readCode), the CLI the call's.
	gone := "s-0123456789ab"
	_, cli := d.run(t, false, "thread.pr.link", map[string]any{"repo": "o/web", "number": 3, "thread": gone})
	if err := link(3, gone, nil); err == nil || readCode(err) != string(pageapi.NotFound) || connect.CodeOf(cli) != connect.CodeNotFound {
		t.Errorf("a thread that is not there: the page's %v, the CLI's %v", err, cli)
	}
	// An archived thread is linked, at the command line as from a page.
	d.command(t, false, "thread.archive", map[string]any{"thread": id})
	_, cli = d.run(t, false, "thread.pr.link", map[string]any{"repo": "o/web", "number": 4, "thread": id})
	if err := link(5, id, nil); err != nil || cli != nil || !linked("4") || !linked("5") {
		t.Errorf("an archived thread: the page's %v, the CLI's %v", err, cli)
	}
}

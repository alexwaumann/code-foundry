package daemontest

import (
	"encoding/json"
	"errors"
	"os/exec"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/client"
)

// actingPages are the two kinds of page that the window shows: a trusted HTML file, and the file
// viewer's page of a file, which the window opened. The view is open until the test ends.
func actingPages(t *testing.T, d *Daemon) (html, plugin *v1.PageRef) {
	t.Helper()
	p := openPage(t, d)
	d.Write(t, "app/notes.txt", "Tables and lists\n", 0o600)
	d.command(t, true, "plugin.enable", map[string]any{"plugin": "file-viewer"})
	stream, err := d.Client.Page.Open(t.Context(), openView(&v1.SurfaceRef{Plugin: "file-viewer", Surface: "file", Target: "file:" + d.Root + "/app/notes.txt"}))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = stream.Close() })
	var shown *v1.SurfaceView
	for shown == nil && stream.Receive() {
		if v := stream.Msg().GetPlugin().GetView(); v.GetPreferencesId() != "" {
			shown = v
		}
	}
	if shown == nil {
		t.Fatalf("no view: %v", stream.Err())
	}
	return p.ref(),
		&v1.PageRef{Page: &v1.PageRef_Plugin{Plugin: &v1.PluginPageRef{Instance: shown.GetInstance(), Binding: shown.GetPreferencesId(), Version: shown.GetVersion()}}}
}

// Only the window acts for a page, and answers a page's question: the question is the window's,
// which no list shows and no other caller answers, not even the user's own CLI.
func TestWhoActsForAPage(t *testing.T) {
	d := Start(t, nil)
	w := &world{Daemon: d, t: t, ids: map[string]string{"Root": d.Root}}
	repo("app")(t, w)
	project := at(t, d.command(t, true, "project.add", map[string]any{"path": d.Root + "/app"}), "id")
	claude("text-table.jsonl")(t, w)
	worker := at(t, d.command(t, true, "thread.new", map[string]any{"project": project, "prompt": "Hello", "name": "Worker"}), "thread.id")
	html, plugin := actingPages(t, d)
	pages := map[string]*v1.PageRef{"an HTML page": html, "a plugin's page": plugin}
	// worktree.cleanup asks before every run, and finds nothing to clean.
	window := d.window(t)
	act := func(c *client.Client, ref *v1.PageRef) (*v1.InvokeCommandResponse, error) {
		res, err := c.Command.Invoke(t.Context(), connect.NewRequest(&v1.InvokeCommandRequest{Name: "worktree.cleanup", Page: ref, ArgsJson: `{"project":"` + project + `"}`, Gesture: true, Window: window}))
		if err != nil {
			return nil, err
		}
		return res.Msg, nil
	}
	answer := func(c *client.Client, ref *v1.PageRef, id string) (*v1.InvokeCommandResponse, error) {
		res, err := c.Command.Invoke(t.Context(), connect.NewRequest(&v1.InvokeCommandRequest{Page: ref, Answer: &v1.PageAnswer{RequestId: id, Allow: true}}))
		if err != nil {
			return nil, err
		}
		return res.Msg, nil
	}
	questions := map[string]string{}
	for kind, ref := range pages {
		res, err := act(d.Client, ref)
		if err != nil || res.GetAsked().GetId() == "" {
			t.Fatalf("the window's act of %s: %v %v", kind, res, err)
		}
		questions[kind] = res.GetAsked().GetId()
	}

	const notWindow = "only the app's window"
	const search = "not allowed for agent search's credential"
	for _, tc := range []struct {
		who   string
		as    func() *client.Client
		words string
	}{
		{"the user's CLI", func() *client.Client { return client.New(d.Paths) }, notWindow},
		{"a thread", func() *client.Client { return d.as(t, worker) }, notWindow},
		{"an agent search", func() *client.Client { claude()(t, w); agentSearch(t, w); return d.as(t, "search") }, search},
	} {
		t.Run(tc.who, func(t *testing.T) {
			as := tc.as()
			refused := func(call string, err error) {
				t.Helper()
				if connect.CodeOf(err) != connect.CodePermissionDenied || !strings.Contains(err.Error(), tc.words) {
					t.Errorf("%s: %v, want PermissionDenied saying %q", call, err, tc.words)
				}
			}
			for kind, ref := range pages {
				_, err := act(as, ref)
				refused(kind+" acts", err)
				_, err = answer(as, ref, questions[kind])
				refused(kind+" answers", err)
			}
		})
	}

	// The user's own CLI answers the requests of threads, but a page's question is in none of
	// them: request.list has nothing of it, and request.answer does not find it.
	cli := client.New(d.Paths)
	for kind, id := range questions {
		list, err := invoke(t, cli, &v1.InvokeCommandRequest{Name: "request.list", Context: &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_CLI}}, nil)
		if err != nil || strings.Contains(list, id) {
			t.Errorf("request.list shows %s's question: %s %v", kind, list, err)
		}
		_, err = invoke(t, cli, &v1.InvokeCommandRequest{Name: "request.answer", Context: &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_CLI}}, map[string]any{"id": id, "decision": "allow"})
		if connect.CodeOf(err) != connect.CodeNotFound {
			t.Errorf("request.answer of %s's question: %v", kind, err)
		}
	}

	// The window's yes runs it, once, and leaves no gap before the page asks again.
	for kind, ref := range pages {
		if res, err := answer(d.Client, ref, questions[kind]); err != nil || res.GetAsked() != nil {
			t.Errorf("the window's yes for %s: %v %v", kind, res, err)
		}
		if _, err := answer(d.Client, ref, questions[kind]); connect.CodeOf(err) != connect.CodeNotFound {
			t.Errorf("a second yes for %s: %v", kind, err)
		}
		if res, err := act(d.Client, ref); err != nil || res.GetAsked() == nil {
			t.Errorf("%s acts again after a yes: %v %v", kind, res, err)
		}
	}
}

// What a plugin's page watches shows what its act changed by the time the act resolves, as the
// table holds an HTML page's acts to (TestActions).
func TestAPluginPageReadsItsAct(t *testing.T) {
	d := Start(t, nil)
	_, ref := actingPages(t, d)
	const session = "plugin-act"
	stream, err := d.Data.Watch(t.Context(), connect.NewRequest(&v1.WatchDataRequest{Session: session, Page: ref}))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stream.Close() }()
	if !stream.Receive() {
		t.Fatal(stream.Err())
	}
	if _, err := d.Data.Change(t.Context(), connect.NewRequest(&v1.ChangeDataRequest{Session: session, Start: []*v1.PageWatch{{Id: 1, Resource: "memory.list", ArgsJson: "{}"}}})); err != nil {
		t.Fatal(err)
	}
	res, err := d.Command.Invoke(t.Context(), connect.NewRequest(&v1.InvokeCommandRequest{Name: "memory.add", Page: ref, ArgsJson: `{"text":"Likes tables"}`, Gesture: true}))
	if err != nil || res.Msg.GetAsked() != nil {
		t.Fatalf("memory.add: %v", err)
	}
	settled, err := d.Data.Settle(t.Context(), connect.NewRequest(&v1.SettleDataRequest{Session: session, Action: "memory.add"}))
	if err != nil {
		t.Fatal(err)
	}
	shows := ""
	for n := uint64(0); n < settled.Msg.GetNumber(); {
		if !stream.Receive() {
			t.Fatalf("message %d never came: %v", settled.Msg.GetNumber(), stream.Err())
		}
		m := stream.Msg()
		n = max(n, m.GetNumber())
		for _, v := range m.GetValues() {
			shows = v.GetDataJson()
		}
	}
	if !strings.Contains(shows, "Likes tables") {
		t.Fatalf("memory.list shows %s when memory.add resolved", shows)
	}
}

// A page's act after the user's click is the user's change, which the window offers to take
// back: its reply has the undo, from a plugin's page as from an HTML page.
func TestAPagesActBringsItsUndo(t *testing.T) {
	d := Start(t, nil)
	w := &world{Daemon: d, t: t, ids: map[string]string{"Root": d.Root}}
	repo("app")(t, w)
	project := at(t, d.command(t, true, "project.add", map[string]any{"path": d.Root + "/app"}), "id")
	workspace := at(t, d.command(t, true, "workspace.new", map[string]any{"name": "Shop", "projects": project}), "id")
	html, plugin := actingPages(t, d)
	window := d.window(t)
	for kind, ref := range map[string]*v1.PageRef{"html": html, "plugin": plugin} {
		res, err := d.Command.Invoke(t.Context(), connect.NewRequest(&v1.InvokeCommandRequest{Name: "workspace.rename", Page: ref,
			ArgsJson: `{"workspace":"` + workspace + `","name":"` + kind + `"}`, Gesture: true, Window: window}))
		if err != nil || res.Msg.GetAsked() != nil {
			t.Fatalf("%s page: %v %v", kind, res, err)
		}
		var undo struct{ UndoID, Label string }
		if err := json.Unmarshal([]byte(res.Msg.GetUndoJson()), &undo); err != nil || !strings.HasPrefix(undo.UndoID, "u-") || !strings.Contains(undo.Label, kind) {
			t.Errorf("the %s page's rename brought the undo %q (%v)", kind, res.Msg.GetUndoJson(), err)
		}
	}
}

// counter is a plugin with no SDK whose command says how many times it has run: one command that
// asks first, and one that does not.
const counterManifest = `{"name":"counter","version":"0.1.0","protocol":2,"exec":["python3","plugin.py"],"commands":[
{"name":"count","title":"Count","args":[{"name":"note"}]},
{"name":"reset","title":"Reset","confirm":"Reset the count?","args":[{"name":"note"}]}]}`

const counterPlugin = `import json, sys
n = 0
def send(m):
    sys.stdout.write(json.dumps(dict(m, jsonrpc="2.0")) + "\n")
    sys.stdout.flush()
for line in sys.stdin:
    m = json.loads(line)
    method, mid, p = m.get("method"), m.get("id"), m.get("params") or {}
    if method == "initialize":
        send({"id": mid, "result": {"protocol": 2, "capabilities": ["ping"]}})
    elif method in ("ping", "shutdown"):
        send({"id": mid, "result": {}})
        if method == "shutdown":
            break
    elif method == "command/invoke":
        n += 1
        send({"id": mid, "result": {"message": "%s %d" % (p["command"], n), "json": {"runs": n, "note": p["args"].get("note", "")}}})
    elif mid is not None and method is not None:
        send({"id": mid, "error": {"code": -32601, "message": "unknown method " + method}})
`

// An HTML page runs a plugin's command by its name, after a click, as an act; without one, or
// from a plugin's page, it runs nothing.
func TestAPageRunsAPluginsCommand(t *testing.T) {
	if _, err := exec.LookPath("python3"); err != nil {
		t.Skip("python3 not installed")
	}
	d := Start(t, nil)
	html, plugin := actingPages(t, d)
	d.Write(t, "counter/plugin.json", counterManifest, 0o600)
	d.Write(t, "counter/plugin.py", counterPlugin, 0o600)
	d.command(t, true, "plugin.install", map[string]any{"ref": d.Root + "/counter", "enable": true})
	for deadline := time.Now().Add(10 * time.Second); !strings.Contains(d.command(t, true, "plugin.list", map[string]any{"plugin": "counter"}), `"state":"running"`); time.Sleep(20 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("counter never ran")
		}
	}
	window := d.window(t)
	call := func(ref *v1.PageRef, name string, gesture bool) (*v1.InvokeCommandResponse, error) {
		req := &v1.InvokeCommandRequest{Name: name, Page: ref, ArgsJson: `{"note":"hi"}`, Gesture: gesture}
		if gesture {
			req.Window = window
		}
		res, err := d.Command.Invoke(t.Context(), connect.NewRequest(req))
		if err != nil {
			return nil, err
		}
		return res.Msg, nil
	}

	if _, err := call(html, "plugin.counter.count", false); connect.CodeOf(err) != connect.CodeFailedPrecondition || !strings.Contains(err.Error(), "click or key press") {
		t.Fatalf("without a click: %v", err)
	}
	if _, err := call(plugin, "plugin.counter.count", true); err == nil || !strings.Contains(err.Error(), "this page cannot run") {
		t.Fatal("a plugin's page ran another plugin's command")
	}
	res, err := call(html, "plugin.counter.count", true)
	if err != nil || res.GetMessage() != "count 1" || res.GetResultJson() != `{"runs":1,"note":"hi"}` {
		t.Fatalf("after a click: %v %v", res, err)
	}
	q, err := call(html, "plugin.counter.reset", true)
	if err != nil || q.GetAsked().GetMessage() != "Reset the count?" {
		t.Fatalf("reset asks: %v %v", q, err)
	}
	yes, err := d.Command.Invoke(t.Context(), connect.NewRequest(&v1.InvokeCommandRequest{Page: html, Answer: &v1.PageAnswer{RequestId: q.GetAsked().GetId(), Allow: true}}))
	if err != nil || yes.Msg.GetMessage() != "reset 2" {
		t.Fatalf("the yes: %v %v", yes, err)
	}
}

// A page whose trust the user took back is refused what it reads and does, with its access, from
// which the window draws its trust card again.
func TestAnUntrustedPageHearsItsAccess(t *testing.T) {
	d := Start(t, nil)
	p := openPage(t, d)
	var seen struct {
		ETag string `json:"etag"`
	}
	if err := json.Unmarshal([]byte(d.command(t, true, "page.get", map[string]any{"path": p.doc.Path})), &seen); err != nil {
		t.Fatal(err)
	}
	d.command(t, true, "page.trust", map[string]any{"path": p.doc.Path, "etag": seen.ETag, "action": "untrust"})
	for _, req := range []*v1.InvokeCommandRequest{
		{Name: "thread.list", Page: p.ref(), ArgsJson: "{}"},
		{Name: "memory.add", Page: p.ref(), ArgsJson: `{"text":"Likes tables"}`, Gesture: true},
	} {
		_, err := d.Command.Invoke(t.Context(), connect.NewRequest(req))
		var ce *connect.Error
		if !errors.As(err, &ce) || ce.Code() != connect.CodePermissionDenied {
			t.Fatalf("%s: %v, want PermissionDenied", req.GetName(), err)
		}
		var access *v1.PageAccess
		for _, detail := range ce.Details() {
			if v, err := detail.Value(); err == nil {
				access, _ = v.(*v1.PageAccess)
			}
		}
		if access == nil || access.GetPath() != p.doc.Path || access.GetTrusted() {
			t.Errorf("%s: access %v", req.GetName(), access)
		}
	}
}

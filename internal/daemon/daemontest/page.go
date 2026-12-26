package daemontest

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/internal/command"
)

const session = "page"

// page is one open page: a trusted HTML file, with what its window does for it.
type page struct {
	d        *Daemon
	doc      *v1.PageAccess
	messages chan *v1.WatchDataResponse
	// taken is the number of the last message that the page has had.
	taken   uint64
	watches []string          // `thread.list {"thread":["…"]}`, by the watch's id - 1. Empty: no longer
	shows   map[string]string // what each shows: its value, or the code of its error
	// replied is the number that the page's last act brought (InvokeCommandResponse.settled),
	// which settleFor waits for in place of asking Settle, as the window does; nil for none.
	replied *uint64
	// actTook is how long that act took, with the daemon's wait for the watches in it.
	actTook time.Duration
}

func openPage(t *testing.T, d *Daemon) *page {
	t.Helper()
	d.Write(t, "page.html", "<!-- cf:artifact v1 --><!doctype html><p>A page", 0o600)
	path := d.Root + "/page.html"
	p := &page{d: d, shows: map[string]string{}, messages: make(chan *v1.WatchDataResponse)}
	var seen struct {
		ETag string `json:"etag"`
	}
	if err := json.Unmarshal([]byte(d.command(t, true, "page.get", map[string]any{"path": path})), &seen); err != nil {
		t.Fatal(err)
	}
	d.command(t, true, "page.trust", map[string]any{"path": path, "etag": seen.ETag, "action": "trust"})
	var trusted command.PageView
	if err := json.Unmarshal([]byte(d.command(t, true, "page.get", map[string]any{"path": path})), &trusted); err != nil {
		t.Fatal(err)
	}
	p.doc = &v1.PageAccess{Path: trusted.Path, ArtifactId: trusted.ArtifactID, DocumentId: trusted.DocumentID}
	stream, err := d.Data.Watch(t.Context(), connect.NewRequest(&v1.WatchDataRequest{Session: session, Page: &v1.PageRef{Page: &v1.PageRef_Html{
		Html: &v1.HtmlPageRef{Path: p.doc.Path, ArtifactId: p.doc.ArtifactId, DocumentId: p.doc.DocumentId}}}}))
	if err != nil {
		t.Fatal(err)
	}
	if !stream.Receive() { // the page is open
		t.Fatal(stream.Err())
	}
	go func() {
		defer close(p.messages)
		for stream.Receive() {
			if m := stream.Msg(); m.Number > 0 || len(m.Values) > 0 {
				select {
				case p.messages <- m:
				case <-t.Context().Done():
					return
				}
			}
		}
	}()
	return p
}

// command runs a command as the user does in the app, or as the CLI outside a thread does with
// --yes. A page calls only what it reads and does by name (page.act).
func (d *Daemon) command(t *testing.T, user bool, name string, args map[string]any) (resultJSON string) {
	t.Helper()
	res, err := d.run(t, user, name, args)
	if err != nil {
		t.Fatalf("%s %v: %v", name, args, err)
	}
	return res
}

func (d *Daemon) run(t *testing.T, user bool, name string, args map[string]any) (resultJSON string, err error) {
	from := &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_CLI}
	if user {
		from = &v1.UiContext{ActiveView: "settings", ActiveWorktreePath: d.Active}
	}
	req := &v1.InvokeCommandRequest{Name: name, Context: from, Yes: true, Confirmed: user}
	out, err := invoke(t, d.Client, req, args)
	// What speaks for the user asks them though the caller said yes: the user answers it, with
	// what the question bound.
	if cr := confirmation(err); cr != nil && !user {
		bound := maps.Clone(args)
		for k, v := range cr.GetBind() {
			bound[k] = v
		}
		req.Confirmed = true
		return invoke(t, d.Client, req, bound)
	}
	return out, err
}

// confirmation is the question that err asks, nil for none.
func confirmation(err error) *v1.ConfirmationRequired {
	var ce *connect.Error
	if !errors.As(err, &ce) {
		return nil
	}
	for _, d := range ce.Details() {
		if v, derr := d.Value(); derr == nil {
			if cr, ok := v.(*v1.ConfirmationRequired); ok {
				return cr
			}
		}
	}
	return nil
}

// runAs runs a command as the CLI does in the Claude process of a thread or a search (as).
func (d *Daemon) runAs(t *testing.T, who, name string, args map[string]any) (resultJSON string, err error) {
	from := &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_CLI}
	if who != "search" {
		from.ActiveThreadId = who
	}
	return invoke(t, d.as(t, who), &v1.InvokeCommandRequest{Name: name, Context: from}, args)
}

func invoke(t *testing.T, c *client.Client, req *v1.InvokeCommandRequest, args map[string]any) (resultJSON string, err error) {
	req.Args = make(map[string]string, len(args))
	for k, v := range args {
		req.Args[k] = fmt.Sprint(v)
	}
	res, err := c.Command.Invoke(t.Context(), connect.NewRequest(req))
	if err != nil {
		return "", err
	}
	return res.Msg.ResultJson, nil
}

// watch has the page watch more, and no longer what is over.
func (p *page) watch(t *testing.T, calls, over []string) {
	t.Helper()
	var start []*v1.PageWatch
	var end []uint64
	for _, call := range over {
		i := slices.Index(p.watches, call)
		p.watches[i] = ""
		end = append(end, uint64(i+1))
		if !slices.Contains(p.watches, call) {
			delete(p.shows, call)
		}
	}
	for _, call := range calls {
		p.watches = append(p.watches, call)
		name, args, fields := parseCall(call)
		start = append(start, &v1.PageWatch{Id: uint64(len(p.watches)), Resource: name, ArgsJson: args, Select: fields})
	}
	if _, err := p.d.Data.Change(t.Context(), connect.NewRequest(&v1.ChangeDataRequest{Session: session, Start: start, End: end})); err != nil {
		t.Fatal(err)
	}
}

// act does what one of the page's own actions is (cf.act), as the window does it.
func (p *page) act(t *testing.T, name string, args map[string]any) (result string, err error) {
	b, err := json.Marshal(args)
	if err != nil {
		t.Fatal(err)
	}
	// As the window acts for the page on a click: with the gesture, and with the yes of a page
	// that has asked already, for the number of the page's stream that has what it did.
	began := time.Now()
	res, err := p.d.Command.Invoke(t.Context(), connect.NewRequest(&v1.InvokeCommandRequest{
		Name: name, Page: p.ref(), ArgsJson: string(b), Gesture: true, Yes: true, Settle: session}))
	p.replied, p.actTook = nil, time.Since(began)
	if err != nil {
		return "", err
	}
	if q := res.Msg.GetAsked(); q != nil {
		t.Fatalf("%s asks though the page has said yes: %v", name, q)
	}
	if res.Msg.Settled == nil {
		t.Fatalf("%s ran, and its reply has no number for the page's watches", name)
	}
	p.replied = res.Msg.Settled
	return res.Msg.GetResultJson(), nil
}

// ref names the page as the window does.
func (p *page) ref() *v1.PageRef {
	return &v1.PageRef{Page: &v1.PageRef_Html{Html: &v1.HtmlPageRef{Path: p.doc.Path, ArtifactId: p.doc.ArtifactId, DocumentId: p.doc.DocumentId}}}
}

// settle takes what the page has when an action of it resolves now.
func (p *page) settle(t *testing.T) {
	t.Helper()
	p.settleFor(t, "")
}

// settleFor is settle for the page's own action of that name, which waits only for what the
// action declares it changes, as the window has it wait. After the page's act (act), it takes the
// number that its reply brought, as the window does, and asks Settle for nothing.
func (p *page) settleFor(t *testing.T, action string) {
	t.Helper()
	if replied := p.replied; action != "" && replied != nil {
		p.replied = nil
		// As for Settle below: a reply that took a second or more may have stopped waiting.
		if p.actTook < time.Second {
			p.takeTo(t, *replied)
			return
		}
	}
	for {
		began := time.Now()
		res, err := p.d.Data.Settle(t.Context(), connect.NewRequest(&v1.SettleDataRequest{Session: session, Action: action}))
		if err != nil {
			t.Fatal(err)
		}
		// A page waits for one second at most, and then goes on with what it has. On a machine
		// that is too slow for that the rest is asked for again, so that only what is missing
		// fails, and not what is late.
		if time.Since(began) >= time.Second {
			continue
		}
		p.takeTo(t, res.Msg.Number)
		return
	}
}

// takeTo takes the messages up to the one of that number.
func (p *page) takeTo(t *testing.T, number uint64) {
	t.Helper()
	for p.taken < number {
		if !p.take(t) {
			t.Fatalf("message %d never came: the last was %d", number, p.taken)
		}
	}
}

// take waits for the next message.
func (p *page) take(t *testing.T) (ok bool) {
	t.Helper()
	// What never comes is said shortly before the test binary would end without a word of it.
	ctx := t.Context()
	if end, ok := t.Deadline(); ok {
		var cancel context.CancelFunc
		ctx, cancel = context.WithDeadline(ctx, end.Add(-10*time.Second))
		defer cancel()
	}
	var m *v1.WatchDataResponse
	select {
	case m = <-p.messages:
	case <-ctx.Done():
	}
	if m == nil {
		return false
	}
	p.taken = m.Number
	for _, v := range m.Values {
		if call := p.watches[v.Id-1]; call != "" {
			p.shows[call] = cmp.Or(v.Code, v.DataJson)
		}
	}
	return true
}

// waits reports that one of its watches has shown nothing yet.
func (p *page) waits() bool {
	return slices.ContainsFunc(p.watches, func(call string) bool { _, ok := p.shows[call]; return call != "" && !ok })
}

// fresh reads everything that the page watches once more, as the user does, but for what skip
// says.
func (p *page) fresh(t *testing.T, skip func(call string) bool) map[string]string {
	t.Helper()
	return p.d.readAll(t, slices.DeleteFunc(slices.Clone(p.watches), func(call string) bool { return call == "" || skip(call) }))
}

// readAll reads each call as the user does, as the command of the read prints it with --json.
func (d *Daemon) readAll(t *testing.T, calls []string) map[string]string {
	t.Helper()
	data := api.NewData(d.reads)
	return readEach(t, calls, func(call string) (string, error) {
		name, args, fields := parseCall(call)
		value, err := data.ReadData(t.Context(), command.DataRequest{Resource: name, ArgsJSON: args, Select: fields})
		return string(value), err
	})
}

// readEach reads each call at once, its value or the code of its error.
func readEach(t *testing.T, calls []string, read func(call string) (string, error)) map[string]string {
	t.Helper()
	out := make(map[string]string, len(calls))
	var mu sync.Mutex
	var wg sync.WaitGroup
	for _, call := range calls {
		wg.Go(func() {
			value, err := read(call)
			if err != nil {
				value = readCode(err)
				if strings.Contains(err.Error(), "omitempty") { // publicrecord.RefuseUnset
					t.Errorf("%s: %v", call, err)
				}
			}
			mu.Lock()
			defer mu.Unlock()
			out[call] = value
		})
	}
	wg.Wait()
	return out
}

// parseCall takes a watch apart: `pr.get {"number":1} select pullRequest commit` is a watch of
// pr.get that selects two fields, as a page that draws only them has it.
func parseCall(call string) (name, args string, fields []string) {
	name, rest, _ := strings.Cut(call, " ")
	rest, sel, _ := strings.Cut(" "+rest, " select ")
	return name, cmp.Or(strings.TrimSpace(rest), "{}"), strings.Fields(sel)
}

func readCode(err error) string {
	if ce, ok := err.(*connect.Error); ok {
		for _, d := range ce.Details() {
			if v, err := d.Value(); err == nil {
				if f, ok := v.(*v1.PageCallFailure); ok {
					return f.Code
				}
			}
		}
	}
	return err.Error()
}

// differ are the watches that a and b both have, with another value, whatever the fields named
// in but say.
func differ(a, b map[string]string, but ...string) []string {
	var out []string
	for _, call := range slices.Sorted(maps.Keys(a)) {
		if v, ok := b[call]; ok && a[call] != v && !same(a[call], v, but) {
			out = append(out, call)
		}
	}
	return out
}

// marks are how a read at the command line writes what a page gets as it is.
var marks = strings.NewReplacer(`\u003c`, "<", `\u003e`, ">", `\u0026`, "&")

// same: the two are one value.
func same(a, b string, but []string) bool {
	if marks.Replace(a) == marks.Replace(b) {
		return true
	}
	var x, y any
	if json.Unmarshal([]byte(a), &x) != nil || json.Unmarshal([]byte(b), &y) != nil {
		return false
	}
	return reflect.DeepEqual(without(x, but), without(y, but))
}

// without takes the fields of these names out of a value, wherever they are.
func without(v any, names []string) any {
	switch v := v.(type) {
	case map[string]any:
		for _, name := range names {
			delete(v, name)
		}
		for _, in := range v {
			without(in, names)
		}
	case []any:
		for _, in := range v {
			without(in, names)
		}
	}
	return v
}

// apart says where two values differ, at most five places of it.
func apart(a, b string) string {
	var x, y any
	if json.Unmarshal([]byte(a), &x) != nil || json.Unmarshal([]byte(b), &y) != nil {
		return fmt.Sprintf("\n  %.200s -> %.200s", a, b)
	}
	var out []string
	var walk func(at string, x, y any)
	walk = func(at string, x, y any) {
		if reflect.DeepEqual(x, y) || len(out) == 5 {
			return
		}
		if x, ok := x.(map[string]any); ok {
			if y, ok := y.(map[string]any); ok {
				both := maps.Clone(x)
				maps.Copy(both, y)
				for _, k := range slices.Sorted(maps.Keys(both)) {
					walk(at+"."+k, x[k], y[k])
				}
				return
			}
		}
		if x, ok := x.([]any); ok {
			if y, ok := y.([]any); ok && len(x) == len(y) {
				for i := range x {
					walk(fmt.Sprintf("%s.%d", at, i), x[i], y[i])
				}
				return
			}
		}
		from, _ := json.Marshal(x)
		to, _ := json.Marshal(y)
		out = append(out, fmt.Sprintf("\n  %s: %.200s -> %.200s", strings.TrimPrefix(at, "."), from, to))
	}
	walk("", x, y)
	return strings.Join(out, "")
}

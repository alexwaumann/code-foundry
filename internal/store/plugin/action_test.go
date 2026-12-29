package plugin_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/detached"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/unsaved"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// These tests hold the host to its contract with actions of their own, one answered by a
// command of the registry and one by code of its own.

type stampArgs struct {
	Place string `json:"place"`
	Times int32  `json:"times,omitempty" min:"1"`
	Text  string `json:"text,omitempty" max:"2000"`
	Seen  string `json:"seen,omitempty"`
}

type stamped struct {
	Times int32 `json:"times" min:"1"`
	How   mood  `json:"how,omitempty"`
}

var (
	byCommand = pageapi.NewAction[stampArgs, *stamped]("test.command", pageapi.AnyPage)
	byActor   = pageapi.NewAction[stampArgs, *stamped]("test.actor", pageapi.AnyPage)
	inThread  = pageapi.NewAction[pageapi.OnThread, pageapi.None]("test.thread", pageapi.LinkedThread)
)

// stamper asks before it stamps a "desk". It pins what the user was shown.
type stamper struct {
	ran    *[]stampArgs
	result func(stampArgs) (*stamped, error)
}

func (stamper) Normalize(a *stampArgs) error {
	a.Place = strings.TrimSpace(a.Place)
	if a.Seen != "" {
		return errors.New("seen is the host's")
	}
	return nil
}

func (stamper) Ask(_ context.Context, a *stampArgs) (*plugin.Question, error) {
	if a.Place != "desk" {
		return nil, nil
	}
	a.Seen = "clean"
	return &plugin.Question{Title: "Stamp", Message: "Stamp the desk?", Label: "Stamp it", Tone: command.ConfirmToneSuccess}, nil
}

func (s stamper) Act(_ context.Context, a stampArgs) (*stamped, error) {
	*s.ran = append(*s.ran, a)
	return s.result(a)
}

// stampEnv has the two actions above, which do the same, and a command behind the first.
func stampEnv(t *testing.T, ran *[]stampArgs, result func(stampArgs) (*stamped, error)) (*env, *commandtest.Emitter) {
	t.Helper()
	emit := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
	s := stamper{ran: ran, result: result}
	e := newEnv(t, func(o *plugin.Options) {
		o.Facts = &fakeFacts{threads: map[string]plugin.ThreadFacts{"s-1": {ID: "s-1"}}}
		o.Emitter = emit
		o.Providers = []plugin.Provider{plugin.ByCommand(byCommand, s.Normalize, nil), plugin.Action(byActor, s)}
		o.Operations = []pageapi.Operation{byActor.Operation, byCommand.Operation}
	})
	err := e.reg.Register(command.Command{
		Name: "test.command", Title: "Stamp", Category: "Test",
		Args:    []command.ArgSpec{{Name: "place", Type: command.String, Required: true}, {Name: "times", Type: command.Int}, {Name: "text", Type: command.String}, {Name: "seen", Type: command.String, Internal: command.ForQuestion}},
		Confirm: "Stamp the {place}?", ConfirmLabel: "Stamp it", ConfirmTone: command.ConfirmToneSuccess,
		ConfirmIf:   func(_ context.Context, _ command.Context, a command.Args) bool { return a.String("place") == "desk" },
		BindConfirm: "seen", ConfirmBind: func(context.Context, command.Context, command.Args, string) string { return "clean" },
		Run: func(ctx context.Context, _ command.Context, a command.Args) (command.Result, error) {
			out, err := s.Act(ctx, stampArgs{Place: a.String("place"), Times: int32(a.Int("times")), Text: a.String("text"), Seen: a.String("seen")})
			if err != nil || out == nil {
				return command.Result{}, err
			}
			return command.Result{JSON: map[string]any{"times": out.Times, "how": out.How, "private": true}}, nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return e, emit
}

// An action asks the user, is refused twice over and gives its result alike, whatever
// answers it and whichever page has it.
func TestActionsAskAlike(t *testing.T) {
	var ran []stampArgs
	e, emit := stampEnv(t, &ran, func(stampArgs) (*stamped, error) { return &stamped{Times: 3, How: "loud"}, nil })
	page, _, _, call := e.frontendCalls()
	denied := plugin.ErrFailedPrecondition
	const desk, wall, done = `{"place":"desk"}`, `{"place":" wall "}`, `{"times":3,"how":"loud"}`
	for _, name := range []string{byCommand.Name, byActor.Name} {
		t.Run(name, func(t *testing.T) {
			ran = nil
			click := page
			click.Interactive = true

			// Without a question it runs at once.
			if r := call(click, false, name, wall, nil); r.Asked || string(r.JSON) != done || len(ran) != 1 || ran[0] != (stampArgs{Place: "wall"}) {
				t.Fatalf("%+v ran %+v", r, ran)
			}

			r := call(click, false, name, desk, nil)
			q := r.Confirmation
			if !r.Asked || q == nil || q.ID == "" || q.Caller != "demo" || q.Title != "Stamp" || q.Message != "Stamp the desk?" || q.Label != "Stamp it" || q.Tone != "success" || r.JSON != nil {
				t.Fatalf("%+v %+v", r, q)
			}
			call(click, false, name, desk, denied) // it already asks
			yes := click
			yes.ConfirmationID, yes.Approved = q.ID, true
			call(yes, false, name, `{"place":"desk","times":2}`, denied) // not what the user was asked
			if len(ran) != 1 {
				t.Fatalf("ran before the answer: %+v", ran)
			}
			if r := call(yes, false, name, desk, nil); r.Asked || string(r.JSON) != done || len(ran) != 2 || ran[1] != (stampArgs{Place: "desk", Seen: "clean"}) {
				t.Fatalf("%+v ran %+v", r, ran)
			}
			call(yes, false, name, desk, denied) // one answer, one run

			no := click
			no.ConfirmationID = call(click, false, name, desk, nil).Confirmation.ID
			if r := call(no, false, name, desk, nil); r.Message != "Action declined" || len(ran) != 2 {
				t.Fatalf("declined: %+v ran %+v", r, ran)
			}

			// A trusted file's action is the same one, with the file's name on the question.
			a, err := e.m.PageAct(name, desk, "a file", "", plugin.Upfront{})
			if err != nil {
				t.Fatal(err)
			}
			res, err := a.Run(t.Context())
			if err != nil || res.Question == nil || res.Question.Caller != "a file" || res.Question.Message != "Stamp the desk?" || len(ran) != 2 {
				t.Fatalf("%+v %v ran %+v", res, err, ran)
			}
			res, err = res.Question.Yes.Run(t.Context())
			if err != nil || res.Question != nil || string(res.Data) != done || len(ran) != 3 || ran[2].Seen != "clean" {
				t.Fatalf("%+v %v ran %+v", res, err, ran)
			}
		})
	}

	// No window shows the page. The app's other windows can run a command, and so can ask
	// about it; they know nothing of a provider.
	if r := call(page, false, byCommand.Name, desk, nil); !r.Asked || r.Confirmation != nil || r.JSON != nil {
		t.Errorf("a command without a window: %+v", r)
	}
	if in := emit.Intents(); len(in) != 1 || in[0].GetInvokeCommand().GetArgs()["place"] != "desk" || in[0].GetInvokeCommand().GetArgs()["seen"] != "" {
		t.Errorf("handed over: %v", in)
	}
	before := len(ran)
	call(page, false, byActor.Name, desk, denied)
	if len(ran) != before {
		t.Error("it ran without the user's yes")
	}
	call(page, false, byActor.Name, wall, nil)
}

// What an action was given, refused before anything runs.
func TestActionLimits(t *testing.T) {
	var ran []stampArgs
	e, _ := stampEnv(t, &ran, func(stampArgs) (*stamped, error) { return nil, nil })
	m := e.start()
	long, shared := strings.Repeat("\u0001", 2000), strings.Repeat(" ", pageapi.SharedArgs)
	escaped, _ := json.Marshal(long) // six bytes a character
	for _, name := range []string{byCommand.Name, byActor.Name} {
		for raw, want := range map[string]string{
			`{"place":"wall"}`: "",
			`{"place":"wall","times":1,"text":` + string(escaped) + `}`:   "",
			`{"place":"wall","times":0}`:                                  `expected at least 1`,
			`{"place":"wall","times":-1}`:                                 `expected at least 1`,
			`{"place":"wall","text":"` + strings.Repeat("é", 2001) + `"}`: `expected at most 2000 characters`,
			`{"place":"wall"` + shared + `}`:                              `the arguments other than text exceed 8 KiB`,
			`{"place":"` + strings.Repeat("x", 20<<10) + `"}`:             `at most 19 KiB`,
			`{"place":"wall","seen":"dirty"}`:                             `seen is the host's`,
			`{"times":1}`:                                                 `needs "place"`,
			`{"place":"wall","why":""}`:                                   `does not accept "why"`,
		} {
			_, err := m.PageAct(name, raw, "a file", "", plugin.Upfront{})
			if (want == "") != (err == nil) || err != nil && (!errors.Is(err, plugin.ErrInvalidArgument) || !strings.Contains(err.Error(), want)) {
				t.Errorf("%s %.40s: %v, want %q", name, raw, err, want)
			}
		}
	}
}

// A page is told how a call ended: one whose work goes on without it is running, so that it does
// not offer to run it again as it would after a timeout.
func TestCommandErrorCodeOfWorkThatGoesOn(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 0)
	defer cancel()
	<-ctx.Done()
	left := detached.Left(ctx, "Publishing it", "project.list")
	for _, tt := range []struct {
		err  error
		want pageapi.ErrorCode
	}{
		{fmt.Errorf("git push: %w", context.DeadlineExceeded), pageapi.Timeout},
		{left, pageapi.Running},
		{fmt.Errorf("publish: %w", left), pageapi.Running},
		{fmt.Errorf("publish: %w", &pageapi.Error{Code: pageapi.Changed, Err: left}), pageapi.Changed},
	} {
		if got := plugin.CommandErrorCode(tt.err); got != tt.want {
			t.Errorf("CommandErrorCode(%v) = %s, want %s", tt.err, got, tt.want)
		}
	}
}

// An action that has run never fails for its result, or the page would have it run again.
func TestActionResults(t *testing.T) {
	var ran []stampArgs
	var result *stamped
	var fails error
	e, _ := stampEnv(t, &ran, func(stampArgs) (*stamped, error) {
		if result == nil && fails == nil {
			return nil, nil
		}
		return result, fails
	})
	m := e.start()
	for _, name := range []string{byCommand.Name, byActor.Name} {
		for _, tc := range []struct {
			result *stamped
			fails  error
			want   string
			err    error
		}{
			{&stamped{Times: 1}, nil, `{"times":1}`, nil},
			{&stamped{Times: 0}, nil, "", nil},
			{&stamped{Times: 1, How: "sad"}, nil, "", nil},
			{nil, fmt.Errorf("%w: no ink", command.ErrInvalidArgs), "", plugin.ErrInvalidArgument},
			{nil, errors.New("no ink"), "", plugin.ErrFailedPrecondition},
		} {
			if name == byActor.Name && errors.Is(tc.fails, command.ErrInvalidArgs) {
				tc.fails = pageapi.Errorf(pageapi.Invalid, "no ink")
			}
			result, fails = tc.result, tc.fails
			a, err := m.PageAct(name, `{"place":"wall"}`, "a file", "", plugin.Upfront{})
			if err != nil {
				t.Fatal(err)
			}
			res, err := a.Run(t.Context())
			if string(res.Data) != tc.want || !errors.Is(err, tc.err) || err != nil && !strings.HasSuffix(plugin.PageErrorText(err), "no ink") {
				t.Errorf("%s %+v %v: %s %v", name, tc.result, tc.fails, res.Data, err)
			}
		}
	}
	// A command's result that lacks a declared field is not completed with a guess.
	result, fails = nil, nil
	for name, want := range map[string]string{byCommand.Name: "", byActor.Name: "null"} {
		a, err := m.PageAct(name, `{"place":"wall"}`, "a file", "", plugin.Upfront{})
		if err != nil {
			t.Fatal(err)
		}
		if res, err := a.Run(t.Context()); err != nil || string(res.Data) != want {
			t.Errorf("%s without a result: %q %v", name, res.Data, err)
		}
	}
}

// panics is an action whose code does, in one of its parts.
type panics struct{ in string }

func (p panics) Normalize(*pageapi.OnThread) error { p.at("normalize"); return nil }
func (p panics) Ask(context.Context, *pageapi.OnThread) (*plugin.Question, error) {
	p.at("ask")
	return nil, nil
}
func (p panics) Act(context.Context, pageapi.OnThread) (pageapi.None, error) {
	p.at("act")
	return pageapi.None{}, nil
}
func (p panics) at(part string) {
	if p.in == part {
		panic("secret")
	}
}

// A panic fails the one call, and a plugin's page acts on its tab's thread.
func TestActionPanics(t *testing.T) {
	for _, in := range []string{"normalize", "ask", "act", ""} {
		e := newEnv(t, func(o *plugin.Options) {
			o.Facts = &fakeFacts{threads: map[string]plugin.ThreadFacts{"s-1": {ID: "s-1"}}}
			o.Providers = []plugin.Provider{plugin.Action(inThread, panics{in})}
			o.Operations = []pageapi.Operation{inThread.Operation}
		})
		_, page, _, call := e.frontendCalls()
		page.Interactive = true
		if in == "" {
			if r := call(page, false, inThread.Name, "{}", nil); r.JSON != nil || r.Asked {
				t.Errorf("%+v", r)
			}
			call(page, false, inThread.Name, `{"id":"s-2"}`, plugin.ErrInvalidArgument)
			continue
		}
		page.Command, page.ArgsJSON = inThread.Name, "{}"
		for range 2 { // the call before it left nothing behind
			if _, err := e.m.CallFrontend(t.Context(), page); err == nil || plugin.PageErrorText(err) != "the operation failed unexpectedly" {
				t.Errorf("in %s: %v", in, err)
			}
		}
	}
}

// An action that carries a file's contents is held to what such a call carries as it is sent,
// which is the 1 MiB that the app writes at once however JSON escapes it: a page's Export of a
// CSV, 1 MiB of bytes in base64, or 1 MiB of control characters reaches the command whole, which
// holds the text to its own size.
func TestCarryingActionLimit(t *testing.T) {
	var got []string
	e := newEnv(t, func(o *plugin.Options) {
		o.Providers = []plugin.Provider{plugin.ByCommand(pageapi.FileWrite, nil, nil)}
		o.Operations = []pageapi.Operation{pageapi.FileWrite.Operation}
	})
	err := e.reg.Register(command.Command{
		Name: "file.write", Title: "Write File", Category: "View",
		Args: []command.ArgSpec{{Name: "path", Type: command.Path, Required: true}, {Name: "base", Type: command.Path}, {Name: "text", Type: command.String}, {Name: "contents", Type: command.String}, {Name: "etag", Type: command.String}, {Name: "create", Type: command.Bool}},
		Run: func(_ context.Context, _ command.Context, a command.Args) (command.Result, error) {
			got = append(got, a.String("text")+a.String("contents"))
			return command.Result{JSON: pageapi.FileWritten{Path: a.Path("path"), Etag: "e", Size: 1, Created: true}}, nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	m := e.start()
	var csv strings.Builder
	for i := 0; csv.Len() < 200<<10; i++ {
		fmt.Fprintf(&csv, "%d,\"Café, Zürich\",\"say \"\"hi\"\"\",\t%d\n", i, i*7)
	}
	// What file.write and file.edit take, whatever JSON makes of it.
	for _, most := range []int{command.MaxWriteBytes, unsaved.MaxText} {
		if pageapi.SharedArgs+6*most > pageapi.CarriedArgs {
			t.Errorf("a call carries %d bytes, too few for %d bytes of text", pageapi.CarriedArgs, most)
		}
	}
	contents := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0xff}, command.MaxWriteBytes))
	for _, tc := range []struct {
		name string
		args map[string]string
		want string
	}{
		{"a CSV of 200 KiB", map[string]string{"path": "/wt/rows.csv", "text": csv.String()}, ""},
		{"1 MiB of bytes in base64", map[string]string{"path": "/wt/rows.bin", "contents": contents}, ""},
		{"1 MiB that JSON escapes to six bytes each", map[string]string{"path": "/wt/bell.txt", "text": strings.Repeat("\a", command.MaxWriteBytes)}, ""},
		{"past what a call carries", map[string]string{"path": "/wt/rows.csv", "text": strings.Repeat("x", pageapi.CarriedArgs)}, "at most 6152 KiB"},
	} {
		raw, err := json.Marshal(tc.args)
		if err != nil {
			t.Fatal(err)
		}
		got = nil
		a, err := m.PageAct("file.write", string(raw), "a file", "", plugin.Upfront{})
		if err == nil {
			_, err = a.Run(t.Context())
		}
		switch {
		case tc.want == "" && err != nil:
			t.Errorf("%s (%d bytes as sent): %v", tc.name, len(raw), err)
		case tc.want == "" && (len(got) != 1 || got[0] != tc.args["text"]+tc.args["contents"]):
			t.Errorf("%s: the command had %d texts", tc.name, len(got))
		case tc.want != "" && (err == nil || !errors.Is(err, plugin.ErrInvalidArgument) || !strings.Contains(err.Error(), tc.want)):
			t.Errorf("%s: %v, want %q", tc.name, err, tc.want)
		}
	}
}

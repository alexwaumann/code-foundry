package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/ui"
)

// The demo surface shows every v1 node kind across eight tabs (Overview with a stats row
// and a bar chart, charts.go, Form, Log,
// Assistant and Shell with the plugin's own thread and terminal, owned.go, Layout
// with columns, panes, a grid, dividers, spacers, groups, a container, a toolbar and a
// footer, layout.go, Runs with a master-detail whose detail has its own tabs, runs.go, over
// sortable and grouped tables, builds.go, and Todo with a list's interactive rows,
// todo.go):
// what the GUI's renderer and the mock daemon's fixtures are built against
// (internal/store/plugin/testdata/hello-demo/). The pinned surface appears only on the
// threads the demo's Pin button marked (a context fact, hello.pinned). The checks
// surface appears on a thread whose pull request has GitHub Actions checks and lists
// them through the host's pr.checks command.

// demo is one open instance of the demo surface.
type demo struct {
	h    *pluginsdk.Host
	open pluginsdk.SurfaceOpen
	ctx  context.Context
	stop context.CancelFunc
	own  *owned // the plugin's thread and terminal, shared by every instance
	// picks is the run a notification's button asked for (notify.go), shared.
	picks *runPicks

	mu      sync.Mutex
	tab     string
	clicks  int
	saved   map[string]any
	pinned  bool
	running bool // the log tab's simulated build
	started time.Time
	build   int
	ownErr  error // why the Assistant or Shell tab has nothing to show
	filter  layoutFilter
	// peopleQuery is the Form tab's reviewers picker's last search (picker.go).
	peopleQuery string
	runs        runsState
	failed      bool // the Overview's Failing card narrows its chart (charts.go)
	// priority is Build #2's priority ("low", "normal", "high"), picked in its row's menu.
	priority string
	todo     todoState
	builds   buildsState
}

// demoFactory opens demo instances sharing own and picks (an instance starts on the run
// a notification's button picked for its thread).
func demoFactory(own *owned, picks *runPicks) pluginsdk.SurfaceFactory {
	return func(_ context.Context, h *pluginsdk.Host, open pluginsdk.SurfaceOpen) (pluginsdk.Surface, error) {
		ctx, stop := context.WithCancel(context.Background())
		d := &demo{h: h, open: open, ctx: ctx, stop: stop, own: own, picks: picks, tab: "overview", started: time.Now(), priority: "normal", todo: newTodo(), builds: newBuilds()}
		picks.opened(d)
		h.Log().Debug("demo opened", "instance", open.Instance, "thread", open.Context.ThreadID)
		return d, d.render()
	}
}

// prepare makes what tab shows (the assistant thread, the clock terminal) before it
// renders; outside d.mu, since it calls the host.
func (d *demo) prepare(ctx context.Context, tab string) {
	var err error
	switch tab {
	case "assistant", "layout":
		_, err = d.own.assistant(ctx, d.h)
	case "shell":
		_, err = d.own.shell(ctx, d.h)
	default:
		return
	}
	if err != nil {
		d.h.Log().Warn("demo tab", "tab", tab, "err", err.Error())
	}
	d.mu.Lock()
	d.ownErr = err
	d.mu.Unlock()
}

// render sends the current tab's view.
func (d *demo) render() error {
	d.mu.Lock()
	v := d.viewLocked()
	d.mu.Unlock()
	return d.h.UpdateView(d.open.Instance, v)
}

func (d *demo) viewLocked() ui.View {
	thread := d.open.Context.ThreadID
	pin := "Pin to this thread"
	if d.pinned {
		pin = "Unpin"
	}
	header := &ui.Header{
		Icon: "sparkles", Title: "Hello demo", TabTitle: "Hello",
		Pill:     ui.NewPill("demo", ui.ToneOK),
		Subline:  ui.Spans(ui.T("opened "), ui.At(d.started, ui.TimeRelative), ui.T(" · thread "), ui.T(thread).AsMono()),
		Trailing: ui.Spans(ui.T(fmt.Sprintf("%d clicks", d.clicks)).WithTone(ui.ToneMuted)),
		Actions: []ui.Button{
			ui.EventButton("hdr-refresh", "Refresh", "refresh").WithIcon("refresh-cw").AsIconOnly(),
			ui.URLButton("hdr-docs", "Open the plugin docs", "https://github.com/alexwaumann/code-foundry").WithIcon("external-link").AsIconOnly(),
		},
		Menu: headerMenu(),
	}
	tabs := ui.NewTabs(d.tab, ui.NewTab("overview", "Overview"), ui.NewTab("form", "Form"), ui.NewTab("log", "Log"),
		ui.NewTab("assistant", "Assistant"), ui.NewTab("shell", "Shell"), ui.NewTab("layout", "Layout"), ui.NewTab("run-list", "Runs"),
		ui.NewTab("todo", "Todo"))
	tabs.Items[2].Badge = ui.NewPill("live", ui.ToneAttention)
	if !d.running {
		tabs.Items[2].Badge = nil
	}
	var nodes, toolbar, footer []ui.Node
	var page *ui.Page
	switch d.tab {
	case "form":
		nodes = d.formNodes()
	case "log":
		nodes = d.logNodes()
	case "assistant":
		id, _ := d.own.ids()
		nodes = assistantNodes(id, d.ownErr)
	case "shell":
		_, id := d.own.ids()
		nodes = shellNodes(id, d.ownErr)
	case "layout":
		id, _ := d.own.ids()
		nodes = layoutNodes(id, d.ownErr, d.filter)
		toolbar, footer = layoutChrome(d.filter)
	case "run-list":
		tables, builds := buildsNodes(d.builds, d.h.HasCapability(ui.TableMeterCapability))
		nodes = append(runsNodes(d.runs), tables...)
		if d.h.HasCapability(ui.PackagedPageCapability) {
			page = comparePage(builds)
		}
	case "todo":
		nodes = todoNodes(d.todo)
	default:
		nodes = d.overviewNodes(pin)
	}
	return ui.View{Page: page, Header: header, Tabs: tabs, Toolbar: toolbar, Nodes: nodes, Footer: footer}
}

func (d *demo) overviewNodes(pin string) []ui.Node {
	now := time.Now()
	text := ui.NewText("intro", ui.Spans(
		ui.T("Every "), ui.T("v1").AsStrong(), ui.T(" node kind, rendered by "), ui.T("Code Foundry").Link("https://github.com/alexwaumann/code-foundry"),
		ui.T(". A build took "), ui.For(100*time.Second), ui.T(", the next starts "), ui.At(now.Add(3*time.Minute), ui.TimeCountdown),
		ui.T(" · warning").WithTone(ui.ToneAttention), ui.T(" · error").WithTone(ui.ToneError), ui.T(" · ").WithTone(ui.ToneMuted), ui.T("mono").AsMono(),
	))
	small := ui.Node{Key: "code", Text: &ui.Text{Content: ui.Plain("HELLO-4821"), Size: ui.TextLg, Copyable: true}}
	md := ui.NewMarkdown("about", "**Markdown** with `code`, a [link](https://example.com) and a list:\n\n- one\n- two\n")
	pairs := ui.NewPairs("facts",
		ui.Pair{Key: "p-thread", Label: "Thread", Value: ui.Spans(ui.T(d.open.Context.ThreadID).AsMono()), Copyable: true},
		ui.Pair{Key: "p-status", Label: "Status", Pill: ui.NewPill("passing", ui.ToneOK)},
		ui.Pair{Key: "p-elapsed", Label: "Running for", Value: ui.Spans(ui.At(d.started, ui.TimeElapsed))},
	)
	list := ui.Node{Key: "runs", List: &ui.List{GlyphStyle: ui.GlyphDot, EmptyText: "No runs", Rows: []ui.Row{
		{Key: "run-3", Glyph: ui.StatusGlyph(ui.StatusRunning), Title: "Build #3", TitleMeta: ui.Plain("main"),
			Line2: ui.Spans(ui.T("started "), ui.At(now.Add(-42*time.Second), ui.TimeElapsed)), Trailing: ui.Spans(ui.For(42 * time.Second)),
			Action:  ui.EventAction("open-run", "3"),
			Actions: []ui.Button{ui.EventButton("run-3-cancel", "Cancel", "cancel-run").WithIcon("square").AsIconOnly()}},
		{Key: "run-2", Glyph: ui.StatusGlyph(ui.StatusFailed), Title: "Build #2", Pill: ui.NewPill("failed", ui.ToneError),
			Line2: ui.Spans(ui.T("deploy failed").WithTone(ui.ToneError)), Trailing: ui.Spans(ui.For(95 * time.Second)), Action: ui.EventAction("open-run", "2"),
			Actions: runActions(), Menu: runMenu(d.priority)},
		{Key: "run-1", Glyph: ui.IconGlyph("check", ui.ToneNeutral), Title: "Build #1", Trailing: ui.Spans(ui.At(now.Add(-time.Hour), ui.TimeRelative)), Selected: true},
	}}}
	chips := ui.NewChips("stages",
		ui.Chip{Key: "st-build", Label: "Build", Status: ui.StatusOK, Meta: ui.Spans(ui.For(31 * time.Second))},
		ui.Chip{Key: "st-test", Label: "Test", Status: ui.StatusRunning, Meta: ui.Spans(ui.At(now.Add(-12*time.Second), ui.TimeElapsed)), Selected: true, Action: ui.EventAction("stage", "test")},
		ui.Chip{Key: "st-deploy", Label: "Deploy", Status: ui.StatusPending},
		ui.Chip{Key: "st-lint", Label: "Lint", Status: ui.StatusSkipped},
		ui.Chip{Key: "st-old", Label: "Old", Status: ui.StatusOff},
		ui.Chip{Key: "st-gate", Label: "Gate", Status: ui.StatusAttention},
		ui.Chip{Key: "st-e2e", Label: "E2E", Status: ui.StatusFailed},
	)
	progress := ui.Node{Key: "upload", Progress: &ui.Progress{Value: ui.Fraction(0.62), Label: "Uploading artifacts", Meta: ui.Plain("62 of 100 MB")}}
	spinner := ui.Node{Key: "waiting", Progress: &ui.Progress{Label: "Waiting for a runner"}}
	notice := ui.Node{Key: "auth", Notice: &ui.Notice{Tone: ui.ToneAttention, Title: "Sign in needed", Icon: "key-round",
		Body: ui.Plain("The demo backend wants a token (Form tab)."), Detail: "HTTP 401 from https://example.com/api",
		Actions: []ui.Button{ui.EventButton("auth-form", "Open the form", "goto-form").WithStyle(ui.ButtonAttention)}}}
	section := ui.Node{Key: "more", Section: &ui.Section{Title: "Nested", Meta: ui.Plain("a card that collapses"), Pill: ui.NewPill("2", ui.ToneNeutral),
		Card: true, Collapsible: true, Tone: ui.ToneAttention,
		Actions: []ui.Button{ui.CopyButton("more-copy", "Copy the thread id", d.open.Context.ThreadID).WithIcon("copy").AsIconOnly()},
		Children: []ui.Node{
			ui.NewEmpty("nothing", "Nothing here yet", ui.Plain("An empty state inside a section.")),
			{Key: "stale", Section: &ui.Section{Title: "Last known", Stale: true, Children: []ui.Node{
				ui.NewText("stale-text", ui.Plain("Dimmed: the backend is unreachable.")),
			}}},
		}}}
	empty := ui.Node{Key: "no-artifacts", Empty: &ui.Empty{Glyph: ui.IconGlyph("package", ui.ToneMuted), Title: "No artifacts",
		Body: ui.Plain("Builds that upload artifacts list them here."), Actions: []ui.Button{ui.EventButton("empty-build", "Start a build", "start-log")}}}
	bar := ui.Node{Key: "bar", Actions: &ui.Actions{Align: ui.AlignEnd, Buttons: []ui.Button{
		ui.EventButton("click", fmt.Sprintf("Click (%d)", d.clicks), "click").WithStyle(ui.ButtonAttention),
		ui.EventButton("pin", pin, "pin").WithStyle(ui.ButtonOutline).WithIcon("pin"),
		ui.CommandButton("greet", "Greet via command", "plugin.hello.greet", map[string]string{"name": "panel"}),
		ui.CommandButton("forget", "Forget the word", "plugin.hello.forget", nil).WithStyle(ui.ButtonDestructive),
		ui.URLButton("docs", "Docs", "https://github.com/alexwaumann/code-foundry").WithStyle(ui.ButtonLink),
		barMenuButton(),
	}}}
	return append(append([]ui.Node{text}, chartNodes(d.failed)...), small, md, pairs, list, chips, progress, spinner, notice, section, empty, bar)
}

func (d *demo) formNodes() []ui.Node {
	saved := "Nothing saved yet."
	if d.saved != nil {
		b, _ := json.Marshal(d.saved)
		saved = "Saved: " + string(b)
	}
	name := ui.TextField("f-name", "name", "Name")
	name.Input.Placeholder, name.Input.Pattern, name.Input.PatternMessage, name.Input.MaxLength = "Ada", `^[A-Za-z ]*$`, "Letters and spaces only", 40
	name.Required = true
	name.Description = ui.Plain("Who the greeting is for.")
	if v, ok := d.saved["name"].(string); ok {
		name.Input.Value = v
	}
	token := ui.SecretField("f-token", "token", "API token", "token")
	token.Description = ui.Plain("Stored in your Keychain by Code Foundry; the plugin reads it with secret/get.")
	_, token.Input.HasValue = d.saved["token"]
	project := ui.Field{Key: "f-project", Name: "project", Label: "Project", Select: &ui.Select{OptionsSource: ui.OptionsProjects, Placeholder: "Pick a project"},
		Change: ui.EventAction("project-changed", "")}
	env := ui.SelectField("f-env", "env", "Environment", ui.Opt("o-dev", "dev", "Development"), ui.Opt("o-prod", "prod", "Production"))
	env.Select.Style, env.Select.Value = ui.SelectList, []string{"dev"}
	env.Select.Options[1].Description = ui.Plain("Careful: real users.")
	tags := ui.SelectField("f-tags", "tags", "Tags", ui.Opt("o-a", "a", "Alpha"), ui.Opt("o-b", "b", "Beta"), ui.Opt("o-c", "c", "Gamma"))
	tags.Select.Multiple, tags.Select.Value = true, []string{"a"}
	due := ui.DateField("f-due", "due", "Due").WithPlaceholder("No due date").WithHint("Picked from a calendar; the value is an ISO date.")
	if v, ok := d.saved["due"].(string); ok {
		due.Input.Value = v
	}
	notify := ui.NewFieldset("f-notify", "Notify me",
		ui.ToggleField("f-notify-fail", "notifyFail", "When a build fails", true),
		ui.ToggleField("f-notify-done", "notifyDone", "When a build finishes", false),
	)
	notify.Fieldset.Hint = ui.Plain("A fieldset groups related inputs.")
	submit := ui.EventButton("f-save", "Save", "save").WithStyle(ui.ButtonAttention)
	reviewers := reviewersField(stringsOf(d.saved["reviewers"]), d.peopleQuery)
	form := ui.NewForm("settings", &submit, name, token, project, due, env, tags, reviewers, notify)
	form.Form.Secondary = []ui.Button{ui.EventButton("f-reset", "Reset", "reset")}
	form.Form.ResetToken = fmt.Sprint(len(d.saved))
	return []ui.Node{ui.NewText("form-intro", ui.Plain(saved)), form}
}

func (d *demo) logNodes() []ui.Node {
	state := "Idle. Start a build to stream its log."
	if d.running {
		state = fmt.Sprintf("Build %d running.", d.build)
	}
	start := ui.EventButton("log-start", "Start build", "start-log").WithStyle(ui.ButtonAttention)
	if d.running {
		start.Busy = true
	}
	return []ui.Node{
		ui.NewText("log-state", ui.Plain(state)),
		ui.NewActions("log-actions", start, ui.EventButton("log-clear", "Clear", "clear-log")),
		{Key: "build-log", Log: &ui.Log{Title: fmt.Sprintf("build %d", d.build), Rows: 12, Wrap: true}},
		{Key: "lint-log", Log: &ui.Log{Title: "lint", Rows: 6, Lines: []ui.LogLine{
			{Text: "checking 42 files"}, {Text: "warning: unused variable x", Tone: ui.ToneAttention}, {Text: "error: missing return", Tone: ui.ToneError},
		}}},
		{Key: "test-log", Log: &ui.Log{Title: "tests (ANSI)", Rows: 8, ANSI: true, Text: testLog}},
	}
}

// testLog is console output with SGR colours and a cursor escape the host drops: the
// coloured log (Log.ANSI).
const testLog = "\x1b[2K\x1b[1G\x1b[36m[INFO]\x1b[0m Running integration shards\n" +
	"\x1b[32m✓\x1b[0m api/auth        \x1b[1m142 passed\x1b[22m\n" +
	"\x1b[31m✗ store/project\x1b[0m  \x1b[1;31mTestCleanupKeepsDirty\x1b[0m\n" +
	"\x1b[2m    project_test.go:212: worktree removed while dirty\x1b[0m\n" +
	"\x1b[33;1mWARN\x1b[0m \x1b[3mslow test\x1b[23m: \x1b[4mTestSync\x1b[24m took 9.2s\n" +
	"\x1b[38;5;208m256-colour orange\x1b[0m, \x1b[38;2;80;120;255mtruecolor blue\x1b[0m, \x1b[97;41m bright on red \x1b[0m\n" +
	"\x1b[90m1 failed, 1 passed in 41.3s\x1b[0m\n"

// Act handles the demo's events.
func (d *demo) Act(ctx context.Context, act pluginsdk.SurfaceAct) error {
	switch act.Kind + ":" + act.Action {
	case "tab:tab":
		if act.Node == "" {
			d.prepare(ctx, act.Key)
		}
	case "click:send-hello":
		if err := d.own.sendHello(ctx, d.h); err != nil {
			return err
		}
		_ = d.h.ToastIn(act.Instance, pluginsdk.ToastSuccess, "Sent to the assistant")
		return nil
	case "click:ask-main":
		if err := askMain(ctx, d.h, act, d.open.Context.ThreadID); err != nil {
			return err
		}
		_ = d.h.ToastIn(act.Instance, pluginsdk.ToastSuccess, "Sent to the thread")
		return nil
	case "click:restart-shell":
		if err := d.own.restartShell(ctx, d.h); err != nil {
			return err
		}
		return d.render()
	}
	d.mu.Lock()
	switch act.Kind + ":" + act.Action {
	case "tab:tab":
		if act.Node == "runs-tabs" {
			d.runs.tab = act.Key
		} else {
			d.tab = act.Key
		}
	case "select:select":
		if err := d.runs.selectRun(act.Key); err != nil {
			d.mu.Unlock()
			return err
		}
	case "submit:runs-note":
		run, err := d.runs.saveNote(act.Values)
		if err != nil {
			d.mu.Unlock()
			return err
		}
		d.mu.Unlock()
		// The text is the title; the description says which run. An older host shows it as
		// info without the description, and "Note saved" still reads right alone.
		_ = d.h.ToastWith(pluginsdk.ToastParams{Instance: act.Instance, Level: pluginsdk.ToastSuccess, Text: "Note saved", Description: "On " + run})
		return d.render()
	case "check:check", "move:move", "add:add", "edit:edit":
		if err := d.todo.act(act); err != nil {
			d.mu.Unlock()
			return err
		}
	case "sort:sort":
		if err := d.builds.act(act); err != nil {
			d.mu.Unlock()
			return err
		}
	case "click:abort-build":
		d.mu.Unlock()
		_ = d.h.ToastIn(act.Instance, pluginsdk.ToastSuccess, "Build #"+act.Data+" aborted")
		return nil
	case "click:click", "click:refresh":
		d.clicks++
	case "click:reset-clicks":
		d.clicks = 0
	case "click:set-priority":
		d.priority = act.Data
	case "click:open-log":
		d.tab = "log"
	case "click:rerun-run":
		d.builds.queued[act.Data]++
		d.mu.Unlock()
		_ = d.h.ToastIn(act.Instance, pluginsdk.ToastSuccess, "Build #"+act.Data+" queued again")
		return d.render()
	case "click:goto-form":
		d.tab = "form"
	case "click:pin":
		d.pinned = !d.pinned
		var v any
		if d.pinned {
			v = true
		}
		_ = d.h.SetContext(pluginsdk.ContextParams{Key: "pinned", Value: v, ThreadID: d.open.Context.ThreadID})
	case "submit:save":
		if name, _ := act.Values["name"].(string); strings.TrimSpace(name) == "" {
			d.mu.Unlock()
			return errors.New("a name is required")
		}
		d.saved = act.Values
		d.mu.Unlock()
		_ = d.h.ToastIn(act.Instance, pluginsdk.ToastSuccess, "Saved")
		return d.render()
	case "click:reset":
		d.saved = nil
	case "submit:layout-filter":
		d.filter.query, _ = act.Values["q"].(string)
	case "click:layout-status":
		d.filter.status = act.Data
	case "click:layout-clear":
		d.filter = layoutFilter{resets: d.filter.resets + 1}
	case "change:layout-branch":
		d.filter.branches = stringsOf(act.Values["branch"])
	case "search:search-branches":
		d.filter.branchQuery = act.Query()
	case "search:search-people":
		d.peopleQuery = act.Query()
	case "click:layout-rerun":
		d.mu.Unlock()
		_ = d.h.ToastIn(act.Instance, pluginsdk.ToastSuccess, "Build #6 queued again")
		return nil
	case "click:stat-filter":
		d.failed = !d.failed
	case "click:open-build":
		d.mu.Unlock()
		_ = d.h.ToastIn(act.Instance, pluginsdk.ToastInfo, "Build #"+act.Data)
		return nil
	case "click:start-log":
		if !d.running {
			d.running, d.build, d.tab = true, d.build+1, "log"
			go d.stream(d.build)
		}
	case "click:clear-log":
		d.mu.Unlock()
		return d.render()
	case "change:project-changed", "click:stage", "click:open-run", "click:cancel-run":
		d.h.Log().Info("demo event", "kind", act.Kind, "action", act.Action, "data", act.Data, "value", fmt.Sprint(act.Value))
	default:
		d.mu.Unlock()
		return fmt.Errorf("the demo does not know %s %q", act.Kind, act.Action)
	}
	d.mu.Unlock()
	return d.render()
}

// stream appends a simulated build's output to the log tab, a line every 300 ms.
func (d *demo) stream(build int) {
	steps := []string{"fetching sources", "compiling 12 packages", "running 48 tests", "ok: 48 passed", "uploading artifacts", "done"}
	for i, s := range steps {
		select {
		case <-d.ctx.Done():
			return
		case <-time.After(300 * time.Millisecond):
		}
		if err := d.h.AppendLog(d.open.Instance, "build-log", fmt.Sprintf("[%d/%d] %s\n", i+1, len(steps), s)); err != nil {
			d.h.Log().Debug("append", "err", err.Error())
		}
	}
	d.mu.Lock()
	if d.build == build {
		d.running = false
	}
	d.mu.Unlock()
	_ = d.render()
}

// Visibility says whether anyone is looking; a plugin that polls pauses while hidden.
// The demo does not poll.
func (d *demo) Visibility(bool) {}

// Close ends the instance.
func (d *demo) Close(pluginsdk.CloseReason) {
	d.picks.closed(d)
	d.stop()
}

// pinned is the surface the demo's Pin button makes available on a thread.
type pinned struct{ h *pluginsdk.Host }

func newPinned(_ context.Context, h *pluginsdk.Host, open pluginsdk.SurfaceOpen) (pluginsdk.Surface, error) {
	p := &pinned{h: h}
	return p, h.UpdateView(open.Instance, ui.View{Nodes: []ui.Node{
		ui.NewText("pinned", ui.Spans(ui.T("Pinned to thread "), ui.T(open.Context.ThreadID).AsMono(), ui.T(" by the demo's Pin button."))),
	}})
}

func (*pinned) Act(context.Context, pluginsdk.SurfaceAct) error {
	return errors.New("nothing to do here")
}
func (*pinned) Visibility(bool)             {}
func (*pinned) Close(pluginsdk.CloseReason) {}

// checks lists a pull request's checks (the host's pr.checks); it is available where
// the thread's pull request has GitHub Actions checks.
type checks struct{}

func newChecks(_ context.Context, h *pluginsdk.Host, open pluginsdk.SurfaceOpen) (pluginsdk.Surface, error) {
	var pr struct {
		Repo   string `json:"repo"`
		Number int    `json:"number"`
	}
	_ = json.Unmarshal(open.Facts["pr"], &pr)
	header := &ui.Header{Title: fmt.Sprintf("Checks of %s#%d", pr.Repo, pr.Number)}
	loading := ui.View{Header: header, Nodes: []ui.Node{{Key: "loading", Progress: &ui.Progress{Label: "Reading the checks"}}}}
	if err := h.UpdateView(open.Instance, loading); err != nil {
		return nil, err
	}
	// surface/open is answered at once; the checks may take a GitHub round trip.
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		_ = h.UpdateView(open.Instance, checksView(ctx, h, header, open.Context, pr.Repo, pr.Number))
	}()
	return checks{}, nil
}

func checksView(ctx context.Context, h *pluginsdk.Host, header *ui.Header, uctx pluginsdk.UiContext, repo string, number int) ui.View {
	view := ui.View{Header: header}
	res, err := h.Invoke(ctx, "pr.checks", map[string]string{"repo-slug": repo, "number": fmt.Sprint(number)}, uctx)
	if err != nil {
		view.Nodes = []ui.Node{ui.NewNotice("err", ui.ToneError, "pr.checks failed", ui.Plain(err.Error()))}
		return view
	}
	var out struct {
		Checks []struct {
			Name, Workflow, Status, Conclusion, Provider, URL string
		} `json:"checks"`
	}
	_ = json.Unmarshal(res.JSON, &out)
	rows := []ui.Row{}
	for i, c := range out.Checks {
		if c.Provider != "github-actions" || len(rows) >= 50 {
			continue
		}
		st := ui.StatusRunning
		switch strings.ToLower(c.Conclusion) {
		case "success":
			st = ui.StatusOK
		case "failure", "timed_out", "startup_failure":
			st = ui.StatusFailed
		case "skipped", "neutral", "cancelled":
			st = ui.StatusSkipped
		}
		row := ui.Row{Key: fmt.Sprintf("c%d", i), Glyph: ui.StatusGlyph(st), Title: c.Name, TitleMeta: ui.Plain(c.Workflow)}
		if strings.HasPrefix(c.URL, "https://") {
			row.Action = ui.URLAction(c.URL)
		}
		rows = append(rows, row)
	}
	view.Nodes = []ui.Node{{Key: "checks", List: &ui.List{Rows: rows, EmptyText: "No GitHub Actions checks"}}}
	return view
}

func (checks) Act(context.Context, pluginsdk.SurfaceAct) error {
	return errors.New("nothing to do here")
}
func (checks) Visibility(bool)             {}
func (checks) Close(pluginsdk.CloseReason) {}

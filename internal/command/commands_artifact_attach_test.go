package command_test

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// What artifact.attach says a page misses, in the order of the checks, and the next step after
// that many warnings.
func TestPageWarnings(t *testing.T) {
	const good = `<link rel="stylesheet" href="/cf/v1/theme.css"><script>parent.postMessage({type: "cf:resize", height: document.body.scrollHeight}, "*")</script>`
	for _, tt := range []struct {
		name, contents string
		wantWarn       []string
	}{
		{name: "the theme and the resize message", contents: good},
		{name: "a page without the stylesheet or the resize message: a mockup may paint itself",
			contents: "<h1 style=\"color: #333\">hi</h1>",
			wantWarn: []string{command.WarnNoResize}},
		{name: "the theme's variables without the stylesheet",
			contents: `<style>body { color: var(--cf-text) }</style><script src="/cf/v1/bridge.js"></script>`,
			wantWarn: []string{command.WarnNoThemeCSS}},
		{name: "a bridge page without the stylesheet",
			contents: `<script src="/cf/v1/bridge.js"></script><script type="module">await cf.ready</script>`,
			wantWarn: []string{command.WarnNoThemeCSS}},
		{name: "a mockup with its own styles, sized by the bridge",
			contents: `<style>body { background: #fdf6ec; color: #2b2118 }</style><script src="/cf/v1/bridge.js"></script>` +
				`<script src="/cf/v1/jsx.js"></script><script type="text/tsx">import { createRoot } from "react-dom/client"; import { Flame } from "@cf/icons"</script>`},
		{name: "a React page with @cf/ui",
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><link rel="stylesheet" href="/cf/v1/ui.css"><script src="/cf/v1/bridge.js"></script>` +
				`<script src="/cf/v1/jsx.js"></script><script type="text/tsx">import { Button } from "@cf/ui"; await cf.ready</script>`},
		{name: "@cf/ui without the stylesheets",
			contents: `<script src="/cf/v1/bridge.js"></script><script src="/cf/v1/jsx.js"></script><script type="text/tsx">import { Button } from "@cf/ui"</script>`,
			wantWarn: []string{command.WarnNoThemeCSS, command.WarnNoUICSS}},
		{name: "TSX without the loader",
			contents: good + `<script type="text/babel">const App = () => <div/></script>`,
			wantWarn: []string{command.WarnNoJSXLoader}},
		{name: "a module importing react without the loader",
			contents: good + `<script type="module">import { useState } from 'react'</script>`,
			wantWarn: []string{command.WarnNoJSXLoader}},
		{name: "a module with its own import map",
			contents: good + `<script type="importmap">{"imports": {"react": "/cf/v1/react.js"}}</script><script type="module">import { useState } from "react"</script>`},
		{name: "React from a CDN",
			contents: good + `<script src="https://unpkg.com/@babel/standalone/babel.min.js"></script>`,
			wantWarn: []string{command.WarnCDN}},
		{name: "React from a CDN in a self-contained page, which has no /cf/",
			contents: "<!-- cf:artifact v1 -->" + good + `<script src="https://unpkg.com/@babel/standalone/babel.min.js"></script>`},
		{name: "a page that does not ask for its height",
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><p>hi</p>`,
			wantWarn: []string{command.WarnNoResize}},
		{name: "a bridge page sizes itself",
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script><script type="module">await cf.ready</script>`},
		{name: "a page that calls cf.run without the bridge",
			contents: good + `<script>cf.run("plugin.notes.add")</script>`,
			wantWarn: []string{command.WarnNoBridge}},
		{name: "cf.* without the bridge: only the bridge warning (it sizes the card too)",
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script>cf.storage("board")</script>`,
			wantWarn: []string{command.WarnNoBridge}},
		{name: "cf.watch without the bridge",
			contents: good + `<script>cf.watch("pr.list", {}, draw)</script>`,
			wantWarn: []string{command.WarnNoBridge}},
		{name: "a self-contained page has cf.watch by itself",
			contents: "<!-- cf:artifact v1 -->" + good + `<script>cf.watch("pr.list", {}, draw)</script>`},
		{name: "a self-contained page has no cf.run",
			contents: "<!-- cf:artifact v1 -->" + good + `<script>cf.watch("pr.list", {}, draw); cf.run("plugin.notes.add")</script>`,
			wantWarn: []string{command.WarnSelfContainedCalls}},
		{name: "a self-contained page with the theme, React and @cf/ui, as it has them",
			contents: "<!-- cf:artifact v1 -->" + `<link rel="stylesheet" href="cf-sdk://v1/ui.css"><style>p { color: var(--cf-text) }</style><div id="app" class="min-h-[420px]"></div>` +
				`<script type="module">import { createRoot } from "react-dom/client"; import { Button } from "@cf/ui"; cfView.watch("thread.list", {}, draw)</script>`},
		{name: "a self-contained page with nothing of the app",
			contents: "<!-- cf:artifact v1 -->" + `<p>hi</p>`},
		{name: "@cf/ui without its stylesheet in a self-contained page",
			contents: "<!-- cf:artifact v1 -->" + `<script type="module">import { Button } from "@cf/ui"</script>`,
			wantWarn: []string{command.WarnSelfContainedUICSS}},
		{name: "TSX in a self-contained page, which has no loader",
			contents: "<!-- cf:artifact v1 -->" + `<script type="text/tsx">const App = () => <div/></script>`,
			wantWarn: []string{command.WarnSelfContainedTSX}},
		{name: "the bridge's script in a self-contained page",
			contents: "<!-- cf:artifact v1 -->" + `<script src="/cf/v1/bridge.js"></script><script>cf.ready.then(draw)</script>`,
			wantWarn: []string{command.WarnSelfContainedCalls}},
		{name: "setInterval in a page that calls cf.run",
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script>` + `<script>async function load() { await cf.run("plugin.notes.add") } setInterval(load, 5000)</script>`,
			wantWarn: []string{command.WarnPolling}},
		{name: "a setTimeout that re-runs cf.run",
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script>` + `<script>function tick() { setTimeout(async () => { draw(await cf.run("plugin.notes.add", {thread: "s-1"})); tick() }, 3000) }</script>`,
			wantWarn: []string{command.WarnPolling}},
		{name: "a setTimeout for a flash message is fine",
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script>` + `<script>btn.onclick = () => cf.invoke("memory.add", {text}).then(() => { msg.hidden = false; setTimeout(() => { msg.hidden = true }, 2000) })</script>`},
		{name: "setInterval without cf.run (a clock) is fine",
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script>` + `<script>cf.watch("thread.list", {}, draw); setInterval(() => { clock.textContent = new Date() }, 1000)</script>`},
		{name: "confirm() before a merge",
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script>` + `<script>btn.onclick = () => { if (!window.confirm("Merge?")) return; cf.run("plugin.example.remove", args) }; other.onclick = () => confirm("x")</script>`,
			wantWarn: []string{command.WarnConfirm}},
		{name: "a removed call",
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script><script>cf.on("gh", draw)</script>`,
			wantWarn: []string{fmt.Sprintf(command.WarnRemovedCalls, "cf.on (cf.watch(name, args, fn) follows a resource)")}},
		{name: "the address of the script from before",
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/bridge.js"></script><script>cf.read("pr.list").then(draw)</script>`,
			wantWarn: []string{command.WarnEarlierBridge}},
		{name: "the addresses from before there was a version, which work",
			contents: `<link rel="stylesheet" href="/cf/theme.css"><link rel="stylesheet" href="/cf/ui.css"><script src="/cf/v1/bridge.js"></script>` +
				`<script src="/cf/tailwind.js"></script><script src="/cf/jsx.js"></script><script type="text/tsx">import { Button } from "@cf/ui"; b = <i className="min-h-[420px]"/></script>`,
			wantWarn: []string{fmt.Sprintf(command.WarnUnversioned, "/cf/jsx.js, /cf/tailwind.js, /cf/theme.css, /cf/ui.css")}},
		{name: "the address of a script that this Code Foundry does not have",
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v2/bridge.js"></script><script>cf.read("pr.list").then(draw)</script>`,
			wantWarn: []string{command.WarnNoBridge, fmt.Sprintf(command.WarnUnsupportedBridge, "/cf/v2/bridge.js")}},
		{name: "a self-contained page from before, with two removed calls",
			contents: "<!-- cf:artifact -->" + good + `<script>cfView.on("gh", draw); cfView.permissions.request({})</script>`,
			wantWarn: []string{command.WarnEarlierArtifact, fmt.Sprintf(command.WarnRemovedCalls,
				"cfView.on (cfView.watch(name, args, fn) follows a resource), cfView.permissions (a trusted page may use everything, so ask for nothing; cfView.workInBackground() keeps it working behind another tab)")}},
		{name: "calls that went before 1.0",
			contents: "<!-- cf:artifact v1 -->" + good + `<script>cfView.open("thread"); cfView.credentials?.connect("key", origin)</script>`,
			wantWarn: []string{fmt.Sprintf(command.WarnRemovedCalls,
				`cfView.open (cfView.invoke("thread.open", { thread }) opens a thread, and cfView.invoke("terminal.new", { thread }) a terminal), credentials.connect (credentials.configure(key, { origin }) sets up both)`)}},
		{name: "cf.onTheme is another call",
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script>` + `<script>cf.onTheme(draw)</script>`},
		{name: "a method called confirm is not window.confirm",
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script>` + `<script>dialog.confirm(); const requestConfirm = 1; cf.watch("pr.list", {}, draw)</script>`},
		{name: "yes in cf.run's args",
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script>` + `<script>btn.onclick = () => cf.run("plugin.example.remove", { id: t.id, yes: true })</script>`,
			wantWarn: []string{command.WarnReservedArg}},
		{name: "force in cf.run's args, quoted",
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script>` + `<script>btn.onclick = () => cf.run("plugin.example.cleanup", {"force": true})</script>`,
			wantWarn: []string{command.WarnReservedArg}},
		{name: "an arg named like yes is fine",
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script>` + `<script>btn.onclick = () => cf.invoke("memory.add", { text: "yes: do it" })</script>`},
	} {
		t.Run(tt.name, func(t *testing.T) {
			files := &commandtest.Files{Files: []string{"/wt/docs/page.html"}, Contents: map[string]string{"/wt/docs/page.html": tt.contents}}
			reg, _ := panelRegistryWith(t, &commandtest.Thread{Current: richThread()}, panelDeps{files: files})
			res, err := reg.Invoke(context.Background(), command.Context{ActiveThreadID: "s-aaaaaaaaaaa1"}, "artifact.attach", map[string]string{"path": "/wt/docs/page.html"})
			if err != nil {
				t.Fatal(err)
			}
			if _, next, _ := strings.Cut(res.Message, "\n"); next != command.NextCheckLine("/wt/docs/page.html", len(tt.wantWarn)) {
				t.Errorf("message = %q, want the next step after %d warnings", res.Message, len(tt.wantWarn))
			}
			if out := res.JSON.(pageapi.ArtifactAttached); !slices.Equal(out.Warnings, tt.wantWarn) || !slices.Equal(res.Warnings, tt.wantWarn) {
				t.Errorf("warnings = %q (result %q), want %q", out.Warnings, res.Warnings, tt.wantWarn)
			}
		})
	}
}

// artifact.attach on the caller's thread, or --thread: what the threads are asked, and what the
// caller is told of the card.
func TestArtifactAttach(t *testing.T) {
	const page, bridged = "/wt/docs/page.html", `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script>`
	inThread := command.Context{ActiveThreadID: "s-aaaaaaaaaaa1"}
	tests := []struct {
		name     string
		ctx      command.Context
		args     map[string]string
		thread   *commandtest.Thread // nil: one with nothing in it
		want     command.AttachArtifactParams
		wantMsg  string
		wantWarn []string
		argErr   string
	}{
		{name: "a page", ctx: inThread, args: map[string]string{"path": page},
			want:    command.AttachArtifactParams{Files: []string{page}},
			wantMsg: "attached /wt/docs/page.html to thread Usage week: artifact a-1\n" + command.NextCheckLine(page, 0)},
		{name: "a document with its texts", ctx: inThread, args: map[string]string{"path": "/wt/plan.md", "title": "Plan", "description": "For June", "icon": "document"},
			want:    command.AttachArtifactParams{Files: []string{"/wt/plan.md"}, Title: "Plan", Description: "For June", Icon: "document"},
			wantMsg: "attached /wt/plan.md to thread Usage week: artifact a-1"},
		{name: "images, in place of an artifact's", ctx: inThread, args: map[string]string{"path": "/wt/a.png\n/wt/b.png", "artifact": "a-000000000001"},
			want:    command.AttachArtifactParams{Files: []string{"/wt/a.png", "/wt/b.png"}, ArtifactID: "a-000000000001"},
			wantMsg: "attached /wt/a.png, /wt/b.png to thread Usage week: artifact a-1"},
		{name: "a card that is in view", ctx: inThread, args: map[string]string{"path": page}, thread: &commandtest.Thread{CardShown: true},
			want: command.AttachArtifactParams{Files: []string{page}},
			wantMsg: "updated the card that thread Usage week has of artifact a-1 (/wt/docs/page.html): it opens the artifact as it is now, so an edit needs no other card\n" +
				command.NextCheckLine(page, 0)},
		{name: "again", ctx: inThread, args: map[string]string{"path": page, "again": "true"}, thread: &commandtest.Thread{CardShown: true, CardEarlier: "html-0"},
			want:    command.AttachArtifactParams{Files: []string{page}, Again: true},
			wantMsg: "attached /wt/docs/page.html to thread Usage week: artifact a-1\n" + command.NextCheckLine(page, 0)},
		{name: "attached before", ctx: inThread, args: map[string]string{"path": page}, thread: &commandtest.Thread{CardEarlier: "html-0"},
			want:     command.AttachArtifactParams{Files: []string{page}},
			wantMsg:  "attached /wt/docs/page.html to thread Usage week: artifact a-1\n" + command.NextCheckLine(page, 0),
			wantWarn: []string{fmt.Sprintf(command.WarnShownBefore, "html-0")}},
		{name: "somebody took it off the thread", ctx: inThread, args: map[string]string{"path": "/wt/plan.md"}, thread: &commandtest.Thread{TakenOff: true},
			want:    command.AttachArtifactParams{Files: []string{"/wt/plan.md"}},
			wantMsg: "attached /wt/plan.md to thread Usage week: artifact a-1", wantWarn: []string{command.WarnNotLinked}},
		{name: "the CLI outside a thread", args: map[string]string{"path": page}, argErr: "thread"},
		{name: "another kind of file", ctx: inThread, args: map[string]string{"path": "/wt/main.go"}, argErr: "path"},
		{name: "a page among images", ctx: inThread, args: map[string]string{"path": "/wt/a.png\n" + page}, argErr: "path"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			th := tt.thread
			if th == nil {
				th = &commandtest.Thread{}
			}
			th.Current = richThread()
			th.Current.Name = "Usage week"
			files := &commandtest.Files{Files: []string{page}, Contents: map[string]string{page: bridged}}
			reg, emit := panelRegistryWith(t, th, panelDeps{files: files})
			res, err := reg.Invoke(context.Background(), tt.ctx, "artifact.attach", tt.args)
			openedNothing(t, reg, emit)
			if checkItemErr(t, err, 0, tt.argErr) {
				if len(th.Attached) != 0 {
					t.Errorf("attached %+v all the same", th.Attached)
				}
				return
			}
			tt.want.ThreadID = "s-aaaaaaaaaaa1"
			if len(th.Attached) != 1 || !reflect.DeepEqual(th.Attached[0], tt.want) {
				t.Errorf("attached %+v, want %+v", th.Attached, tt.want)
			}
			if res.Message != tt.wantMsg {
				t.Errorf("message = %q, want %q", res.Message, tt.wantMsg)
			}
			out := res.JSON.(pageapi.ArtifactAttached)
			if out.ItemID != "html-1" || out.ThreadID != tt.want.ThreadID || out.Artifact.ID != "a-1" || out.Reused != (th.CardShown && !tt.want.Again) || !slices.Equal(out.Warnings, tt.wantWarn) {
				t.Errorf("JSON = %+v", out)
			}
		})
	}
	// In the app with no thread selected it is not available (When: hasThreadOrCLI).
	reg, _ := panelRegistry(t, &commandtest.Thread{})
	if _, err := reg.Invoke(context.Background(), command.Context{Window: true, ActiveView: "projects"}, "artifact.attach", map[string]string{"path": page}); !errors.Is(err, command.ErrNotApplicable) {
		t.Errorf("in the app outside a thread: err = %v, want ErrNotApplicable", err)
	}
}

// A new self-contained page is refused before anything is shown, with what to write instead. One
// from before is shown, and an ordinary page never asks which it is.
func TestNewSelfContainedPageRefused(t *testing.T) {
	const self = "<!-- cf:artifact v1 --><p>hi</p>"
	for _, verb := range []string{"artifact.attach", "page.open"} {
		for _, tt := range []struct {
			name, contents string
			takes          bool
			err            error
			refused        bool
		}{
			{"new", self, false, nil, true},
			{"new, without the version", "<!-- cf:artifact --><p>hi</p>", false, nil, true},
			{"from before", self, true, nil, false},
			{"a path that the page store refuses is the verb's to judge", self, false, errors.New("no page"), false},
			{"an ordinary page", "<p>hi</p>", false, nil, false},
		} {
			t.Run(verb+", "+tt.name, func(t *testing.T) {
				th := &commandtest.Thread{Current: richThread()}
				files := &commandtest.Files{Files: []string{"/wt/docs/page.html"}, Contents: map[string]string{"/wt/docs/page.html": tt.contents}}
				var asked []string
				reg, _ := panelRegistryWith(t, th, panelDeps{windows: 1, files: files, takesSelfContained: func(_ context.Context, path string) (bool, error) {
					asked = append(asked, path)
					return tt.takes, tt.err
				}})
				_, err := reg.Invoke(context.Background(), command.Context{ActiveThreadID: "s-aaaaaaaaaaa1"}, verb, map[string]string{"path": "/wt/docs/page.html"})
				if want := strings.HasPrefix(tt.contents, "<!--"); len(asked) > 0 != want || want && asked[0] != "/wt/docs/page.html" {
					t.Errorf("asked of %q", asked)
				}
				if !tt.refused {
					if err != nil {
						t.Fatal(err)
					}
					return
				}
				var arg *command.ArgError
				if !errors.As(err, &arg) || arg.Arg != "path" {
					t.Fatalf("err = %v, want a refusal of the path", err)
				}
				for _, says := range []string{"no new self-contained pages", "/cf/v1/bridge.js", "/cf/v1/theme.css", "/cf/v1/ui.css", "/cf/v1/jsx.js"} {
					if !strings.Contains(err.Error(), says) {
						t.Errorf("%q does not say %s", err, says)
					}
				}
				if len(th.Attached) > 0 {
					t.Error("attached all the same")
				}
				if ops := layoutOf(t, reg).Ops(); len(ops) != 0 {
					t.Errorf("a tab opened: %v", ops)
				}
			})
		}
	}
}

func TestThreadVisualAdd(t *testing.T) {
	th := &commandtest.Thread{}
	reg, emit := panelRegistry(t, th)
	const html = "<details><summary>Steps</summary>1</details>"
	ctx := command.Context{ActiveThreadID: "s-aaaaaaaaaaa1"}
	res, err := reg.Invoke(context.Background(), ctx, "thread.visual.add", map[string]string{"html": html, "title": "Plan"})
	if err != nil {
		t.Fatal(err)
	}
	if want := [][3]string{{ctx.ActiveThreadID, html, "Plan"}}; !slices.Equal(th.Visuals, want) || !strings.Contains(res.Message, "html-1") {
		t.Fatalf("visuals %v, response %+v", th.Visuals, res)
	}
	sameIntents(t, emit.Intents(), nil)
}

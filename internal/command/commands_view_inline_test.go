package command_test

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

// view.inline: ShowHtml on the caller's thread (or --thread), "shown <path> in thread
// <name>"; --panel also opens the File tab in the thread's panel.
func TestViewInline(t *testing.T) {
	inThread := command.Context{ActiveThreadID: "s-aaaaaaaaaaa1"}
	named := richThread()
	named.Name = "Usage week"
	good := `<link rel="stylesheet" href="/cf/v1/theme.css"><script>parent.postMessage({type: "cf:resize", height: document.body.scrollHeight}, "*")</script>`
	tests := []struct {
		name      string
		uctx      command.Context
		args      map[string]string
		contents  string // the page's ("" for good)
		shown     bool   // the page's card is still live (commandtest.Thread.PageShown)
		earlier   string // an older card of the page (commandtest.Thread.PageEarlier)
		windows   int
		wantReq   *v1.ShowThreadHtmlRequest
		wantMsg   string
		wantPanel bool
		wantWarn  []string
		code      connect.Code
		argErr    string
	}{
		{name: "a page without the stylesheet or the resize message: a mockup may paint itself", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: "<h1 style=\"color: #333\">hi</h1>",
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{command.WarnNoResize}},
		{name: "the theme's variables without the stylesheet", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: `<style>body { color: var(--cf-text) }</style><script src="/cf/v1/bridge.js"></script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{command.WarnNoThemeCSS}},
		{name: "a bridge page without the stylesheet", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: `<script src="/cf/v1/bridge.js"></script><script type="module">await cf.ready</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{command.WarnNoThemeCSS}},
		{name: "a mockup with its own styles, sized by the bridge", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: `<style>body { background: #fdf6ec; color: #2b2118 }</style><script src="/cf/v1/bridge.js"></script>` +
				`<script src="/cf/v1/jsx.js"></script><script type="text/tsx">import { createRoot } from "react-dom/client"; import { Flame } from "@cf/icons"</script>`,
			wantReq: &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg: "shown docs/page.html in thread Usage week"},
		{name: "a React page with @cf/ui", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><link rel="stylesheet" href="/cf/v1/ui.css"><script src="/cf/v1/bridge.js"></script>` +
				`<script src="/cf/v1/jsx.js"></script><script type="text/tsx">import { Button } from "@cf/ui"; await cf.ready</script>`,
			wantReq: &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg: "shown docs/page.html in thread Usage week"},
		{name: "@cf/ui without the stylesheets", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: `<script src="/cf/v1/bridge.js"></script><script src="/cf/v1/jsx.js"></script><script type="text/tsx">import { Button } from "@cf/ui"</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{command.WarnNoThemeCSS, command.WarnNoUICSS}},
		{name: "TSX without the loader", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: good + `<script type="text/babel">const App = () => <div/></script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{command.WarnNoJSXLoader}},
		{name: "a module importing react without the loader", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: good + `<script type="module">import { useState } from 'react'</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{command.WarnNoJSXLoader}},
		{name: "a module with its own import map", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: good + `<script type="importmap">{"imports": {"react": "/cf/v1/react.js"}}</script><script type="module">import { useState } from "react"</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week"},
		{name: "React from a CDN", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: good + `<script src="https://unpkg.com/@babel/standalone/babel.min.js"></script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{command.WarnCDN}},
		{name: "React from a CDN in a self-contained page, which has no /cf/", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: "<!-- cf:artifact v1 -->" + good + `<script src="https://unpkg.com/@babel/standalone/babel.min.js"></script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week"},
		{name: "a page that does not ask for its height", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><p>hi</p>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{command.WarnNoResize}},
		{name: "a bridge page sizes itself", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script><script type="module">await cf.ready</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week"},
		{name: "a page that calls cf.run without the bridge", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: good + `<script>cf.run("space.list")</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{command.WarnNoBridge}},
		{name: "cf.* without the bridge: only the bridge warning (it sizes the card too)", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script>cf.storage("board")</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{command.WarnNoBridge}},
		{name: "cf.watch without the bridge", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: good + `<script>cf.watch("pr.dashboard", {}, draw)</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{command.WarnNoBridge}},
		{name: "a self-contained page has cf.watch by itself", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: "<!-- cf:artifact v1 -->" + good + `<script>cf.watch("pr.dashboard", {}, draw)</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week"},
		{name: "a self-contained page has no cf.run", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: "<!-- cf:artifact v1 -->" + good + `<script>cf.watch("pr.dashboard", {}, draw); cf.run("space.list")</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{command.WarnSelfContainedCalls}},
		{name: "a self-contained page with the theme, React and @cf/ui, as it has them", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: "<!-- cf:artifact v1 -->" + `<link rel="stylesheet" href="cf-sdk://v1/ui.css"><style>p { color: var(--cf-text) }</style><div id="app" class="min-h-[420px]"></div>` +
				`<script type="module">import { createRoot } from "react-dom/client"; import { Button } from "@cf/ui"; cfView.watch("thread.list", {}, draw)</script>`,
			wantReq: &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg: "shown docs/page.html in thread Usage week"},
		{name: "a self-contained page with nothing of the app", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: "<!-- cf:artifact v1 -->" + `<p>hi</p>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week"},
		{name: "@cf/ui without its stylesheet in a self-contained page", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: "<!-- cf:artifact v1 -->" + `<script type="module">import { Button } from "@cf/ui"</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{command.WarnSelfContainedUICSS}},
		{name: "TSX in a self-contained page, which has no loader", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: "<!-- cf:artifact v1 -->" + `<script type="text/tsx">const App = () => <div/></script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{command.WarnSelfContainedTSX}},
		{name: "the bridge's script in a self-contained page", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: "<!-- cf:artifact v1 -->" + `<script src="/cf/v1/bridge.js"></script><script>cf.ready.then(draw)</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{command.WarnSelfContainedCalls}},
		{name: "setInterval in a page that calls cf.run", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script>` + `<script>async function load() { await cf.run("space.list") } setInterval(load, 5000)</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{command.WarnPolling}},
		{name: "a setTimeout that re-runs cf.run", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script>` + `<script>function tick() { setTimeout(async () => { draw(await cf.run("tab.list", {number: 4})); tick() }, 3000) }</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{command.WarnPolling}},
		{name: "a setTimeout for a flash message is fine", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script>` + `<script>btn.onclick = () => cf.run("thread.snooze", {id}).then(() => { msg.hidden = false; setTimeout(() => { msg.hidden = true }, 2000) })</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week"},
		{name: "setInterval without cf.run (a clock) is fine", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script>` + `<script>cf.watch("thread.list", {}, draw); setInterval(() => { clock.textContent = new Date() }, 1000)</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week"},
		{name: "confirm() before a merge", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script>` + `<script>btn.onclick = () => { if (!window.confirm("Merge?")) return; cf.run("project.remove", args) }; other.onclick = () => confirm("x")</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{command.WarnConfirm}},
		{name: "a removed call", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script><script>cf.on("gh", draw)</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{fmt.Sprintf(command.WarnRemovedCalls, "cf.on (cf.watch(name, args, fn) follows a resource)")}},
		{name: "the address of the script from before", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/bridge.js"></script><script>cf.read("pr.dashboard").then(draw)</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{command.WarnEarlierBridge}},
		{name: "the addresses from before there was a version, which work", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: `<link rel="stylesheet" href="/cf/theme.css"><link rel="stylesheet" href="/cf/ui.css"><script src="/cf/v1/bridge.js"></script>` +
				`<script src="/cf/tailwind.js"></script><script src="/cf/jsx.js"></script><script type="text/tsx">import { Button } from "@cf/ui"; b = <i className="min-h-[420px]"/></script>`,
			wantReq: &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg: "shown docs/page.html in thread Usage week", wantWarn: []string{fmt.Sprintf(command.WarnUnversioned, "/cf/jsx.js, /cf/tailwind.js, /cf/theme.css, /cf/ui.css")}},
		{name: "the address of a script that this Code Foundry does not have", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v2/bridge.js"></script><script>cf.read("pr.dashboard").then(draw)</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{command.WarnNoBridge, fmt.Sprintf(command.WarnUnsupportedBridge, "/cf/v2/bridge.js")}},
		{name: "a self-contained page from before, with two removed calls", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: "<!-- cf:artifact -->" + good + `<script>cfView.on("gh", draw); cfView.permissions.request({})</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{command.WarnEarlierArtifact, fmt.Sprintf(command.WarnRemovedCalls,
				"cfView.on (cfView.watch(name, args, fn) follows a resource), cfView.permissions (a trusted page may use everything, so ask for nothing; cfView.workInBackground() keeps it working behind another tab)")}},
		{name: "calls that went before 1.0", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: "<!-- cf:artifact v1 -->" + good + `<script>cfView.open("thread"); cfView.credentials?.connect("key", origin)</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{fmt.Sprintf(command.WarnRemovedCalls,
				`cfView.open (cfView.invoke("thread.open", { id }) opens a thread, and cfView.invoke("terminal.new", { thread }) a terminal), credentials.connect (credentials.configure(key, { origin }) sets up both)`)}},
		{name: "cf.onTheme is another call", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script>` + `<script>cf.onTheme(draw)</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week"},
		{name: "a method called confirm is not window.confirm", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script>` + `<script>dialog.confirm(); const requestConfirm = 1; cf.watch("pr.dashboard", {}, draw)</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week"},
		{name: "yes in cf.run's args", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script>` + `<script>btn.onclick = () => cf.run("project.remove", { id: t.id, yes: true })</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{command.WarnReservedArg}},
		{name: "force in cf.run's args, quoted", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script>` + `<script>btn.onclick = () => cf.run("project.cleanup", {"force": true})</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{command.WarnReservedArg}},
		{name: "an arg named like yes is fine", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			contents: `<link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script>` + `<script>btn.onclick = () => cf.run("thread.new", { prompt: "yes: do it", "new-worktree": true })</script>`,
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week"},
		{name: "a page still live: no second card", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1, shown: true,
			wantReq: &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg: "updated the page already shown in thread Usage week (docs/page.html): its link opens the latest file and no new link was added; run view.inline only for a new file"},
		{name: "--again: a second card", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html", "again": "true"}, windows: 1, shown: true,
			wantReq: &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html", Again: true},
			wantMsg: "shown docs/page.html in thread Usage week"},
		{name: "--panel on a page shown before: the panel only", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html", "panel": "true"}, windows: 1, shown: true,
			wantReq: &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html", Panel: true},
			wantMsg: "opened docs/page.html in tab t-n1 beside thread Usage week; the thread already has a link to it", wantPanel: true},
		{name: "shown in an earlier turn: a card, and a warning", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1, earlier: "html-0",
			wantReq: &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg: "shown docs/page.html in thread Usage week", wantWarn: []string{fmt.Sprintf(command.WarnShownBefore, "html-0")}},
		{name: "shown in an earlier turn, with a mistake in the file", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1, earlier: "html-0",
			contents: "<p>hi</p>",
			wantReq:  &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg:  "shown docs/page.html in thread Usage week", wantWarn: []string{command.WarnNoResize, fmt.Sprintf(command.WarnShownBefore, "html-0")}},
		{name: "--again: a second card on purpose, no warning", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html", "again": "true"}, windows: 1, earlier: "html-0",
			wantReq: &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html", Again: true},
			wantMsg: "shown docs/page.html in thread Usage week"},
		{name: "--panel on a page shown before, no window", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html", "panel": "true"}, windows: 0, shown: true,
			wantReq: &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html", Panel: true},
			wantMsg: "opened docs/page.html in tab t-n1 beside thread Usage week; the thread already has a link to it; no app window is open", wantPanel: true},
		{name: "the CLI outside a thread", uctx: command.Context{}, args: map[string]string{"path": "/wt/docs/page.html"}, argErr: "thread"},
		{name: "the caller's thread", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html"}, windows: 1,
			wantReq: &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html"},
			wantMsg: "shown docs/page.html in thread Usage week"},
		{name: "a title", uctx: inThread, args: map[string]string{"path": "/home/a/x.htm", "title": "Chart"}, windows: 1,
			wantReq: &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/home/a/x.htm", Title: "Chart"},
			wantMsg: "shown /home/a/x.htm in thread Usage week"},
		{name: "--panel opens the File tab too", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html", "panel": "true"}, windows: 1,
			wantReq: &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html", Panel: true},
			wantMsg: "shown docs/page.html in thread Usage week and in tab t-n1 beside it", wantPanel: true},
		{name: "--panel with no window", uctx: inThread, args: map[string]string{"path": "/wt/docs/page.html", "panel": "true"}, windows: 0,
			wantReq: &v1.ShowThreadHtmlRequest{ThreadId: "s-aaaaaaaaaaa1", Path: "/wt/docs/page.html", Panel: true},
			wantMsg: "shown docs/page.html in thread Usage week and in tab t-n1 beside it; no app window is open", wantPanel: true},
		{name: "not html", uctx: inThread, args: map[string]string{"path": "/wt/main.go"}, code: connect.CodeInvalidArgument},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			th := &commandtest.Thread{Current: named, PageShown: tt.shown, PageEarlier: tt.earlier}
			contents := tt.contents
			if contents == "" {
				contents = good
			}
			files := &commandtest.Files{Files: []string{"/wt/docs/page.html", "/home/a/x.htm"}, Contents: map[string]string{"/wt/docs/page.html": contents, "/home/a/x.htm": contents}}
			reg, emit := panelRegistryWith(t, th, panelDeps{windows: tt.windows, files: files})
			res, err := reg.Invoke(context.Background(), tt.uctx, "view.inline", tt.args)
			if checkItemErr(t, err, tt.code, tt.argErr) {
				sameIntents(t, emit.Intents(), nil)
				return
			}
			var got *v1.ShowThreadHtmlRequest
			for _, m := range th.Requests() {
				if r, ok := m.(*v1.ShowThreadHtmlRequest); ok {
					got = r
				}
			}
			if got.String() != tt.wantReq.String() {
				t.Errorf("ShowHtml request = %v, want %v", got, tt.wantReq)
			}
			// The next step counts what is wrong with the file, not that it was shown before.
			checks := tt.wantWarn
			if tt.earlier != "" && len(checks) > 0 {
				checks = checks[:len(checks)-1]
			}
			if msg, next, _ := strings.Cut(res.Message, "\n"); msg != tt.wantMsg || next != command.NextCheckLine(tt.args["path"], len(checks)) {
				t.Errorf("message = %q, want %q and the next step after %d warnings", res.Message, tt.wantMsg, len(checks))
			}
			out, ok := res.JSON.(command.InlineResult)
			if !ok || out.Item != "html-1" || out.Thread != "s-aaaaaaaaaaa1" || (out.Panel != nil) != tt.wantPanel || out.Reused != (tt.shown && tt.args["again"] == "") {
				t.Errorf("JSON = %+v", res.JSON)
			}
			if !slices.Equal(out.Warnings, tt.wantWarn) || !slices.Equal(res.Warnings, tt.wantWarn) {
				t.Errorf("warnings = %q (result %q), want %q", out.Warnings, res.Warnings, tt.wantWarn)
			}
			sameIntents(t, emit.Intents(), nil)
			if tt.wantPanel {
				openedTab(t, reg, emit, command.Result{JSON: *out.Panel}, "s-aaaaaaaaaaa1", map[string]string{"path": "/wt/docs/page.html", "project": "r1", "base": "/wt"})
			} else if ops := layoutOf(t, reg).Ops(); len(ops) != 0 {
				t.Errorf("ops = %v, want no tab", ops)
			}
		})
	}
	// In the app with no thread selected it is not available (When: hasThreadOrCLI).
	reg, _ := panelRegistry(t, &commandtest.Thread{})
	if _, err := reg.Invoke(context.Background(), command.Context{Window: true, ActiveView: "projects"}, "view.inline", map[string]string{"path": "/wt/a.html"}); !errors.Is(err, command.ErrUnavailable) {
		t.Errorf("in the app outside a thread: err = %v, want ErrUnavailable", err)
	}
}

// A new self-contained page is refused before anything is shown, with what to write instead. One
// from before is shown, and an ordinary page never asks which it is.
func TestNewSelfContainedPageRefused(t *testing.T) {
	const self = "<!-- cf:artifact v1 --><p>hi</p>"
	for _, verb := range []string{"view.inline", "view.open.page"} {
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
				for _, m := range th.Requests() {
					if _, ok := m.(*v1.ShowThreadHtmlRequest); ok {
						t.Error("shown all the same")
					}
				}
				if ops := layoutOf(t, reg).Ops(); len(ops) != 0 {
					t.Errorf("a tab opened: %v", ops)
				}
			})
		}
	}
}

func TestViewVisual(t *testing.T) {
	th := &commandtest.Thread{}
	reg, emit := panelRegistry(t, th)
	const html = "<details><summary>Steps</summary>1</details>"
	ctx := command.Context{ActiveThreadID: "s-aaaaaaaaaaa1"}
	res, err := reg.Invoke(context.Background(), ctx, "view.visual", map[string]string{"html": html, "title": "Plan"})
	if err != nil {
		t.Fatal(err)
	}
	req := th.Requests()
	if len(req) != 1 || fmt.Sprint(req[0]) != (&v1.ShowThreadHtmlRequest{ThreadId: ctx.ActiveThreadID, Markup: html, Title: "Plan"}).String() || !strings.Contains(res.Message, "html-1") {
		t.Fatalf("requests %v, response %+v", req, res)
	}
	sameIntents(t, emit.Intents(), nil)
}

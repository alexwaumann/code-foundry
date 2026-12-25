package main

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// presentAgentSearch starts an agent search for vals["question"] and follows it: steps
// to stderr (the current one redrawn in place on a terminal), each verified hit to stdout
// as it is accepted, then the answer. An interrupt (^C) stops the search. It starts it with
// search.start --wait=false and follows search.list --search, as the window does.
func presentAgentSearch(ctx context.Context, cl *cli, c *client.Client, uctx *v1.UiContext, vals map[string]string, asJSON bool) error {
	const name = "search.start"
	res, err := c.Command.Invoke(ctx, connect.NewRequest(&v1.InvokeCommandRequest{Name: name, Context: uctx,
		Args: map[string]string{"question": vals["question"], "wait": "false"}}))
	if err != nil {
		return cl.invokeFailed(name, err)
	}
	var e pageapi.SearchEntry
	if err := json.Unmarshal([]byte(res.Msg.GetResultJson()), &e); err != nil {
		return fmt.Errorf("%s: %w", name, err)
	}
	id := e.ID
	out := progressPrinter{w: cl.stderr, live: cl.interactive != nil && cl.interactive()}
	if !asJSON {
		out.print("searching… ("+id+")", true)
	}
	shownHits := map[int]bool{}
	showHit := func(h pageapi.SearchHit) {
		if asJSON || shownHits[h.N] {
			return
		}
		shownHits[h.N] = true
		out.end()
		fmt.Fprintln(cl.stdout, command.FormatSearchHit(h))
	}
	shownSteps := map[int]bool{}
	showStep := func(s pageapi.SearchStep) {
		if asJSON || shownSteps[s.Index] {
			return
		}
		if s.Done {
			shownSteps[s.Index] = true
		}
		out.print(s.Text, !s.Done)
	}
	e, err = followSearch(ctx, cl, c, uctx, id, func(e pageapi.SearchEntry) {
		for _, s := range e.Steps {
			showStep(s)
		}
		for _, h := range e.Hits {
			showHit(h)
		}
	})
	out.end()
	if err != nil {
		if ctx.Err() != nil {
			// ^C: the search stops with the CLI (the GUI's keeps running without it).
			stopCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
			defer cancel()
			_, _ = c.Command.Invoke(stopCtx, connect.NewRequest(&v1.InvokeCommandRequest{Name: "search.stop", Context: uctx, Args: map[string]string{"search": id}}))
			fmt.Fprintln(cl.stderr, "stopped "+id)
			return &failure{code: pageapi.Cancelled, msg: "stopped " + id, said: true}
		}
		return cl.invokeFailed(name, err)
	}
	failed := cmp.Or(e.Error, "the search failed")
	if asJSON {
		// The search as search.list has it, the record that search.start declares.
		js, err := command.Result{JSON: e}.EncodeJSON()
		if err != nil {
			return fmt.Errorf("encode result: %w", err)
		}
		if e.State == "failed" {
			f := cl.failedWith(name, pageapi.Failed, failed)
			f.data = json.RawMessage(js)
			return f
		}
		fmt.Fprintln(cl.stdout, js)
		return nil
	}
	for _, h := range e.Hits {
		showHit(h)
	}
	if len(shownHits) > 0 {
		fmt.Fprintln(cl.stdout)
	}
	if e.Answer != "" {
		fmt.Fprintln(cl.stdout, e.Answer)
	} else if len(e.Hits) == 0 {
		fmt.Fprintln(cl.stdout, "no verified hits")
	}
	// The summary line alone: the hits and the answer are printed above, the way to go on below.
	summary := command.FormatSearchEntry(e, time.Now())
	if i := firstLine(summary); i != "" {
		fmt.Fprintln(cl.stderr, i)
	}
	if e.State == "failed" {
		return &failure{code: pageapi.Failed, msg: failed, said: true}
	}
	if e.ClaudeSessionID != "" {
		fmt.Fprintln(cl.stderr, "Continue it as a thread: code-foundry search promote "+e.ID)
	}
	return nil
}

// followSearch follows search id (search.list --search) until it has ended, calling each with
// it whole on every change, and returns it as it ended. A failed follow keeps its code: a search
// forgotten meanwhile is not-found.
func followSearch(ctx context.Context, cl *cli, c *client.Client, uctx *v1.UiContext, id string, each func(pageapi.SearchEntry)) (pageapi.SearchEntry, error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	w, err := c.Command.Watch(ctx, connect.NewRequest(&v1.WatchCommandRequest{Name: "search.list", Context: uctx, Args: map[string]string{"search": id}}))
	if err != nil {
		return pageapi.SearchEntry{}, err
	}
	defer func() { _ = w.Close() }()
	for w.Receive() {
		m := w.Msg()
		if m.GetError() != "" {
			return pageapi.SearchEntry{}, cl.readFailed("search.list", pageapi.ErrorCode(cmp.Or(m.GetCode(), string(pageapi.Failed))), m.GetError())
		}
		if m.GetDataJson() == "" {
			continue // a heartbeat
		}
		var h pageapi.SearchHistory
		if err := json.Unmarshal([]byte(m.GetDataJson()), &h); err != nil {
			return pageapi.SearchEntry{}, fmt.Errorf("search.list: %w", err)
		}
		if len(h.Items) != 1 {
			continue
		}
		e := h.Items[0]
		each(e)
		if e.State != "running" {
			return e, nil
		}
	}
	if err := w.Err(); err != nil {
		return pageapi.SearchEntry{}, err
	}
	return pageapi.SearchEntry{}, errors.New("search.list: the daemon closed the stream")
}

func firstLine(s string) string {
	for i := 0; i < len(s); i++ {
		if s[i] == '\n' {
			return s[:i]
		}
	}
	return s
}

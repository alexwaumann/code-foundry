package plugin

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// FrontendCall comes from the shell. Only the command and its JSON argument
// object originate in the page. Reads and gestures have separate channels.
type FrontendCall struct {
	Instance, Binding string
	Version           uint64
	Command, ArgsJSON string
	ReadOnly          bool
	Interactive       bool
	ConfirmationID    string
	Approved          bool
}

// FrontendResult distinguishes a command that ran from a pending confirmation.
type FrontendResult struct {
	pluginsdk.CommandResult
	Asked        bool
	Confirmation *FrontendConfirmation
}

type pageCaller struct {
	in    *instance
	page  *FrontendPage
	actor *actor
	uctx  pluginsdk.UiContext
	op    pageapi.Operation
}

// authorizePage checks that the document is the one mounted and that a page may run
// the command, before any lookup in
// shared caches. A restart can reuse an instance name and revision.
func (m *Manager) authorizePage(req FrontendCall) (pageCaller, error) {
	in := m.surf.lookup(req.Instance)
	if in == nil {
		return pageCaller{}, staleVersionError{}
	}
	in.mu.Lock()
	pg, uctx := in.frontend, in.pctx
	live := pg != nil && len(in.watchers) > 0 && in.state.Phase == PhaseLive && in.version == req.Version && req.Binding != "" && req.Binding == in.page.id()
	in.mu.Unlock()
	if !live {
		return pageCaller{}, staleVersionError{}
	}
	m.mu.Lock()
	e := m.entries[in.plugin]
	if e == nil || e.state != StateRunning || e.actor == nil || e.actor.frontend != pg.owner {
		m.mu.Unlock()
		return pageCaller{}, staleVersionError{}
	}
	a := e.actor
	m.mu.Unlock()
	allowed := pg.Commands
	if req.ReadOnly {
		allowed = pg.Reads
	}
	op, ok := m.operations[req.Command]
	if !ok || (op.Kind == pageapi.Read) != req.ReadOnly || !slices.Contains(allowed, req.Command) || (op.Needs == pageapi.LinkedThread && uctx.ThreadID == "") {
		return pageCaller{}, fmt.Errorf("%w: this page cannot run %q", ErrFailedPrecondition, req.Command)
	}
	if !a.pageCalls.allow(m.opts.Now(), 32) {
		return pageCaller{}, fmt.Errorf("%w: %w", ErrFailedPrecondition, pageapi.Errorf(pageapi.Unavailable, "too many plugin page commands"))
	}
	return pageCaller{in: in, page: pg, actor: a, uctx: uctx, op: op}, nil
}

// call is req as its provider gets it.
func (g pageCaller) call(req FrontendCall) pageCall {
	return pageCall{args: req.ArgsJSON, plugin: true, thread: g.uctx.ThreadID}
}

// pageFields decodes the exact public argument names, including the
// distinction between an omitted field and an explicitly empty value.
func pageFields(req FrontendCall, op pageapi.Operation, into map[string]any) (map[string]json.RawMessage, error) {
	fields, err := argFields(req.Command, req.ArgsJSON, pageapi.Names(op.Args()))
	if err != nil {
		return nil, err
	}
	for name, raw := range fields {
		if err := decodeArg(req.Command, name, raw, into[name]); err != nil {
			return nil, err
		}
	}
	return fields, nil
}

// CallFrontend runs one operation on a mounted page.
func (m *Manager) CallFrontend(ctx context.Context, req FrontendCall) (FrontendResult, error) {
	if req.Interactive && req.ReadOnly {
		return FrontendResult{}, fmt.Errorf("%w: a read cannot ask for confirmation", ErrInvalidArgument)
	}
	if req.ConfirmationID != "" && (!req.Interactive || pluginsdk.CompanionOp(req.Command).Valid()) ||
		req.Approved && req.ConfirmationID == "" {
		return FrontendResult{}, fmt.Errorf("%w: invalid confirmation", ErrInvalidArgument)
	}
	g, err := m.authorizePage(req)
	if err != nil {
		return FrontendResult{}, err
	}
	in, pg, a, uctx, spec := g.in, g.page, g.actor, g.uctx, g.op
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	select {
	case <-pg.done:
		return FrontendResult{}, staleVersionError{}
	case <-pg.owner.stop:
		return FrontendResult{}, staleVersionError{}
	default:
	}
	go func() {
		select {
		case <-pg.done:
			cancel()
		case <-pg.owner.stop:
			cancel()
		case <-ctx.Done():
		}
	}()
	if spec.Kind == pageapi.Navigation {
		return m.navigate(ctx, g, req)
	}
	if op := pluginsdk.CompanionOp(req.Command); op.Valid() {
		return a.pageCompanion(ctx, in, req, op)
	}
	if req.ReadOnly {
		p, ok := m.providers[req.Command]
		if !ok {
			return FrontendResult{}, fmt.Errorf("%w: %s is unavailable", ErrFailedPrecondition, req.Command)
		}
		r, err := m.open(p, g.call(req))
		if err != nil {
			return FrontendResult{}, err
		}
		asking := ctx
		if spec.WhileOpen {
			asking = WithOpenPage(ctx, pg.open())
		}
		result := r.run(asking)
		if result.Err != nil {
			return FrontendResult{}, result.Err
		}
		return FrontendResult{CommandResult: pluginsdk.CommandResult{JSON: result.Data}}, nil
	}
	cmd, ok := m.opts.Commands.Get(req.Command)
	if !ok || cmd.ReadOnly {
		return FrontendResult{}, fmt.Errorf("%w: %s is unavailable", ErrFailedPrecondition, req.Command)
	}
	args, err := frontendArgs(req.ArgsJSON, cmd, spec.Args())
	if err != nil {
		return FrontendResult{}, fmt.Errorf("%w: %w", ErrInvalidArgument, err)
	}
	if spec.Needs == pageapi.LinkedThread {
		args["id"] = uctx.ThreadID
	}
	p := pluginsdk.InvokeParams{Command: req.Command, Args: args, Context: uctx}
	mode := handoff
	var finish func(*FrontendConfirmation)
	if req.Interactive {
		mode, finish, err = pg.actions.begin(req, args, m.opts.Now())
		if err != nil {
			return FrontendResult{}, err
		}
		if finish == nil {
			return FrontendResult{CommandResult: pluginsdk.CommandResult{Message: "Action declined"}}, nil
		}
	} else {
		p.Confirm = pluginsdk.ConfirmAsk
	}

	res, err := a.invokeCommand(ctx, p, mode)
	if finish != nil {
		finish(res.Confirmation)
	}
	if err != nil {
		if pluginsdk.ErrorCode(err) == pluginsdk.CodeInvalidParams {
			return FrontendResult{}, fmt.Errorf("%w: %w", ErrInvalidArgument, err)
		}
		return FrontendResult{}, fmt.Errorf("%w: %w", ErrFailedPrecondition, err)
	}
	res.JSON = pageActionResult(req.Command, res)
	if len(res.Message)+len(res.JSON) > 2<<20 {
		return FrontendResult{}, fmt.Errorf("%w: response exceeds 2 MiB", ErrFailedPrecondition)
	}
	return res, nil
}

// A command may return entire records to the CLI. A page only gets the
// outcome fields of the specific action it ran. Unknown or missing results
// stay null: never turn a completed write into a retryable decoding error.
func pageActionResult(name string, res FrontendResult) json.RawMessage {
	if res.Asked || res.ExitCode != 0 {
		return nil
	}
	return actionOutcome(name, res.JSON)
}

func actionOutcome(name string, raw json.RawMessage) json.RawMessage {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	switch name {
	case "pr.merge":
		var out struct {
			Merged        bool `json:"merged"`
			BranchDeleted bool `json:"branchDeleted"`
		}
		if json.Unmarshal(raw, &out) == nil {
			b, _ := json.Marshal(out)
			return b
		}
	case "pr.revert":
		var out struct {
			Number int32 `json:"number"`
		}
		if json.Unmarshal(raw, &out) == nil && out.Number > 0 {
			b, _ := json.Marshal(out)
			return b
		}
	}
	return nil
}

// CommandArg is the registry's name for a page's argument: the same words with hyphens, and
// repo-slug for a repository.
func CommandArg(name string) string {
	if name == "repo" {
		return "repo-slug"
	}
	var b strings.Builder
	for _, r := range name {
		if 'A' <= r && r <= 'Z' {
			b.WriteByte('-')
			r += 'a' - 'A'
		}
		b.WriteRune(r)
	}
	return b.String()
}

// Check the document's scalar types before converting to registry strings.
// Allow only the named fields, even when a future host adds another flag.
// The registry still handles enum values, required arguments and availability.
func frontendArgs(raw string, cmd command.Command, declared []pageapi.Field) (map[string]string, error) {
	var values map[string]any
	// A review can use six JSON bytes per character (e.g. an escaped
	// control character). Only its body can spend the extra budget.
	const normal = 8 << 10
	limit := normal
	if cmd.Name == "pr.review" || cmd.Name == "pr.comment" {
		limit += 6 * gh.MaxCommentChars
	}
	if len(raw) > limit || json.Unmarshal([]byte(raw), &values) != nil || values == nil {
		return nil, fmt.Errorf("expected an argument object of at most %d KiB", limit>>10)
	}
	if len(raw) > normal {
		var fields map[string]json.RawMessage
		if json.Unmarshal([]byte(raw), &fields) != nil || len(raw)-len(fields["body"]) > normal {
			return nil, fmt.Errorf("arguments excluding the body exceed 8 KiB")
		}
	}
	args := map[string]string{}
	for name, v := range values {
		key := CommandArg(name)
		i := slices.IndexFunc(cmd.Args, func(arg command.ArgSpec) bool { return arg.Name == key })
		if i < 0 || !slices.Contains(pageapi.Names(declared), name) {
			return nil, fmt.Errorf("%s does not accept %q from pages", cmd.Name, name)
		}
		kind := cmd.Args[i].Type
		switch value := v.(type) {
		case string:
			if kind == command.String || kind == command.Enum {
				args[key] = value
				continue
			}
		case bool:
			if kind == command.Bool {
				args[key] = strconv.FormatBool(value)
				continue
			}
		case float64:
			firstTask := cmd.Name == "pr.checkbox" && key == "index" && value == 0
			if kind == command.Int && (value > 0 || firstTask) && value == float64(int32(value)) {
				args[key] = strconv.Itoa(int(value))
				continue
			}
		}
		return nil, fmt.Errorf("invalid %s argument %q for %s", kind, key, cmd.Name)
	}
	if strings.HasPrefix(cmd.Name, "pr.") {
		slug, err := gh.NormalizeSlug(args["repo-slug"])
		if err != nil || args["number"] == "" {
			return nil, fmt.Errorf("%s needs repo (owner/name) and a positive number", cmd.Name)
		}
		args["repo-slug"] = slug
	}
	switch cmd.Name {
	case "pr.merge", "pr.auto-merge":
		if args["off"] == "true" {
			if _, method := values["method"]; method || values["headSha"] != nil {
				return nil, fmt.Errorf("omit method and headSha when turning off auto-merge")
			}
		} else if !gh.IsCommitSHA(args["head-sha"]) || args["method"] == "" {
			return nil, fmt.Errorf("%s needs a method and the full headSha shown in the review", cmd.Name)
		}
	case "pr.checkbox":
		if _, ok := args["text"]; !ok {
			return nil, fmt.Errorf("pr.checkbox needs the task text shown in the description")
		}
	case "pr.comment", "pr.review":
		if args["verdict"] != "approve" || strings.TrimSpace(args["body"]) != "" {
			body, err := gh.NormalizeComment(args["body"])
			if err != nil {
				return nil, err
			}
			args["body"] = body
		}
	case "thread.pin":
		if args["pinned"] == "" {
			return nil, fmt.Errorf("thread.pin needs a boolean pinned argument")
		}
	case "thread.archive":
		args["archived"] = "true"
	}
	return args, nil
}

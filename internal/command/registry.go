package command

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
)

// Registry holds all commands. It is safe for concurrent use. Registration normally
// happens once at daemon startup; List and Invoke are called per request.
type Registry struct {
	mu   sync.RWMutex
	cmds map[string]*Command
	// ov adjusts registered commands (user settings); applied by List, Get, and Invoke.
	ov Overrides
	// idListers resolve id suffixes, idFallbacks those none of their ids end in
	// (resolve.go).
	idListers, idFallbacks map[IDKind]IDLister
	// refResolvers resolve references that are not suffixes (a project's name).
	refResolvers map[IDKind]RefResolver
	// projectNames names project ids in messages (project_names.go).
	projectNames ProjectNameLister
	// data reads what pages read (same_read.go).
	data DataBackend
	// absences say why a name is not registered (absent.go).
	absences Absences
	// queue asks the user what threads may not do by themselves (asks.go).
	queue UserQueue
	// sealKey signs what a question carries back (internal.go).
	sealKey []byte
	// emberThread is Ember's thread, whose agent runs what is ForEmber (internal.go).
	emberThread func() string
	// undos record what a change took, for undo.run (undo.go).
	undos UndoStore
	lines UndoLines
	// dialogs show the app's dialogs that a call with ask opens (dialog.go).
	dialogs AppDialogs
	// guards are the checks of the pages that wait for a Guarded dialog, by its id (dialog.go).
	guards sync.Map
	// shown are the dialogs that callers wait for, by id, which answer for what the window says
	// was made there: a run's own (picker.show) as well as its command's (dialog.go).
	shown sync.Map
	log   *slog.Logger
}

// SetLogger is where Invoke says that a question was skipped (Yes), and by whom. Call it
// before the first Invoke.
func (r *Registry) SetLogger(log *slog.Logger) { r.log = log }

// Overrides adjust registered commands without re-registering them. The daemon sets
// them from the user's settings.
type Overrides struct {
	// Keybindings replaces the default chords of a command, by its name, or of one of its rows,
	// by its call ("pane.focus left"). An empty slice unbinds it.
	Keybindings map[string][]string
	// ArgDefaults replaces arg defaults: command name -> arg name -> default. A value
	// that does not parse for the arg is ignored; "" removes the default.
	ArgDefaults map[string]map[string]string
}

// SetOverrides replaces the registry's overrides.
func (r *Registry) SetOverrides(ov Overrides) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.ov = ov
}

// effective returns c with overrides applied and every EnumFunc arg's values listed.
// r.mu must be held.
func (r *Registry) effective(c *Command) Command {
	out := *c
	if kb, ok := r.ov.Keybindings[c.Name]; ok {
		out.Keybindings = slices.Clone(kb)
	}
	if slices.ContainsFunc(c.Rows, func(row Row) bool { _, ok := r.ov.Keybindings[row.call]; return ok }) {
		out.Rows = slices.Clone(c.Rows)
		for i, row := range out.Rows {
			if kb, ok := r.ov.Keybindings[row.call]; ok {
				out.Rows[i].Keybindings = slices.Clone(kb)
			}
		}
	}
	if slices.ContainsFunc(c.Args, func(a ArgSpec) bool { return a.EnumFunc != nil }) {
		out.Args = slices.Clone(c.Args)
		for i, a := range out.Args {
			if a.EnumFunc != nil {
				out.Args[i].Enum = slices.Clone(a.EnumFunc())
			}
		}
	}
	if defs := r.ov.ArgDefaults[c.Name]; len(defs) > 0 {
		out.Args = slices.Clone(out.Args)
		for i, a := range out.Args {
			d, ok := defs[a.Name]
			if !ok || a.Required {
				continue
			}
			if d == "" {
				out.Args[i].Default = ""
			} else if _, err := a.parse(d); err == nil {
				out.Args[i].Default = d
			}
		}
	}
	return out
}

// NewRegistry returns an empty registry.
func NewRegistry() *Registry {
	return &Registry{cmds: make(map[string]*Command), sealKey: newSealKey(), log: slog.New(slog.DiscardHandler)}
}

// Register adds cmd. It returns an error wrapping ErrInvalidCommand for a malformed
// command and ErrDuplicate when the name is taken.
func (r *Registry) Register(cmd Command) error {
	if err := cmd.validate(); err != nil {
		return err
	}
	cmd.Args = slices.Clone(cmd.Args)
	if cmd.SpeaksForUser {
		cmd.Asks, cmd.AsksUnsandboxed = userAsk(cmd), true
	}
	if cmd.Asks != nil {
		cmd.Args = append(cmd.Args, reasonArg)
	}
	if cmd.Undo != nil && cmd.Page != nil {
		page := *cmd.Page
		page.Changes = changesThreads(page.Changes)
		cmd.Page = &page
	}
	readFlags(&cmd)
	cmd = withDialogArgs(cmd)
	cmd.Keybindings = slices.Clone(cmd.Keybindings)
	cmd.Rows = cmd.ownRows()
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, ok := r.cmds[cmd.Name]; ok {
		return fmt.Errorf("%w: %q", ErrDuplicate, cmd.Name)
	}
	r.cmds[cmd.Name] = &cmd
	return nil
}

// RegisterAll registers every command and returns all errors joined.
func (r *Registry) RegisterAll(cmds ...Command) error {
	var errs []error
	for _, c := range cmds {
		errs = append(errs, r.Register(c))
	}
	return errors.Join(errs...)
}

// Listed is a command as seen from a context.
type Listed struct {
	Command
	Available bool
	// DefaultKeybindings are the chords the command registered with, before the
	// overrides that Command.Keybindings has applied. The settings store resolves the
	// user's overrides against these: given the overridden chords, a reset would put a
	// command back on its override (an unbound one on nothing).
	DefaultKeybindings []string
	// Calls are the command and its Rows, which each have a title, chords and a place in the
	// palette of their own.
	Calls []Call
}

// List returns the commands available in uctx, or all commands with Available filled
// in when includeUnavailable is set. Order is deterministic: category, title, name. What is
// internal is listed only to who may use it (Internal).
func (r *Registry) List(uctx Context, includeUnavailable bool) []Listed {
	return r.list(uctx, includeUnavailable, false)
}

// Declared returns every command as it is registered, internal ones and arguments too: for the
// app's own use, such as the settings' keybindings, never for a caller.
func (r *Registry) Declared() []Listed { return r.list(Context{}, true, true) }

func (r *Registry) list(uctx Context, includeUnavailable, internal bool) []Listed {
	ember := r.ember()
	r.mu.RLock()
	out := make([]Listed, 0, len(r.cmds))
	for _, c := range r.cmds {
		if !internal && !r.mayRunWith(c.Internal, uctx, ember) {
			continue
		}
		avail := c.Available(uctx)
		if avail || includeUnavailable {
			l := Listed{Command: r.effective(c), Available: avail, DefaultKeybindings: slices.Clone(c.Keybindings)}
			if !internal {
				l.Command = l.visible(uctx)
			}
			if c.DynamicTitle != nil {
				if t := c.DynamicTitle(uctx); t != "" {
					l.Title = t
				}
			}
			l.Calls = callsOf(c, l.Command, uctx, l.Title, avail)
			out = append(out, l)
		}
	}
	r.mu.RUnlock()
	slices.SortFunc(out, func(a, b Listed) int {
		return cmp.Or(cmp.Compare(a.Category, b.Category), cmp.Compare(a.Title, b.Title), cmp.Compare(a.Name, b.Name))
	})
	return out
}

// Get returns the command called name, with overrides applied.
func (r *Registry) Get(name string) (Command, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	c, ok := r.cmds[name]
	if !ok {
		return Command{}, false
	}
	return r.effective(c), true
}

// Invoke validates raw args against the command's specs, checks availability, and runs
// it. Errors wrap ErrUnknownCommand (a *RenamedError for a name from before 1.0.0), ErrInvalidArgs (*ArgError),
// ErrUnavailable (an *AbsentError for a name that is not registered but whose owner says why),
// or ErrNotApplicable (a false When, or an *AbsentError for a command that is internal and not
// the caller's); anything else comes from Run. Checks run in this order: name, arg syntax, id
// suffixes (resolve.go), availability (with explicit context-bound args overlaid,
// resolved), required args, confirmation (*ConfirmError unless Confirmed(true), or a Yes that
// counts, for a command with Confirm whose ConfirmIf, if any, says this call needs it, and for
// any call of an unnamed caller that is not read-only). Run sees the overlaid context.
// A thread's call that has to be asked (Command.Asks) does not run: its result says that it
// waits for the user, whatever the options say.
func (r *Registry) Invoke(ctx context.Context, uctx Context, name string, raw map[string]string, opts ...InvokeOption) (Result, error) {
	var o invokeOptions
	for _, opt := range opts {
		opt(&o)
	}
	c, ok := r.Get(name)
	if !ok {
		if why := r.WhyAbsent(name); why != "" {
			return Result{}, &AbsentError{Name: name, Why: why}
		}
		if why := WhyGone(name); why != "" {
			return Result{}, &RenamedError{Name: name, Why: why}
		}
		return Result{}, fmt.Errorf("%w %q", ErrUnknownCommand, name)
	}
	if !r.mayRun(c.Internal, uctx) && (c.Internal != ForUndo || o.wayBack == nil) {
		return Result{}, &AbsentError{Name: name, Why: c.Internal.refusal(name), Internal: true}
	}
	res, err := r.invoke(ctx, c, uctx, raw, o)
	if ce, ok := errors.AsType[*ConfirmError](err); ok && ce.Command == name && len(ce.Bind) > 0 {
		err = r.sealQuestion(c, ce)
	}
	return res, err
}

func (r *Registry) invoke(ctx context.Context, c Command, uctx Context, raw map[string]string, o invokeOptions) (Result, error) {
	name := c.Name
	// pick first: it says what is wrong with pick and ask together.
	if o.pick {
		if err := mayPick(c, uctx, o); err != nil {
			return Result{}, err
		}
	} else if o.ask {
		if err := mayAsk(c, uctx, o); err != nil {
			return Result{}, err
		}
	}
	args, eff, err := r.prepare(ctx, c, uctx, raw, !o.ask && !o.pick)
	if err != nil {
		return Result{}, err
	}
	if c.watches && args.Bool(watchArg.Name) {
		return Result{}, InvalidArg(watchArg.Name, "--watch follows the read on the command line; a page and a plugin follow it with a watch of their own")
	}
	if o.ask || o.pick {
		// The dialog asks for what the call leaves out, and the user's answer there is theirs.
		return r.openDialog(ctx, c, eff, args)
	}
	dialog, window, fromDialog, err := r.fromDialog(c, args)
	if err != nil {
		return Result{}, err
	}
	// The undo is prepared before anybody is asked: whether there is one decides the question
	// (confirmIf). A way back carries its part; any other call hides an outer call's.
	ctx = context.WithValue(ctx, wayBackKey{}, o.wayBack)
	ctx, rec := r.prepareUndo(ctx, c, eff, args, o)
	answer, asked, passed, err := r.ask(ctx, c, eff, args, o)
	if asked {
		return answer, err
	}
	if passed {
		ctx = context.WithValue(ctx, passedKey{}, true)
	}
	// The one place that decides whose yes counts, and for what.
	if c.Consent || eff.Unnamed() {
		o.yes = ""
	}
	asks := c.Confirm != "" && !o.confirmed && c.confirmIf(ctx, eff, args)
	if asks && o.yes == "" {
		if o.inDialog && c.Dialog != nil && !c.Dialog.Pick {
			return r.openDialog(ctx, c, eff, args)
		}
		ce := c.question(ctx, eff, args)
		if eff.Unnamed() {
			if err := c.unnamedConfirm(ce, args); err != nil {
				return Result{}, err
			}
			ce.Consent = nil // the parts no longer word the whole message
		}
		return Result{}, ce
	}
	if !o.confirmed && eff.Unnamed() && !c.ReadOnly {
		return Result{}, c.unnamedQuestion(ctx, eff, args)
	}
	if asks {
		r.log.Info("command invoked", "caller", o.yes, "command", name, "yes", true)
	}
	if o.answered() {
		ctx = context.WithValue(ctx, answerKey{}, o)
	}
	ctx = context.WithValue(ctx, askerKey{}, eff.dataAsker())
	if c.selects && args.Given(selectArg.Name) {
		return r.selected(ctx, c, eff, args)
	}
	if c.AskedAgain != nil && c.AskedAgain(args) {
		return Result{}, r.askAgain(ctx, c, eff, args, o)
	}
	if o.dry {
		return Result{}, errDry
	}
	var res Result
	if fromDialog {
		res, err = r.runFromDialog(ctx, c, eff, args, dialog, window)
	} else if res, err = c.Run(ctx, eff, args); err == nil {
		err = r.checkJSON(c, res)
	}
	if err == nil {
		res = r.withUndo(ctx, eff, rec, res)
	} else {
		// What a call did before it failed can be taken back: its undo stays, in undo.list, and
		// in the thread that shows it. A command that put back all it did forgets it
		// (undo.Recorder.Forget).
		if u, _ := rec.Made(ctx); u != nil {
			r.showChange(ctx, eff, *u)
		}
	}
	return res, shortIDHint(c.Args, args, err)
}

// prepare is what Invoke does before it asks anybody anything: the arguments that the caller may
// give, parsed and with their ids resolved, and the context the command runs in. It refuses a
// call that the command does not take here.
func (r *Registry) prepare(ctx context.Context, c Command, uctx Context, raw map[string]string, required bool) (Args, Context, error) {
	name := c.Name
	raw, err := r.ownArgs(c, uctx, raw)
	if err != nil {
		return Args{}, Context{}, fmt.Errorf("%s: %w", name, err)
	}
	if err := renamedArg(name, c.Args, raw); err != nil {
		return Args{}, Context{}, err
	}
	if raw, err = activeThread(c.Args, uctx, raw); err != nil {
		return Args{}, Context{}, fmt.Errorf("%s: %w", name, err)
	}
	args, eff, err := parseArgs(c.Args, raw, uctx)
	if err != nil {
		return Args{}, Context{}, fmt.Errorf("%s: %w", name, err)
	}
	// Id suffixes resolve first, so When sees the full id an explicit arg names
	// (terminal.remove 3ec0 looks the terminal up). A missing one is skipped.
	if eff, err = r.resolveIDs(ctx, c.Args, args, eff); err != nil {
		return Args{}, Context{}, fmt.Errorf("%s: %w", name, err)
	}
	if !c.Available(eff) {
		if err := missingContextArg(c.Args, args); err != nil && uctx.ActiveView == "" {
			// From the CLI the usual reason is no --id and no active thread: say so, not
			// "unavailable" (the GUI only offers what is available).
			return Args{}, Context{}, fmt.Errorf("%s: %w", name, err)
		}
		var why string
		if c.WhyUnavailable != nil {
			why = c.WhyUnavailable(eff)
		}
		if c.WhenUnknown != nil && c.WhenUnknown(eff) {
			return Args{}, Context{}, Passing("%s: %s", name, cmp.Or(why, "not known yet"))
		}
		if why != "" {
			return Args{}, Context{}, NotApplicable("%s: %w: %s", name, ErrNotApplicable, why)
		}
		return Args{}, Context{}, NotApplicable("%s: %w", name, ErrNotApplicable)
	}
	// Without required, a dialog asks for what is missing.
	if required {
		if err := checkRequired(c.Args, args); err != nil {
			return Args{}, Context{}, fmt.Errorf("%s: %w", name, err)
		}
	}
	eff.CallerThreadID = uctx.callerThread()
	return args, eff, nil
}

// checkJSON holds a result to the type its command declares. The command has run by now, so
// for a user a wrong one is only logged; a test fails on it.
func (r *Registry) checkJSON(c Command, res Result) error {
	if c.JSON == nil || res.JSON == nil || reflect.TypeOf(res.JSON) == c.JSON {
		return nil
	}
	err := fmt.Errorf("%s: its JSON is a %T, and it declares %s", c.Name, res.JSON, c.JSON)
	if testing.Testing() {
		return err
	}
	r.log.Error("command result", "command", c.Name, "error", err)
	return nil
}

// ReplacePrefix atomically replaces every command whose name starts with prefix with
// cmds: the plugin store's dynamic commands (plugin.<name>.*), re-registered on enable
// and on a manifest change, and removed with an empty cmds on disable. prefix must end
// in "." and every cmd must carry it and pass Register's checks: a name outside the
// prefix wraps ErrInvalidCommand, and a name given twice in cmds wraps ErrDuplicate. On
// any error nothing changes.
func (r *Registry) ReplacePrefix(prefix string, cmds []Command) error {
	if !strings.HasSuffix(prefix, ".") || !NamePattern.MatchString(prefix+"x") {
		return fmt.Errorf("%w: prefix %q must be dotted segments ending in \".\"", ErrInvalidCommand, prefix)
	}
	next := make(map[string]*Command, len(cmds))
	var errs []error
	for _, c := range cmds {
		if !strings.HasPrefix(c.Name, prefix) {
			errs = append(errs, fmt.Errorf("%w %q: outside prefix %q", ErrInvalidCommand, c.Name, prefix))
			continue
		}
		if err := c.validate(); err != nil {
			errs = append(errs, err)
			continue
		}
		if _, dup := next[c.Name]; dup {
			errs = append(errs, fmt.Errorf("%w: %q", ErrDuplicate, c.Name))
			continue
		}
		c.Args = slices.Clone(c.Args)
		c.Keybindings = slices.Clone(c.Keybindings)
		c.Rows = c.ownRows()
		next[c.Name] = &c
	}
	if len(errs) > 0 {
		return errors.Join(errs...)
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	for name := range r.cmds {
		if strings.HasPrefix(name, prefix) {
			delete(r.cmds, name)
		}
	}
	for name, c := range next {
		r.cmds[name] = c
	}
	return nil
}

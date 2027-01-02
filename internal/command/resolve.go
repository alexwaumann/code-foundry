package command

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// Id suffixes. An arg whose spec names an IDKind takes the full id or a unique suffix
// of at least MinIDSuffix characters ("a478e649" for s-7754a478e649). Invoke resolves
// it before Run, through the kind's IDLister, which the domain registering the commands
// sets (RegisterThread for threads, RegisterAction for runs, ...): every command gets
// it from its spec, none resolves by hand.

// IDKind is what kind of id an argument holds.
type IDKind int

const (
	// NoID: the arg is not an id (or not resolved).
	NoID IDKind = iota
	// ThreadID: "s-" + 12 hex digits.
	ThreadID
	// RunID: an action run, "r-" + 12 hex digits.
	RunID
	// SubscriptionID: a wake subscription, "sub-" + 12 hex digits.
	SubscriptionID
	// TerminalID: "t-" + 12 hex digits.
	TerminalID
	// EmberTaskID: a task on Ember's board, "t-" + 8 hex digits.
	EmberTaskID
	// ProjectID: a registered project, given by its id, its name (when unique) or a path
	// inside it (resolveProjectRef), never by a suffix. It resolves through the
	// registry's RefResolver (RegisterProject sets it).
	ProjectID
	// TabID: a layout tab, "t-" + 8 base32 characters (RegisterLayout lists them).
	TabID
	// PaneID: a layout pane, "p-" + 8 base32 characters.
	PaneID
	// PaneOrSplitID: a layout pane, or a split, "s-" + 8 base32 characters.
	PaneOrSplitID
	// BesideID: what --beside names, a layout tab or pane, or a thread whose own tab is open.
	BesideID
	// SpaceID: a layout space, given by its id, a unique suffix of it, or its name
	// (RegisterLayout's RefResolver).
	SpaceID
	// DraftID: a composer draft, "d-" + 8 base32 characters (or an id the window chose).
	DraftID
	// NotificationID: a notification in the bell, "n-" + 12 hex digits.
	NotificationID
	// ArtifactID: an artifact, "a-" + 12 hex digits.
	ArtifactID
	// RequestID: something a thread asked for that the user has to allow, "rq-" + 10 hex digits.
	RequestID
)

// MinIDSuffix is the shortest suffix an id arg resolves.
const MinIDSuffix = 4

// idKinds are each kind's prefixes (a value with one is taken as a full id) and noun.
var idKinds = map[IDKind]struct {
	prefixes []string
	noun     string
}{
	ThreadID:       {[]string{"s-"}, "thread"},
	RunID:          {[]string{"r-"}, "action run"},
	SubscriptionID: {[]string{"sub-"}, "subscription"},
	TerminalID:     {[]string{"t-"}, "terminal"},
	EmberTaskID:    {[]string{"t-"}, "task"},
	ProjectID:      {nil, "project"},
	TabID:          {[]string{"t-"}, "tab"},
	PaneID:         {[]string{"p-"}, "pane"},
	PaneOrSplitID:  {[]string{"p-", "s-"}, "pane or split"},
	BesideID:       {[]string{"t-", "p-", "s-"}, "tab, pane or thread"},
	SpaceID:        {nil, "space"},
	DraftID:        {[]string{"d-"}, "draft"},
	NotificationID: {[]string{"n-"}, "notification"},
	ArtifactID:     {[]string{"a-"}, "artifact"},
	RequestID:      {[]string{"rq-"}, "request"},
}

// IDKindInfo returns kind's prefixes (a value with one is taken as a full id; none for a kind
// that resolves by reference) and its noun in errors. cmd/mockgen writes them for the mock.
func IDKindInfo(kind IDKind) (prefixes []string, noun string) {
	k := idKinds[kind]
	return k.prefixes, k.noun
}

// whole reports whether v has one of kind's prefixes, and so is a full id.
func whole(kind IDKind, v string) bool {
	return slices.ContainsFunc(idKinds[kind].prefixes, func(p string) bool { return strings.HasPrefix(v, p) })
}

// IDLister returns every id of a kind the daemon knows now.
type IDLister func(ctx context.Context) ([]string, error)

// SetIDLister makes Invoke resolve args of kind with list. A kind without one passes
// its values through.
func (r *Registry) SetIDLister(kind IDKind, list IDLister) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.idListers == nil {
		r.idListers = make(map[IDKind]IDLister)
	}
	r.idListers[kind] = list
}

// RefResolver turns a reference to an id of its kind into the id: a project's name or
// path into its id. arg names the argument for errors.
type RefResolver func(ctx context.Context, arg, ref string) (string, error)

// SetRefResolver makes Invoke resolve every given arg of kind with resolve, instead of
// as a suffix. A kind without one passes its values through.
func (r *Registry) SetRefResolver(kind IDKind, resolve RefResolver) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.refResolvers == nil {
		r.refResolvers = make(map[IDKind]RefResolver)
	}
	r.refResolvers[kind] = resolve
}

func (r *Registry) refResolver(kind IDKind) RefResolver {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.refResolvers[kind]
}

func (r *Registry) idLister(kind IDKind) IDLister {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.idListers[kind]
}

// SetIDFallback makes a suffix of kind that names none of its listed ids resolve
// against list instead: the threads removed within the last day (removedThreadIDs), so
// a removed thread's suffix reaches the command, which says it was removed (E4 4.5).
func (r *Registry) SetIDFallback(kind IDKind, list IDLister) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.idFallbacks == nil {
		r.idFallbacks = make(map[IDKind]IDLister)
	}
	r.idFallbacks[kind] = list
}

// known returns a NotFound error unless id is one of kind's listed ids: for a command
// that only emits an intent (thread.open --focus did), so a short or mistyped id, which resolution
// passes through, is not reported as delivered. A kind without a lister knows any id.
func (r *Registry) known(ctx context.Context, kind IDKind, id string) error {
	list := r.idLister(kind)
	if list == nil {
		return nil
	}
	ids, err := list(ctx)
	if err != nil {
		return err
	}
	if !slices.Contains(ids, id) {
		return connect.NewError(connect.CodeNotFound, fmt.Errorf("no %s %s", idKinds[kind].noun, id))
	}
	return nil
}

// resolveRef resolves one suffix ref of kind against ids, then, when none ends in it,
// against the kind's fallback ids.
func (r *Registry) resolveRef(ctx context.Context, kind IDKind, arg, ref string, ids []string) (string, error) {
	full, err := ResolveID(kind, arg, ref, ids)
	if connect.CodeOf(err) != connect.CodeNotFound {
		return full, err
	}
	r.mu.RLock()
	fallback := r.idFallbacks[kind]
	r.mu.RUnlock()
	if fallback == nil {
		return full, err
	}
	more, ferr := fallback(ctx)
	if ferr != nil {
		return "", ferr
	}
	if full, ferr := ResolveID(kind, arg, ref, more); ferr == nil {
		return full, nil
	}
	return "", err
}

// activeWord is the word for the thread on screen, or the one that asks, as the value of an
// arg that holds a thread's id, and for the terminal with the keyboard in one that holds a
// terminal's: for a row or a key, which cannot know the id, of a command that means something
// else when the arg is left out (`tab.close --thread active`, `terminal.new --replace active`).
// It is the active project's for an arg that holds a project's id (`project.edit active --include-ignored`),
// and the active workspace's for one bound to it (`workspace.edit active --root …`).
const activeWord = "active"

// activeThread is raw with each activeWord replaced by the id it stands for in uctx.
func activeThread(specs []ArgSpec, uctx Context, raw map[string]string) (map[string]string, error) {
	raw = maps.Clone(raw)
	for _, s := range specs {
		if raw[s.Name] != activeWord {
			continue
		}
		var id, noun string
		switch s.ID {
		case ThreadID:
			id, noun = uctx.ActiveThreadID, "thread"
		case ProjectID:
			id, noun = uctx.ActiveProjectID, "project"
		case TerminalID:
			id = uctx.ActiveTerminalID
			if id == "" {
				return nil, InvalidArg(s.Name, "no terminal has the keyboard: name one")
			}
		default:
			// A workspace is named by id or name, with no id kind of its own.
			if s.Context != ContextWorkspace {
				continue
			}
			id, noun = uctx.ActiveWorkspaceID, "workspace"
		}
		if id == "" {
			return nil, InvalidArg(s.Name, "no %s is active: name one", noun)
		}
		raw[s.Name] = id
	}
	return raw, nil
}

// resolveIDs replaces every id arg given as a suffix with its full id, in args and in
// eff for a context-bound one.
func (r *Registry) resolveIDs(ctx context.Context, specs []ArgSpec, args Args, eff Context) (Context, error) {
	for _, s := range specs {
		v := args.String(s.Name)
		if s.IDList && v != "" {
			full, err := r.resolveIDList(ctx, s, v)
			if err != nil {
				return eff, err
			}
			args.vals[s.Name] = full
			if s.Context != NoContext && args.Given(s.Name) {
				eff = eff.With(s.Context, firstOf(s, full))
			}
			continue
		}
		if res := r.refResolver(s.ID); res != nil {
			// Only a value the caller gave: a context one is an id already.
			if v == "" || !args.Given(s.Name) {
				continue
			}
			full, err := res(ctx, s.Name, v)
			if err != nil {
				return eff, err
			}
			args.vals[s.Name] = full
			if s.Context != NoContext {
				eff = eff.With(s.Context, full)
			}
			continue
		}
		if s.ID == NoID || !needsResolve(s.ID, v) {
			continue
		}
		list := r.idLister(s.ID)
		if list == nil {
			continue
		}
		ids, err := list(ctx)
		if err != nil {
			return eff, err
		}
		full, err := r.resolveRef(ctx, s.ID, s.Name, v, ids)
		if err != nil {
			return eff, err
		}
		args.vals[s.Name] = full
		if s.Context != NoContext {
			eff = eff.With(s.Context, full)
		}
	}
	return eff, nil
}

// resolveIDList resolves each entry of v, an IDList arg, listing the ids once (only
// when an entry is a suffix): the full ids joined by commas, blanks and repeats dropped.
// Newlines separate entries as commas do: a repeatable list's words arrive joined by them.
// One entry that does not resolve fails them all, so a typo acts on none, and a list of
// only blanks is an *ArgError.
func (r *Registry) resolveIDList(ctx context.Context, s ArgSpec, v string) (string, error) {
	list := r.idLister(s.ID)
	var (
		ids    []string
		listed bool
		out    []string
	)
	for _, ref := range splitList(v) {
		full := ref
		if list != nil && needsResolve(s.ID, ref) {
			if !listed {
				var err error
				if ids, err = list(ctx); err != nil {
					return "", err
				}
				listed = true
			}
			var err error
			if full, err = r.resolveRef(ctx, s.ID, s.Name, ref, ids); err != nil {
				return "", err
			}
		}
		if !slices.Contains(out, full) {
			out = append(out, full)
		}
	}
	if len(out) == 0 {
		// "," or " , ": a list built from nothing. Run would fall back to id, which in a
		// thread is the caller's own.
		return "", InvalidArg(s.Name, "%s holds no %s ids", s.Name, idKinds[s.ID].noun)
	}
	return strings.Join(out, ","), nil
}

// needsResolve: v may be a suffix (not a full id with the kind's prefix, and long
// enough). Shorter values and prefixed ones pass through for the daemon to judge.
func needsResolve(kind IDKind, v string) bool {
	return len(idKinds[kind].prefixes) > 0 && len(v) >= MinIDSuffix && !whole(kind, v)
}

// ResolveID resolves ref, an id or a suffix of one, against ids: the id itself when
// listed, else the one id ending in ref. Several are an *ArgError (InvalidArgument)
// naming them; none is NotFound. A ref with the kind's prefix, or shorter than
// MinIDSuffix, is returned as it is.
func ResolveID(kind IDKind, arg, ref string, ids []string) (string, error) {
	if !needsResolve(kind, ref) || slices.Contains(ids, ref) {
		return ref, nil
	}
	var matches []string
	for _, id := range ids {
		if strings.HasSuffix(id, ref) {
			matches = append(matches, id)
		}
	}
	noun := idKinds[kind].noun
	switch len(matches) {
	case 1:
		return matches[0], nil
	case 0:
		return "", connect.NewError(connect.CodeNotFound, fmt.Errorf("no %s id ends in %q", noun, ref))
	}
	slices.Sort(matches)
	return "", InvalidArg(arg, "%q is ambiguous: %d %s ids end in it (%s); give more characters",
		ref, len(matches), noun, strings.Join(matches, ", "))
}

// ProjectRefHelp describes a ProjectID arg.
const ProjectRefHelp = "Project id, name, or a path inside it"

// shortIDHint adds to a NotFound err that an id suffix needs MinIDSuffix characters,
// when an id arg was given a shorter value without its kind's prefix ("5b6"), which
// resolution passed through as if it were a whole id.
func shortIDHint(specs []ArgSpec, a Args, err error) error {
	if connect.CodeOf(err) != connect.CodeNotFound {
		return err
	}
	for _, s := range specs {
		v := a.String(s.Name)
		if len(idKinds[s.ID].prefixes) == 0 || !a.Given(s.Name) || v == "" || len(v) >= MinIDSuffix || whole(s.ID, v) {
			continue
		}
		return connect.NewError(connect.CodeNotFound, hinted{err, fmt.Sprintf(" (an id suffix needs at least %d characters)", MinIDSuffix)})
	}
	return err
}

// hinted is err with a hint after its message; it unwraps to err.
type hinted struct {
	err  error
	hint string
}

func (h hinted) Error() string {
	var ce *connect.Error
	if errors.As(h.err, &ce) {
		return ce.Message() + h.hint
	}
	return h.err.Error() + h.hint
}

func (h hinted) Unwrap() error { return h.err }

// IDHelp is the description suffix of an id arg: "id or unique suffix".
const IDHelp = " (or a unique suffix of 4+ characters)"

// ThreadLister lists the threads (api.Thread).
type ThreadLister interface {
	List(context.Context, *connect.Request[v1.ListThreadsRequest]) (*connect.Response[v1.ListThreadsResponse], error)
}

// ResolveThread is the id of the thread that ref names, its id or the end of one, as an arg
// of kind ThreadID is resolved. arg names it in errors.
func ResolveThread(ctx context.Context, b ThreadLister, arg, ref string) (string, error) {
	if !needsResolve(ThreadID, ref) {
		return ref, nil
	}
	ids, err := threadIDs(b)(ctx)
	if err != nil {
		return "", err
	}
	return ResolveID(ThreadID, arg, ref, ids)
}

// threadIDs lists every thread's id (archived ones too).
func threadIDs(b ThreadLister) IDLister {
	return func(ctx context.Context) ([]string, error) {
		res, err := b.List(ctx, connect.NewRequest(&v1.ListThreadsRequest{Filter: &v1.ThreadFilter{All: true}}))
		if err != nil {
			return nil, err
		}
		ids := make([]string, len(res.Msg.GetThreads()))
		for i, t := range res.Msg.GetThreads() {
			ids[i] = t.GetId()
		}
		return ids, nil
	}
}

// removedThreadIDs lists the ids of the threads removed within the last day (the
// daemon's tombstones), the fallback of a thread id suffix.
func removedThreadIDs(b ThreadBackend) IDLister {
	return func(ctx context.Context) ([]string, error) {
		res, err := b.List(ctx, connect.NewRequest(&v1.ListThreadsRequest{Filter: &v1.ThreadFilter{All: true, IncludeRemoved: true}}))
		if err != nil {
			return nil, err
		}
		ids := make([]string, len(res.Msg.GetRemoved()))
		for i, t := range res.Msg.GetRemoved() {
			ids[i] = t.GetId()
		}
		return ids, nil
	}
}

// subscriptionIDs lists every wake subscription's id.
func subscriptionIDs(b SubscriptionBackend) IDLister {
	return func(ctx context.Context) ([]string, error) {
		res, err := b.ListSubscriptions(ctx, "")
		if err != nil {
			return nil, err
		}
		ids := make([]string, len(res))
		for i, s := range res {
			ids[i] = s.GetId()
		}
		return ids, nil
	}
}

// terminalIDs lists every terminal's id.
func terminalIDs(b TerminalBackend) IDLister {
	return func(ctx context.Context) ([]string, error) {
		res, err := b.List(ctx)
		if err != nil {
			return nil, err
		}
		ids := make([]string, len(res))
		for i, t := range res {
			ids[i] = t.GetId()
		}
		return ids, nil
	}
}

// runIDs lists every action run the daemon remembers (every project's).
func runIDs(b ActionBackend) IDLister {
	return func(ctx context.Context) ([]string, error) {
		res, err := b.List(ctx, "")
		if err != nil {
			return nil, err
		}
		ids := make([]string, len(res.Runs))
		for i, r := range res.Runs {
			ids[i] = r.GetId()
		}
		return ids, nil
	}
}

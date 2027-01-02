package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"reflect"
	"runtime/debug"
	"slices"
	"strings"
	"unicode/utf8"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/publicvalue"
	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Reader provides one declared read (pluginsdk/pageapi), whose arguments are an A and whose
// value is a V: the declared result, or for OneShotMessage and WatchedMessage a protobuf
// message.
//
// The manager has already checked the arguments against the declaration: there is no unknown
// name, nothing required is missing, and an enum has one of its values. A pageapi.Thread
// among them is the thread of the page's tab, or for an operation on a thread the one that a
// trusted HTML file named. The manager also decides who may read, so a Reader is never told
// who asks, only for a PageBound one how long the page that reads once stays. A panic in a
// Reader fails the call with the code failed.
type Reader[A, V any] interface {
	// Normalize checks what the declaration cannot say and rewrites the arguments to one
	// spelling. Pages whose arguments are then equal share one read and one watch, so two
	// spellings of the same thing must come out the same, and what comes out must be all
	// the result depends on: a thread that does not matter after all is cleared. The text
	// of an error is for the page's author, and its code is invalid unless it has another.
	//
	// An error here ends a watch: the same arguments are wrong again later. (With the code
	// unavailable the page's window asks again.) What may become right by itself, such as a
	// thing that is not there yet, is not for Normalize to refuse.
	Normalize(*A) error
	// Read returns the value. An error with a code (pageapi.Errorf) gives the page that
	// code. The manager limits the time and the size.
	//
	// An error here does not end a watch: the page is told, and gets the next value that is
	// read. Its code decides whether the page keeps the last one until then
	// (pageapi.ErrorCode.KeepsValue), so what is gone, or not for the user to see any more,
	// must be not-found and never failed.
	Read(context.Context, A) (V, error)
}

type openPageKey struct{}

// WithOpenPage says that a read of an operation that is ForOpenPage is a page's, whose page
// ends when the page that asks closes, or may not go on (PageBound).
func WithOpenPage(ctx, page context.Context) context.Context {
	return context.WithValue(ctx, openPageKey{}, page)
}

// openPageOf is the page of WithOpenPage. There is none for a page that nobody keeps open, such
// as one that closed meanwhile.
func openPageOf(ctx context.Context) (context.Context, bool) {
	page, ok := ctx.Value(openPageKey{}).(context.Context)
	return page, ok && page.Err() == nil
}

// PageBound is for the Reader of a value that has more for an open page that reads it once, such
// as an address that works for that page only and until it closes. ForPage adds it to v, the
// value that Read gave, for page, a context that ends with that page. A watch, and a read of a
// caller with no open page, never have it, and a page's read is shared with no other caller.
type PageBound[A, V any] interface {
	ForPage(page context.Context, args A, v V) (V, error)
}

type followedKey struct{}

// Followed reports that a Read is for those who watch the value, so that the Changes bring the
// next one. A source that has news of its value may then give what it has without asking again,
// where one who reads once would want it asked.
func Followed(ctx context.Context) bool { return ctx.Value(followedKey{}) != nil }

// Watcher provides a read that can also be watched.
type Watcher[A, V any] interface {
	Reader[A, V]
	// Changes are the reasons to read again, such as On an event or Every interval. They run
	// while somebody watches these arguments. A read that gives an equal value reaches
	// nobody, so one reason too many costs a read and one too few a stale page. A read that
	// is unavailable is tried again without one. Any other error stays until a change, so the
	// changes include whatever would end it: the thing that is not-found being made.
	Changes(A) []Change
}

// guard runs a provider's code. A panic in it is logged, and this call's failure.
func guard(log *slog.Logger, f func() error) (err error) {
	defer func() {
		if p := recover(); p != nil {
			log.Error("a page operation panicked", "panic", p, "stack", string(debug.Stack()))
			err = fmt.Errorf("%w: %w", ErrFailedPrecondition, pageapi.Errorf(pageapi.Failed, "the operation failed unexpectedly"))
		}
	}()
	return f()
}

// Provider is a declared operation with what answers it. OneShot or Watched makes one from a
// Reader or a Watcher of the declared result, whose fields the compiler then checks, Action
// from an Actor, ByCommand from the app's command of the same name, and ToTab, InWindow or
// ToThread from a Navigator.
type Provider struct {
	op      pageapi.Operation
	message proto.Message
	open    func(pageCall) (pageRead, error)              // a read's
	act     func(*Manager, pageCall) (*PageAction, error) // an action's or a navigation's
	command bool
	fixed   map[string]string
	guard   ThreadGuard // a read's, nil for one that every thread may have
}

// Operation is the one it answers.
func (p Provider) Operation() pageapi.Operation { return p.op }

// Message is an empty message of the type it answers with, nil if it answers with the
// declared type itself.
func (p Provider) Message() proto.Message { return p.message }

// Command reports that the command of the operation's name answers it, and the arguments it
// gets that are not the page's, by their names in the registry.
func (p Provider) Command() (fixed map[string]string, ok bool) { return p.fixed, p.command }

// Parted is for the Reader of a value whose parts cost apart to read, such as a pull request,
// whose row the app knows, whose checks are one request and whose conversations another. Part
// names, from the fields that a call selects, the least part that has them all: "" for the whole
// value. Calls of one part share a read and a watch, and Normalize has given args, so Part sees
// them as the read will. ReadPart and ChangesPart are then Read's and Changes' for that part.
type Parted[A, V any] interface {
	Part(fields []string) string
	ReadPart(ctx context.Context, args A, part string) (V, error)
	ChangesPart(args A, part string) []Change
}

// Namer is for the Reader of a pageapi.Operation that is Fixed only for some arguments. Names
// reports that the normalized args name the value itself. The host keeps no answer to others.
type Namer[A any] interface{ Names(args A) bool }

// ThreadGuard is for the Reader of something that the user's threads are kept from at the command
// line, such as another agent's private notes. CheckThread is an error for the agent of a thread
// that may not have it, "" for an agent of none. The user, who is in no thread, is never asked
// about, and a page or a plugin never gets it (keptFromPages).
type ThreadGuard interface{ CheckThread(thread string) error }

// CallerGuard is for the Reader of something that some callers may not have all of, though
// they may read others of its kind: Ember's chat among the threads (internal/pageop). Keep
// refuses by the call, or gives drop, which takes out of each value what by may not have; nil
// takes out nothing. by is Outside for a page and a plugin. Who drops something shares a read
// with the others who do, apart from those who drop nothing.
type CallerGuard[A, V any] interface {
	Keep(by command.Asker, args A) (drop func(V) V, err error)
}

// CallerKeyed is for a CallerGuard whose drop is not the same for everybody who drops something:
// pr.get's work leaves out the thread of the agent that asks. Only callers with the same key then
// share a read.
type CallerKeyed[A any] interface {
	DropKey(by command.Asker, args A) string
}

// ReaderGuard is for the Reader of something that a thread in a sandbox is kept from by what
// the arguments name, such as the text of a terminal of the user's (pageop terminals.go).
// CheckReaders is an error when one of threads may not have what args name. They are the thread
// of an agent that reads, "" for an agent of none, or the threads that own an HTML page that
// reads. Plugins and the user are never asked about. It is checked for each caller before reads
// are shared, so that a caller never gets what was read for another one.
type ReaderGuard[A any] interface {
	CheckReaders(threads []string, args A) error
}

// FileGuard is for the Reader of an operation on the file of a view's File tab (pageapi.OwnFile),
// such as the user's unsaved text of it. CheckFile is an error when args, normalized, name
// another file than file: the tab's, where its links lead, which the host has from the tab and
// never from the page. It is checked for each call before reads are shared, and a call of any
// other caller is refused before.
type FileGuard[A any] interface {
	CheckFile(file string, args A) error
}

// OneShot provides a read that cannot be watched.
func OneShot[A, R any](op pageapi.ReadOp[A, R], r Reader[A, R]) Provider {
	return provide(op.Operation, r, nil, encodeResult[R](op.Operation))
}

// Watched provides a read that can be watched.
func Watched[A, R any](op pageapi.WatchOp[A, R], w Watcher[A, R]) Provider {
	return provide(op.Operation, w, w.Changes, encodeResult[R](op.Operation))
}

// WatchedJSON is Watched for a large value of which little changes at a time: the Watcher
// writes it itself, from parts it has kept, each written with EncodeResult. The compiler
// cannot hold it to the declared result, so a test of the provider does.
func WatchedJSON[A, R any](op pageapi.WatchOp[A, R], w Watcher[A, json.RawMessage]) Provider {
	return provide(op.Operation, w, w.Changes, func(raw json.RawMessage) (json.RawMessage, error) { return raw, nil })
}

// OneShotMessage provides a read that cannot be watched with one of the app's own protobuf
// messages, written as the app's own clients get it. The compiler cannot hold a message to
// the declared result, so plugintest.CheckProviders does: the two have the same fields.
func OneShotMessage[A, R any, M proto.Message](op pageapi.ReadOp[A, R], r Reader[A, M]) Provider {
	return withMessage[M](provide(op.Operation, r, nil, protoResult[M]))
}

// WatchedMessage is OneShotMessage for a read that can be watched.
func WatchedMessage[A, R any, M proto.Message](op pageapi.WatchOp[A, R], w Watcher[A, M]) Provider {
	return withMessage[M](provide(op.Operation, w, w.Changes, protoResult[M]))
}

func withMessage[M proto.Message](p Provider) Provider {
	var m M
	p.message = m.ProtoReflect().New().Interface()
	return p
}

func protoResult[M proto.Message](m M) (json.RawMessage, error) { return ProtoJSON(m) }

// readKey names what a read returns: everybody with the same key may share it.
type readKey struct{ op, args string }

func keyOf[A any](op pageapi.Operation, normalized A) readKey {
	raw, _ := json.Marshal(normalized) // plain values (the pageapi test)
	return readKey{op.Name, string(raw)}
}

// pageCall is the arguments of one call, and whose they are.
type pageCall struct {
	args string
	// fields are the paths that a read selects (selection), none for the whole value. An action
	// and a navigation have none.
	fields []string
	// plugin is whose page calls, from a tab with this thread or none. Any other page has no
	// plugin, and names the thread it means among args.
	plugin, thread string
	// pageless: there is no page at all (data.go). Such a caller names any thread among args,
	// and thread is what it gets where it names none.
	pageless bool
	// by is who asks when pageless (DataCall.By); a page or a plugin is Outside (keep).
	by command.Asker
	// readers are the threads that the read answers to (ReaderGuard): an agent's, or the owners
	// of an HTML page. None for the user, a plugin and a page that is nobody's.
	readers []string
	// page ends with the open page that reads once (PageBound); nil for a watch and for no page.
	page context.Context
	// file is that of the File tab that a plugin's view draws, where its links lead, for an
	// operation on it (pageapi.OwnFile, FileGuard); "" for anybody else.
	file string
	// grant is the file of that tab that the user showed to its view, which pages may not read,
	// for the reads that take it (grantedReads); nil for none. A read under it is read for that
	// page alone.
	grant fsx.Grant
	// ask: an action that opens its command's dialog in the app (actionCaller.ask), which asks
	// the user for what the call leaves out, as the command takes it (command.Ask).
	ask bool
}

// pageRead is a read with its arguments, ready to run.
type pageRead struct {
	key readKey
	// selection is the caller's own. It is not part of key: who selects something else shares
	// the read.
	selection selection
	log       *slog.Logger
	read      func(context.Context) (json.RawMessage, error)
	changes   func() []Change // nil for a one-shot read
	// unnamed: these arguments do not name the value itself, though those of another call of
	// the operation do, so an answer from before is none (Namer).
	unnamed bool
}

// provide makes the Provider of r. changes is nil for a one-shot read, and encode writes the
// value as the page gets it.
func provide[A, V any](op pageapi.Operation, r Reader[A, V], changes func(A) []Change, encode func(V) (json.RawMessage, error)) Provider {
	threads, _ := r.(ThreadGuard)
	return Provider{op: op, guard: threads, open: func(call pageCall) (pageRead, error) {
		args, err := decodeArgs[A](op, call)
		if err != nil {
			return pageRead{}, err
		}
		if err := r.Normalize(&args); err != nil {
			return pageRead{}, argumentError(err)
		}
		if op.Needs == pageapi.OwnFile {
			g, ok := r.(FileGuard[A])
			if !ok || call.file == "" {
				return pageRead{}, fmt.Errorf("%w: %s is only for a plugin's view of a File tab, of a file that pages may read", ErrFailedPrecondition, op.Name)
			}
			if err := g.CheckFile(call.file, args); err != nil {
				return pageRead{}, argumentError(err)
			}
		}
		if g, ok := r.(ReaderGuard[A]); ok && len(call.readers) > 0 {
			if err := g.CheckReaders(call.readers, args); err != nil {
				return pageRead{}, err
			}
		}
		drop, dropKey, err := keep(r, call, args)
		if err != nil {
			return pageRead{}, argumentError(err)
		}
		n, ok := r.(Namer[A])
		key, read, more := keyOf(op, args), r.Read, changes
		if drop != nil {
			key.args += " kept" + dropKey
		}
		if call.grant != nil {
			key.args += fmt.Sprintf("\x00grant %p", call.grant) // what is read under it is that page's alone
		}
		if b, ok := r.(PageBound[A, V]); ok && call.page != nil {
			key.args += fmt.Sprintf("\x00page %p", call.page) // what is for one page is not another's
			all, page := read, fsx.WithGrant(call.page, call.grant)
			read = func(ctx context.Context, a A) (V, error) {
				v, err := all(ctx, a)
				if err != nil {
					return v, err
				}
				return b.ForPage(page, a, v)
			}
		}
		if p, ok := r.(Parted[A, V]); ok {
			part := p.Part(call.fields)
			key.args += "\x00" + part // who selects another part reads another value
			read = func(ctx context.Context, a A) (V, error) { return p.ReadPart(ctx, a, part) }
			if more != nil {
				more = func(a A) []Change { return p.ChangesPart(a, part) }
			}
		}
		return pageRead{
			key:     key,
			unnamed: ok && !n.Names(args),
			read: func(ctx context.Context) (json.RawMessage, error) {
				v, err := read(fsx.WithGrant(ctx, call.grant), args)
				if err != nil {
					return nil, err
				}
				if drop != nil {
					v = drop(v)
				}
				return encode(v)
			},
			changes: func() []Change {
				if more == nil {
					return nil
				}
				return more(args)
			},
		}, nil
	}}
}

// keep is CallerGuard.Keep for the caller of call, if r has one, with CallerKeyed's key.
func keep[A, V any](r Reader[A, V], call pageCall, args A) (func(V) V, string, error) {
	g, ok := r.(CallerGuard[A, V])
	if !ok {
		return nil, "", nil
	}
	by := call.by
	if !call.pageless {
		by.Outside, by.Plugin = true, call.plugin
	}
	drop, err := g.Keep(by, args)
	var key string
	if k, ok := r.(CallerKeyed[A]); ok && drop != nil {
		key = "\x00" + k.DropKey(by, args)
	}
	return drop, key, err
}

// argumentError is a Normalize error as a refusal. It ends a watch, except one that nobody can
// check now, which the page's window asks for again.
func argumentError(err error) error {
	if coded := (*pageapi.Error)(nil); errors.As(err, &coded) && coded.Code.Retried() {
		return fmt.Errorf("%w: %w", ErrUnavailable, err)
	}
	return fmt.Errorf("%w: %w", ErrInvalidArgument, err)
}

// open is a call of the operation p answers, ready to run.
func (m *Manager) open(p Provider, call pageCall) (r pageRead, err error) {
	s, err := selectionOf(p.op, call.fields)
	if err != nil {
		return pageRead{}, err
	}
	log := m.log.With("operation", p.op.Name)
	err = guard(log, func() (err error) {
		r, err = p.open(call)
		return err
	})
	r.log, r.selection = log, s
	return r, err
}

// decodeArgs checks a page's argument object against the declaration: its exact names, their
// types, values and limits, and that the required ones are there. Nothing is null.
func decodeArgs[A any](op pageapi.Operation, call pageCall) (A, error) {
	var args A
	declared := op.OutsideArgs()
	switch {
	case call.plugin != "":
		declared = op.Args()
	case call.pageless:
		declared = op.CallerArgs()
	}
	raw := call.args
	fields, err := argFields(op.Name, raw, declared, op.SentLimit())
	if err != nil {
		return args, err
	}
	for _, f := range declared {
		value, ok := fields[f.Name]
		if !ok {
			if !f.Optional && !call.ask {
				return args, fmt.Errorf("%w: %s needs %q", ErrInvalidArgument, op.Name, f.Name)
			}
			continue
		}
		if err := checkField(op.Name, f.Name, value, f); err != nil {
			return args, err
		}
	}
	if err := json.Unmarshal([]byte(raw), &args); err != nil {
		return args, fmt.Errorf("%w: invalid %s arguments", ErrInvalidArgument, op.Name)
	}
	thread := pageapi.ThreadOf(&args)
	named := op.NamesThread()
	if thread != nil && (call.plugin != "" && !named || *thread == "") {
		*thread = pageapi.Thread(call.thread) // "" for a trusted file
	}
	if (named || op.Needs == pageapi.LinkedThread) && (thread == nil || *thread == "") {
		return args, fmt.Errorf("%w: %s needs a thread", ErrInvalidArgument, op.Name)
	}
	return args, nil
}

// argFields are the members of a page's argument object, all of them declared. Together they
// are at most pageapi.SharedArgs, beside which each text with a Max has room of its own; with
// sent (pageapi.Operation.SentLimit), they are at most that, as they came.
func argFields(op, raw string, declared []pageapi.Field, sent int) (map[string]json.RawMessage, error) {
	limit, own := pageapi.SharedArgs, []string{}
	for _, f := range declared {
		if f.Max > 0 {
			limit, own = limit+6*f.Max, append(own, f.Name)
		}
	}
	if sent > 0 {
		limit = sent
	}
	var fields map[string]json.RawMessage
	switch {
	case len(raw) > limit:
		return nil, fmt.Errorf("%w: expected an argument object of at most %d KiB", ErrInvalidArgument, limit>>10)
	case !json.Valid([]byte(raw)):
		return nil, fmt.Errorf("%w: the arguments are not valid JSON", ErrInvalidArgument)
	case json.Unmarshal([]byte(raw), &fields) != nil || fields == nil:
		return nil, fmt.Errorf("%w: the arguments are not a JSON object", ErrInvalidArgument)
	}
	shared := len(raw)
	for _, name := range own {
		shared -= len(fields[name])
	}
	if sent == 0 && shared > pageapi.SharedArgs {
		return nil, fmt.Errorf("%w: the arguments other than %s exceed %d KiB", ErrInvalidArgument, strings.Join(own, " and "), pageapi.SharedArgs>>10)
	}
	names := pageapi.Names(declared)
	for name := range fields {
		if !slices.Contains(names, name) {
			return nil, fmt.Errorf("%w: %s does not accept %q", ErrInvalidArgument, op, name)
		}
	}
	return fields, nil
}

// checkField is checkArg for an argument or a member as it is declared: with its limits, and
// if it is optional. One of a fixed set of words may then also be "", as a form's empty choice
// gives it, and means none.
func checkField(op, name string, raw json.RawMessage, f pageapi.Field) error {
	if f.Optional && string(raw) == `""` && pageapi.Values(f.Type) != nil {
		return nil
	}
	if err := checkArg(op, name, raw, f.Type); err != nil {
		return err
	}
	if f.Min != nil {
		// As a whole number of any size: one that the declared type takes but an int32 does not
		// must not pass unchecked.
		var n int64
		if json.Unmarshal(raw, &n) != nil {
			return fmt.Errorf("%w: invalid %s argument %q: expected a whole number", ErrInvalidArgument, op, name)
		}
		if n < int64(*f.Min) {
			return fmt.Errorf("%w: invalid %s argument %q: expected at least %d", ErrInvalidArgument, op, name, *f.Min)
		}
	}
	if text := ""; f.Max > 0 && json.Unmarshal(raw, &text) == nil && utf8.RuneCountInString(text) > f.Max {
		return fmt.Errorf("%w: invalid %s argument %q: expected at most %d characters", ErrInvalidArgument, op, name, f.Max)
	}
	return nil
}

// checkArg holds one argument to its declared type: a plain value, a list of strings, or an
// object of plain values, whose names are as strict as the arguments' own.
func checkArg(op, name string, raw json.RawMessage, t reflect.Type) error {
	if t.Kind() == reflect.Pointer {
		t = t.Elem() // one that may be left out
	}
	v := reflect.New(t)
	if err := decodeArg(op, name, raw, v.Interface()); err != nil {
		return err
	}
	if values := pageapi.Values(t); values != nil && !slices.Contains(values, v.Elem().String()) {
		return fmt.Errorf("%w: invalid %s argument %q: expected one of %q", ErrInvalidArgument, op, name, values)
	}
	switch t.Kind() {
	case reflect.Slice:
		var items []json.RawMessage
		if err := decodeArg(op, name, raw, &items); err != nil {
			return err
		}
		for i, item := range items {
			if err := checkArg(op, fmt.Sprintf("%s[%d]", name, i), item, t.Elem()); err != nil {
				return err
			}
		}
	case reflect.Struct:
		declared := pageapi.Fields(t)
		fields, err := argFields(op+" "+name, string(raw), declared, 0)
		if err != nil {
			return err
		}
		for _, f := range declared {
			value, ok := fields[f.Name]
			if !ok && !f.Optional {
				return fmt.Errorf("%w: %s argument %q needs %q", ErrInvalidArgument, op, name, f.Name)
			}
			if ok {
				if err := checkField(op, name+"."+f.Name, value, f); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

func decodeArg(op, name string, raw json.RawMessage, into any) error {
	if string(raw) == "null" || json.Unmarshal(raw, into) != nil {
		return fmt.Errorf("%w: invalid %s argument %q", ErrInvalidArgument, op, name)
	}
	return nil
}

// ReadErrorCode is the code a page gets beside the text of a failed read or watch.
func ReadErrorCode(err error) pageapi.ErrorCode {
	var coded *pageapi.Error
	switch {
	case errors.As(err, &coded):
		return coded.Code
	case errors.Is(err, ErrInvalidArgument):
		return pageapi.Invalid
	case errors.Is(err, ErrNotFound):
		return pageapi.NotFound
	case errors.Is(err, context.DeadlineExceeded):
		return pageapi.Timeout
	case errors.Is(err, ErrUnavailable), errors.Is(err, ErrClosed):
		return pageapi.Unavailable
	case errors.As(err, new(staleVersionError)):
		// The page's run changed under the call, as for a moment after a restart: it may go again.
		return pageapi.Unavailable
	}
	if c, ok := refuse.Code(err); ok {
		return c
	}
	if errors.Is(err, ErrFailedPrecondition) {
		return pageapi.NotApplicable // a refusal that says nothing closer (internal/refuse)
	}
	return pageapi.Failed
}

// ServiceErrorCode is what the error of one of the app's services means to a page. GitHub answers
// the same for what does not exist and what the user may not see.
func ServiceErrorCode(err error) pageapi.ErrorCode {
	if c, ok := refuse.Code(err); ok {
		return c
	}
	if ce := (*connect.Error)(nil); errors.As(err, &ce) {
		if c, ok := refuse.WireCode(ce); ok {
			return c
		}
	}
	switch connect.CodeOf(err) {
	case connect.CodeFailedPrecondition:
		// A refusal that says nothing closer is one that the same call always gets
		// (internal/refuse): one that may pass says so.
		return pageapi.NotApplicable
	case connect.CodeInvalidArgument:
		return pageapi.Invalid
	case connect.CodeNotFound, connect.CodePermissionDenied:
		return pageapi.NotFound
	case connect.CodeUnavailable, connect.CodeResourceExhausted:
		return pageapi.Unavailable
	case connect.CodeDeadlineExceeded:
		return pageapi.Timeout
	}
	return pageapi.Failed
}

// kinds are what Go errors start with to say what sort of failure they are, this store's, the
// commands' and those of a service's error ("not_found").
var kinds = func() []string {
	out := []string{command.ErrInvalidArgs.Error()}
	for _, err := range []error{ErrInvalidArgument, ErrFailedPrecondition, ErrNotFound, ErrUnavailable, ErrPluginRefused} {
		out = append(out, err.Error())
	}
	for code := connect.CodeCanceled; code <= connect.CodeUnauthenticated; code++ {
		out = append(out, code.String())
	}
	return out
}()

// PageErrorText is what a page is told of a failure: the sentence alone, since a page may show
// it to the user. What sort of failure it is, which an error's text starts with, is the code's
// to say (ReadErrorCode). A log and the app's own clients get the error as it is.
func PageErrorText(err error) string {
	text := err.Error()
	for cut := true; cut; {
		cut = false
		for _, kind := range kinds {
			if rest, ok := strings.CutPrefix(text, kind+": "); ok {
				text, cut = rest, true
			}
		}
	}
	if text == context.DeadlineExceeded.Error() {
		return "it took too long"
	}
	return text
}

// ProtoJSON is a message as a page gets it: every field, also one with its zero value, with the
// enums in the words of the public contract, and always the same bytes for the same message, so
// that equal values compare equal.
func ProtoJSON(m proto.Message) (json.RawMessage, error) { return publicvalue.JSON(m) }

// operations are pageapi's by name, or a test's own.
func operations(ops []pageapi.Operation) map[string]pageapi.Operation {
	out := make(map[string]pageapi.Operation, len(ops))
	for _, op := range ops {
		out[op.Name] = op
	}
	return out
}

// byName is the providers of ops by operation. Two for one operation, or one for what no
// provider can answer, is a mistake in the program.
func byName(ops map[string]pageapi.Operation, providers []Provider) (map[string]Provider, error) {
	out := make(map[string]Provider, len(providers))
	for _, p := range providers {
		if op, ok := ops[p.op.Name]; !ok || op != p.op {
			return nil, fmt.Errorf("a provider for %q, which is not declared", p.op.Name)
		}
		// A navigation's result is the navigation's own (ToOwnTab), whatever its command gives.
		if t := p.op.Result(); p.command && p.op.Kind != pageapi.Navigation && t != reflect.TypeFor[pageapi.None]() && t.Kind() != reflect.Pointer {
			return nil, fmt.Errorf("the command %s may have no such result to give: declare it as a pointer", p.op.Name)
		}
		if _, ok := out[p.op.Name]; ok {
			return nil, fmt.Errorf("two providers for %s", p.op.Name)
		}
		out[p.op.Name] = p
	}
	for _, p := range ownProviders {
		if ops[p.op.Name] == p.op {
			out[p.op.Name] = p
		}
	}
	return out, nil
}

// ownProviders are the store's own answers, about a plugin's views and not one of its processes.
var ownProviders = []Provider{openSurface()}

// CheckProviders reports a declared operation that none of these providers answers, or
// that two of them do, so that a declaration without its provider is found by a test.
// plugintest.CheckProviders also checks what they answer with.
func CheckProviders(providers []Provider) error {
	return checkProviders(pageapi.Operations(), providers)
}

// checkProviders is CheckProviders for any declarations.
func checkProviders(ops []pageapi.Operation, providers []Provider) error {
	all, err := byName(operations(ops), providers)
	if err != nil {
		return err
	}
	for _, op := range ops {
		if _, provided := all[op.Name]; !provided {
			return fmt.Errorf("%s has no provider", op.Name)
		}
	}
	return nil
}

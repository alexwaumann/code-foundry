// Package pageapi declares every operation a page can call in Code Foundry: what it is
// for, what it takes and what it returns. A page is an installed plugin's document or an
// HTML file the user trusts; both call these with the page client (view.read, view.watch
// and view.invoke), and nothing that is not declared here is open to them.
//
// Each declaration is one line, with its arguments and result as Go types:
//
//	// PRReviewers is pr.reviewers.
//	var PRReviewers = watch[PRReviewersArgs, ReviewerCandidates](
//		"pr.reviewers", AnyPage, "Who can be asked to review a pull request.")
//
//	type PRReviewersArgs struct {
//		PullRequestTarget
//		Query string `json:"query,omitempty"`
//	}
//
// The JSON tag names the argument, and one without omitempty is required. An optional number
// or bool whose zero is not the same as nothing is a pointer, or nobody could tell the two
// apart. The tags min and max are the limits of a value (Field). Everything else follows from
// the declaration: the TypeScript types and allowlists of the app, its mock and the page SDK
// are generated from it (make gen), and the host checks a page's arguments against it before
// the operation's provider sees them.
//
// A page that reads or watches can select fields of the result, such as "title" and
// "authored.items.checks.state". The host answers with those alone and tells a watch only when
// one of them changed, so a declaration needs nothing for it: every field is in the result, and
// its name and place are what pages write down. Renaming or moving one breaks them: the names
// follow the rules of docs/CONTRACT.md, which cmd/contractlint holds them to.
//
// An operation grants nothing and asks nothing. A page is trusted or it is not, and a
// trusted one may call them all. An action runs from a click and asks the user only if what
// answers it has a question of its own, which the host shows in its dialog.
//
// # What stays
//
// A plugin in Go names a declaration (PRGet), its arguments and its result, so all three are
// under the promise of the module (package pluginsdk), which one major version of it keeps:
//
//   - A declared operation stays, with its Go name, its name, its argument and result types and
//     what it needs. A read that can be watched stays one.
//   - The types stay, with their fields, those fields' types and JSON names, and the words of a
//     closed set. An argument that may be left out may be left out for good.
//   - What is added breaks nobody: an operation, a type, a field, an argument that may be left
//     out, a word. Write the fields' names in a struct literal, and have a default for a word
//     that you do not know.
//   - An operation that the app cannot serve any more keeps its declaration, which then says
//     Deprecated and what to use instead, and every call of it fails with NotApplicable. It goes
//     in the next major version, with the next protocol.
//
// The rest of the package is how the app reads the declarations: Operation, Field and what gives
// them. It is here because the declarations are made of it. No plugin has a use for it, each
// name of it says that it is outside the promise, and any release may change it.
package pageapi

import (
	"cmp"
	"reflect"
	"slices"
	"strings"
	"time"
)

// Kind is what a call does. Outside the promise: only the app uses it.
type Kind string

const (
	// Read returns data and changes nothing.
	Read Kind = "read"
	// Action changes something, or has another app do something. The app's command of the same
	// name answers it, or a provider of its own.
	Action Kind = "action"
	// Navigation takes the user somewhere and changes nothing of theirs: to a tab of the app,
	// or through the window to their browser, their clipboard or a thread they pick.
	Navigation Kind = "navigation"
)

// Needs is what a page must have before it may call an operation.
// Outside the promise: only the app uses it.
type Needs string

const (
	// AnyPage needs nothing more than trust.
	AnyPage Needs = ""
	// LinkedThread acts on one thread, the Thread among its arguments (OnThread). A plugin's
	// page has it from its tab and cannot name another, so without a thread in its tab it
	// does not get the operation. A trusted HTML file has no tab of its own and names the
	// thread itself.
	LinkedThread Needs = "thread"
	// OwnFile works on the file of the File tab that a plugin's view draws, and on no other: what
	// the user typed there and did not save. The host knows the file from the tab, never from the
	// page, and refuses a call that names another. A view of no file does not get it, and
	// neither does a trusted HTML file, which has no tab of its own.
	OwnFile Needs = "file"
	// OwnPlugin is asked by a plugin's page for its plugin, as the plugin's backend asks it, such
	// as a question to the user in the plugin's name. A trusted HTML file does not get it.
	OwnPlugin Needs = "plugin"
)

// PluginPagesOnly reports that only a plugin's page may call the operation: one about its tab's
// file, or one that its plugin asks. A trusted HTML file and a caller without a page do not get it.
func (o Operation) PluginPagesOnly() bool { return o.Needs == OwnFile || o.Needs == OwnPlugin }

// None is the arguments or the result of an operation that has none.
type None struct{}

// Operation is one declared operation, as the app looks at it. The zero value is none. Outside
// the promise: only the app uses it. A plugin gives the declaration (PRDetail) to pluginsdk.Read
// and pluginsdk.Watch, and asks it nothing.
type Operation struct {
	Name string
	Kind Kind
	// Watch: a page can also follow the value as it changes. A Read without it is one-shot.
	Watch bool
	// ForOpenPage: a page's read, not a watch, has more while the page that asked is open, such
	// as an address for that page alone, so the host tells the provider how long that is.
	ForOpenPage bool
	// Fixed: the arguments name the value itself, as a commit's SHA does, so an answer from
	// some seconds ago is as good as a new one. A read that can be watched needs no such
	// promise: its changes say when an answer is outdated. Where an argument that the name
	// needs may be left out, the provider says which calls have it (plugin.Namer).
	Fixed bool
	Needs Needs
	// Doc says what it does, in one line.
	Doc          string
	args, result reflect.Type
	// changes are the reads that an action or a navigation can change, by name (Changes).
	changes string
	// sent is SentLimit.
	sent int
	// takes is Takes.
	takes time.Duration
	// waits is WaitsForUser.
	waits bool
}

// Changes are the watchable reads whose values an action or a navigation can change, by name.
// When one that a page asked for has succeeded, the window waits for the page's watches of
// these, and of no other, to show what changed since it began; one that changes none of them
// resolves at once. Every action and navigation declares them (changes), and the host's tests
// fail when one changes a read that it does not name.
func (o Operation) Changes() []string { return strings.Fields(o.changes) }

// changed is what an action or a navigation declares it can change: watchable reads, by name,
// or none. It is part of each such declaration, so none can leave it out.
type changed struct{ names string }

func changes(names ...string) changed { return changed{strings.Join(names, " ")} }

// ReadOp is a read that cannot be watched, with the types of its arguments and its result.
type ReadOp[A, R any] struct{ Operation }

// WatchOp is a read that can also be watched, with the types of its arguments and its result.
type WatchOp[A, R any] struct{ Operation }

// ActionOp is an action, with the types of its arguments and its result. A result that is a
// pointer may be null: what the action did is done, also when the host cannot tell how it went.
type ActionOp[A, R any] struct{ Operation }

// NavigationOp is a navigation, with the types of its arguments and its result: None, or a
// NavigationResult for one that may say which tab it ended in.
type NavigationOp[A, R any] struct{ Operation }

// NewRead makes a read without declaring it, for the host's own tests: no page has it and
// nothing is generated from it. Outside the promise, as are the three below.
func NewRead[A, R any](name string, needs Needs) ReadOp[A, R] {
	return ReadOp[A, R]{operation[A, R](Operation{Name: name, Kind: Read, Needs: needs})}
}

// NewWatch is NewRead for a read that can also be watched. Outside the promise.
func NewWatch[A, R any](name string, needs Needs) WatchOp[A, R] {
	return WatchOp[A, R]{operation[A, R](Operation{Name: name, Kind: Read, Watch: true, Needs: needs})}
}

// NewAction is NewRead for an action. Outside the promise.
func NewAction[A, R any](name string, needs Needs, changes ...string) ActionOp[A, R] {
	return ActionOp[A, R]{operation[A, R](Operation{Name: name, Kind: Action, Needs: needs, changes: strings.Join(changes, " ")})}
}

// NewNavigation is NewRead for a navigation. Outside the promise.
func NewNavigation[A, R any](name string, needs Needs) NavigationOp[A, R] {
	return NavigationOp[A, R]{operation[A, R](Operation{Name: name, Kind: Navigation, Needs: needs})}
}

func operation[A, R any](op Operation) Operation {
	op.args, op.result = reflect.TypeFor[A](), reflect.TypeFor[R]()
	return op
}

var declared = map[string]Operation{}

// duplicates are the names declared twice, for the package's test.
var duplicates []string

func declare[A, R any](op Operation) Operation {
	op = operation[A, R](op)
	if _, ok := declared[op.Name]; ok {
		duplicates = append(duplicates, op.Name)
	}
	declared[op.Name] = op
	return op
}

func read[A, R any](name string, needs Needs, doc string) ReadOp[A, R] {
	return ReadOp[A, R]{declare[A, R](Operation{Name: name, Kind: Read, Needs: needs, Doc: doc})}
}

func readFixed[A, R any](name string, needs Needs, doc string) ReadOp[A, R] {
	return ReadOp[A, R]{declare[A, R](Operation{Name: name, Kind: Read, Fixed: true, Needs: needs, Doc: doc})}
}

func watch[A, R any](name string, needs Needs, doc string) WatchOp[A, R] {
	return WatchOp[A, R]{declare[A, R](Operation{Name: name, Kind: Read, Watch: true, Needs: needs, Doc: doc})}
}

func watchForOpenPage[A, R any](name string, needs Needs, doc string) WatchOp[A, R] {
	return WatchOp[A, R]{declare[A, R](Operation{Name: name, Kind: Read, Watch: true, ForOpenPage: true, Needs: needs, Doc: doc})}
}

// action declares an action. more says more of it, such as how long it takes (takes).
func action[A, R any](name string, needs Needs, c changed, doc string, more ...func(*Operation)) ActionOp[A, R] {
	op := Operation{Name: name, Kind: Action, Needs: needs, Doc: doc, changes: c.names}
	for _, f := range more {
		f(&op)
	}
	return ActionOp[A, R]{declare[A, R](op)}
}

// carryingAction is action for one that carries a file's contents: its call takes what such a
// call carries (CarriedArgs, SentLimit).
func carryingAction[A, R any](name string, needs Needs, c changed, doc string, more ...func(*Operation)) ActionOp[A, R] {
	return action[A, R](name, needs, c, doc, append([]func(*Operation){func(op *Operation) { op.sent = CarriedArgs }}, more...)...)
}

func navigation[A, R any](name string, needs Needs, c changed, doc string) NavigationOp[A, R] {
	return NavigationOp[A, R]{declare[A, R](Operation{Name: name, Kind: Navigation, Needs: needs, Doc: doc, changes: c.names})}
}

// Lookup is the operation of that name. Outside the promise: only the app uses it.
func Lookup(name string) (Operation, bool) {
	op, ok := declared[name]
	return op, ok
}

// Operations are all of them, by name. Outside the promise: only the app uses it.
func Operations() []Operation {
	out := make([]Operation, 0, len(declared))
	for _, op := range declared {
		out = append(out, op)
	}
	slices.SortFunc(out, func(a, b Operation) int { return cmp.Compare(a.Name, b.Name) })
	return out
}

// Prefetch reports that a page may ask for the value ahead of the read that needs it: the host
// can tell whether the answer still holds when that read comes.
func (o Operation) Prefetch() bool {
	return o.Kind == Read && (o.Watch || o.Fixed) && !o.PluginPagesOnly()
}

// Args are the arguments a plugin's page gives, in the order they are declared. A Thread is
// not one of them, since the host has it, unless any page may name one (NamesThread).
func (o Operation) Args() []Field { return o.arguments(false) }

// OutsideArgs are the arguments of a page that is not a plugin's: Args, and for an operation
// on a thread the thread. The types for authors are written from these, where the thread is
// optional since a plugin's page leaves it out; the host requires it of any other page.
func (o Operation) OutsideArgs() []Field { return o.arguments(o.Needs == LinkedThread) }

// NamesThread reports that the operation is on one thread and that every page may name any: a
// plugin's page gets its tab's only for one that it leaves out.
func (o Operation) NamesThread() bool {
	return o.Needs == AnyPage && slices.ContainsFunc(Fields(o.args), func(f Field) bool { return f.Type == reflect.TypeFor[Thread]() && !f.Optional })
}

func (o Operation) arguments(thread bool) []Field {
	var out []Field
	for _, f := range Fields(o.args) {
		if f.Type == reflect.TypeFor[Thread]() {
			if !thread && !o.NamesThread() {
				continue
			}
			f.Optional = true
		}
		out = append(out, f)
	}
	return out
}

// SharedArgs is how many bytes of JSON the arguments of a call may have together. A text with
// a Max is not among them. Outside the promise: only the app uses it.
const SharedArgs = 8 << 10

// SentArgs is the most bytes of JSON that one call's arguments take as they are sent: what a
// page's bridge passes on of any call but one that carries a file's contents (CarriedArgs).
// Outside the promise: only the app uses it.
const SentArgs = 392 << 10

// CarriedArgs is the most bytes of JSON that the arguments of an action that carries a file's
// contents take (file.edit, file.write): the 1 MiB that the app edits and writes at once, however
// JSON escapes it (a character takes up to six, \u0007), and SharedArgs for the rest. The action
// holds the text itself to that 1 MiB. Outside the promise: only the app uses it.
const CarriedArgs = SharedArgs + 6<<20

// ArgsLimit is how many bytes of JSON the operation's arguments may have at most: SharedArgs,
// and the longest of each text that has a Max. A character takes up to six (\u0007). An action
// that carries a file's contents has SentLimit instead.
func (o Operation) ArgsLimit() int {
	if o.sent > 0 {
		return o.sent
	}
	limit := SharedArgs
	for _, f := range o.OutsideArgs() {
		limit += 6 * f.Max
	}
	return limit
}

// CallTime is how long the host gives a page's call of an action or a navigation, unless the
// operation takes longer (Takes). The user's answer to a question that it asks first is not
// counted. Outside the promise: only the app uses it.
const CallTime = 15 * time.Second

// UserWait is the longest that an operation waits for the user's answer in a dialog of the Mac's,
// the place they pick in the save dialog: what the app keeps of the call may stay that long after
// the page left. The app's own dialogs and questions wait as long as the user takes. Outside the
// promise: only the app uses it.
const UserWait = 10 * time.Minute

// Takes is how long a call of the action may take, where that is more than CallTime: the most
// that its own work is given, such as a clone's or a push's, with the wait for its turn. 0 is
// CallTime. Past it the call ends, and what the action started either stopped and was undone, or
// goes on to its end and says so (Running). Outside the promise: only the app uses it.
func (o Operation) Takes() time.Duration { return o.takes }

// WaitsForUser: the call waits for the user's answer, as long as they take, and has no time of
// its own (Takes): a question in the app's own dialog. Outside the promise: only the app uses it.
func (o Operation) WaitsForUser() bool { return o.waits }

// waitsForUser says that an action waits for the user (WaitsForUser).
func waitsForUser(op *Operation) { op.waits = true }

// sends says how many bytes of JSON a call of an action may send as its arguments (SentLimit), past
// SharedArgs.
func sends(n int) func(*Operation) {
	return func(op *Operation) { op.sent = n }
}

// takes says how long an action takes (Takes).
func takes(d time.Duration) func(*Operation) {
	return func(op *Operation) { op.takes = d }
}

// SentLimit is, for an action that carries a file's contents or many rows, how many bytes of JSON
// its arguments may have together as they are sent (CarriedArgs, or SentArgs for picker.show's
// rows), and 0 for any other. Its texts have no Max: what
// counts is the call, and not the worst that JSON's escapes could make of each text, so that a
// page writes as much plain text at once as the call carries. Outside the promise: only the app
// uses it.
func (o Operation) SentLimit() int { return o.sent }

// Names are the fields' names. Outside the promise: only the app uses it.
func Names(fields []Field) []string {
	out := make([]string, len(fields))
	for i, f := range fields {
		out[i] = f.Name
	}
	return out
}

// ArgsType is the struct type that declares Args.
func (o Operation) ArgsType() reflect.Type { return o.args }

// Result is the type whose JSON the operation returns: these fields and no others.
func (o Operation) Result() reflect.Type { return o.result }

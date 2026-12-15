// Package pageapi declares every operation a page can call in Code Foundry: what it is
// for, what it takes and what it returns. A page is an installed plugin's document or an
// HTML file the user trusts; both call these with the page client (view.read, view.watch
// and view.invoke), and nothing that is not declared here is open to them.
//
// Each declaration is one line, with its arguments and result as Go types:
//
//	// PRBranch is pr.branch.
//	var PRBranch = watch[PRBranchArgs, GetBranchPullRequestsResponse](
//		"pr.branch", AnyPage, "The user's pull requests for one branch.")
//
//	type PRBranchArgs struct {
//		Repo   string `json:"repo"`
//		Branch string `json:"branch"`
//	}
//
// The JSON tag names the argument, and one without omitempty is required. Everything else
// follows from the declaration: the TypeScript types and allowlists of the app, its mock
// and the page SDK are generated from it (make gen), and the host checks a page's
// arguments against it before the operation's provider sees them.
//
// An operation grants nothing and asks nothing. A page is trusted or it is not, and a
// trusted one may call them all. An action runs from a click and asks the user only if its
// command has a confirmation of its own, which the host shows in its dialog.
package pageapi

import (
	"cmp"
	"reflect"
	"slices"
)

// Kind is what a call does.
type Kind string

const (
	// Read returns data and changes nothing.
	Read Kind = "read"
	// Action runs the command of the same name, which asks the user first if it has a
	// confirmation of its own.
	Action Kind = "action"
	// Navigation opens a tab, or hands the user over to the window.
	Navigation Kind = "navigation"
)

// Needs is what a page must have before it may call an operation.
type Needs string

const (
	// AnyPage needs nothing more than trust.
	AnyPage Needs = ""
	// LinkedThread acts on one thread. A plugin's page has it from its tab and cannot name
	// another, so without a thread in its tab it does not get the operation. A trusted HTML
	// file has no tab of its own and names the thread with the argument id (ThreadID).
	LinkedThread Needs = "thread"
	// InstalledPlugin works on the plugin itself, so a trusted HTML file does not get it.
	InstalledPlugin Needs = "plugin"
)

// ThreadID is the argument that names the thread of a LinkedThread operation, for a page
// that is not a plugin's.
const ThreadID = "id"

// None is the arguments or the result of an operation that has none.
type None struct{}

// Operation is one declared operation. The zero value is none.
type Operation struct {
	Name string
	Kind Kind
	// Watch: a page can also follow the value as it changes. A Read without it is one-shot.
	Watch bool
	Needs Needs
	// Doc says what it does, in one line.
	Doc          string
	args, result reflect.Type
}

// ReadOp is a declared read that cannot be watched, with its arguments' type.
type ReadOp[A any] struct{ Operation }

// WatchOp is a declared read that can also be watched, with its arguments' type.
type WatchOp[A any] struct{ Operation }

var declared = map[string]Operation{}

// duplicates are the names declared twice, for the package's test.
var duplicates []string

func declare[A, R any](op Operation) Operation {
	op.args, op.result = reflect.TypeFor[A](), reflect.TypeFor[R]()
	if _, ok := declared[op.Name]; ok {
		duplicates = append(duplicates, op.Name)
	}
	declared[op.Name] = op
	return op
}

func read[A, R any](name string, needs Needs, doc string) ReadOp[A] {
	return ReadOp[A]{declare[A, R](Operation{Name: name, Kind: Read, Needs: needs, Doc: doc})}
}

func watch[A, R any](name string, needs Needs, doc string) WatchOp[A] {
	return WatchOp[A]{declare[A, R](Operation{Name: name, Kind: Read, Watch: true, Needs: needs, Doc: doc})}
}

func action[A, R any](name string, needs Needs, doc string) Operation {
	return declare[A, R](Operation{Name: name, Kind: Action, Needs: needs, Doc: doc})
}

func navigation[A, R any](name string, needs Needs, doc string) Operation {
	return declare[A, R](Operation{Name: name, Kind: Navigation, Needs: needs, Doc: doc})
}

// Lookup is the operation of that name.
func Lookup(name string) (Operation, bool) {
	op, ok := declared[name]
	return op, ok
}

// Operations are all of them, by name.
func Operations() []Operation {
	out := make([]Operation, 0, len(declared))
	for _, op := range declared {
		out = append(out, op)
	}
	slices.SortFunc(out, func(a, b Operation) int { return cmp.Compare(a.Name, b.Name) })
	return out
}

// Args are the arguments, in the order they are declared.
func (o Operation) Args() []Field { return Fields(o.args) }

// OutsideArgs are the arguments of a page that is not a plugin's: Args, and for an
// operation on a thread the id of it.
func (o Operation) OutsideArgs() []Field {
	if o.Needs != LinkedThread {
		return o.Args()
	}
	return append(o.Args(), Field{
		Name: ThreadID, Type: reflect.TypeFor[string](), Optional: true,
		Doc: "The thread. A plugin's page has one from its tab and leaves this out; any other page names it.",
	})
}

// Names are the fields' names.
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

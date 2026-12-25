package command

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"text/tabwriter"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// DataRequest is a read of one of the app's resources.
type DataRequest struct {
	Resource string
	// ArgsJSON is the argument object, "" for none.
	ArgsJSON string
	// Select are the paths of the fields wanted, none for all of them.
	Select []string
	// ThreadID is the thread that the caller is about, for a resource that takes one when
	// ArgsJSON names none.
	ThreadID string
	// By is who asks, for a resource that threads are kept from.
	By Asker
}

// Asker is who reads. The zero one is the user.
type Asker struct {
	// Agent: a Claude that the daemon started, which is never the user, also when it is of no
	// thread (Context.Agent).
	Agent bool
	// Thread is the thread that asks.
	Thread string
	// Outside: a page or a plugin, by way of a command. It is never the user, also when it is
	// about no thread, and is kept from what threads other than Ember's are kept from.
	Outside bool
}

type askerKey struct{}

// AskerFrom is who runs the command whose ctx this is (Invoke), for what is kept from some
// callers below the commands, such as Ember's chat in internal/api. ok is false for a call that
// no command makes.
func AskerFrom(ctx context.Context) (by Asker, ok bool) {
	by, ok = ctx.Value(askerKey{}).(Asker)
	return by, ok
}

// dataAsker is who reads for c: Outside for a page and a plugin, and for a call that names no
// origin (OriginUnknown), which is taken for neither the app nor a CLI.
func (c Context) dataAsker() Asker {
	outside := c.Origin == OriginPage || c.Origin == OriginPlugin || c.Origin == OriginUnknown
	return Asker{Agent: c.Agent, Thread: c.CallerThreadID, Outside: !c.Agent && outside}
}

// DataBackend reads the resources that pages and plugins read (pluginsdk/pageapi).
type DataBackend interface {
	ReadData(ctx context.Context, q DataRequest) (json.RawMessage, error)
}

// SelectPaths are the paths in a --select: separated by commas, or given as several flags.
func SelectPaths(v string) []string {
	var out []string
	for _, path := range strings.FieldsFunc(v, func(r rune) bool { return r == ',' || r == '\n' }) {
		if path = strings.TrimSpace(path); path != "" {
			out = append(out, path)
		}
	}
	return out
}

const selectDescription = `Only these fields of the result, as dotted paths separated by commas: pullRequest.title,commit.commits.items.sha. A path goes through a list, and one to an object takes it whole`

func dataArgs() []ArgSpec {
	return []ArgSpec{
		{Name: "resource", Type: String, Required: true, Positional: true, Description: "Its name (code-foundry data list)"},
		{Name: "args", Type: String, Description: `Its arguments as a JSON object, e.g. {"repo":"o/r","number":7}. A thread that it takes and they leave out is yours`},
		{Name: "select", Type: String, Repeatable: true, Description: selectDescription},
	}
}

// RegisterData registers data.*: what pages and plugins read of the app's data, for agents and
// scripts. b nil makes data.read fail. It is also where a command with the name of a read gets
// its --json (SetData).
func RegisterData(r *Registry, b DataBackend) error {
	if b != nil {
		r.SetData(b)
	}
	return r.RegisterAll(
		Command{
			Name: "data.list", Title: "List Data", Category: "Data", ReadOnly: true, NoPalette: true, NoKeybinding: true, JSON: reflect.TypeFor[DataResourceList](),
			Description: "List the app's data that data read and data watch give: each resource with its arguments (an optional one in brackets) " +
				"and whether it can be watched. With a resource's name, say what each argument is; with --paths also the fields that --select can name.",
			Args: []ArgSpec{
				{Name: "resource", Type: String, Positional: true, Description: "Only this one"},
				{Name: "paths", Type: Bool, Description: "Name the fields of each that --select can name"},
			},
			Run: func(_ context.Context, _ Context, a Args) (Result, error) {
				ops := pageapi.Resources()
				if name := a.String("resource"); name != "" {
					op, err := pageapi.Resource(name, false)
					if err != nil {
						if why := WhyGone(name); why != "" {
							return Result{}, InvalidArg("resource", "%v; %s", err, why)
						}
						return Result{}, InvalidArg("resource", "%v", err)
					}
					ops = []pageapi.Operation{op}
				}
				out := make([]DataResource, len(ops))
				for i, op := range ops {
					out[i] = describeResource(op, a.Bool("paths"))
				}
				return Result{Message: formatResources(out, a.String("resource") != ""), JSON: DataResourceList{Items: out}}, nil
			},
		},
		Command{
			Name: "data.read", Title: "Read Data", Category: "Data", ReadOnly: true, NoPalette: true, NoKeybinding: true, JSON: reflect.TypeFor[ResourceValue](),
			Description: "Read one of the app's resources (code-foundry data list) as JSON: what pages and plugins read, with the same arguments and fields. " +
				"A failure says its code: invalid, not-found, changed, unavailable, too-large, too-many or failed.",
			Args: dataArgs(),
			Asks: r.terminalReadAsk,
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				if b == nil {
					return Result{}, Failed(errors.New("this host has no data to read"))
				}
				data, err := b.ReadData(ctx, DataRequest{Resource: a.String("resource"), ArgsJSON: a.String("args"),
					Select: SelectPaths(a.String("select")), ThreadID: uctx.ActiveThreadID,
					By: uctx.dataAsker()})
				if err != nil {
					return Result{}, err
				}
				var text bytes.Buffer
				if err := json.Indent(&text, data, "", "  "); err != nil {
					return Result{}, fmt.Errorf("%s: %w", a.String("resource"), err)
				}
				return Result{Message: text.String(), JSON: ResourceValue(data)}, nil
			},
		},
		Command{
			Name: "data.watch", Title: "Watch Data", Category: "Data", ReadOnly: true, NoPalette: true, NoKeybinding: true, JSON: reflect.TypeFor[DataWatchLine](),
			Description: "Follow one of the app's resources: print its value as a line of JSON now, and again whenever something in it (or in what --select names) is different, until interrupted. " +
				"Always the whole value, never a difference. It goes on when the daemon restarts. A failure goes to stderr with its code and the watch goes on; " +
				`with --json every line is {"data":…} or {"error":…,"code":…}, and the last value is beside the error as data unless it is gone.`,
			Args: dataArgs(),
			Run: func(context.Context, Context, Args) (Result, error) {
				// The CLI streams DataService.Watch itself.
				return Result{}, Failed(errors.New("data.watch prints in the CLI; a page and a plugin's backend have a watch of their own"))
			},
		},
	)
}

// ResourceValue is what data.read prints, and a line of data.watch has: the value of the
// resource that it is given, which is that resource's result as a page reads it (data.list says
// what each resource is). Which type that is depends on the resource named, so no Go type here
// can be it.
type ResourceValue json.RawMessage

// MarshalJSON is the value as it is.
func (v ResourceValue) MarshalJSON() ([]byte, error) {
	if len(v) == 0 {
		return []byte("null"), nil
	}
	return v, nil
}

// DataWatchLine is a line that data.watch prints with --json: the value, a failure, or both.
type DataWatchLine struct {
	Data  ResourceValue     `json:"data,omitempty" doc:"The resource's value. Beside an error it is the last one, unless it is gone."`
	Error string            `json:"error,omitempty" doc:"Why the watch cannot read it now. The watch goes on."`
	Code  pageapi.ErrorCode `json:"code,omitempty"`
}

// DataResourceList is data.list's --json.
type DataResourceList struct {
	Items []DataResource `json:"items"`
}

// DataResource is one entry of data.list.
type DataResource struct {
	Name  string         `json:"name"`
	Doc   string         `json:"doc"`
	Watch bool           `json:"watch" doc:"data.watch can follow it. false: only data.read reads it."`
	Args  []DataArgument `json:"args"`
	Paths []string       `json:"paths" doc:"With --paths, the fields that --select can name. Empty without it."`
}

// DataArgument is an argument of a resource in data.list.
type DataArgument struct {
	Name     string `json:"name"`
	Type     string `json:"type" doc:"What it is, in words: number, a list of text, one of some values, an object with its members."`
	Optional bool   `json:"optional,omitempty"`
	Doc      string `json:"doc,omitempty"`
}

func describeResource(op pageapi.Operation, paths bool) DataResource {
	out := DataResource{Name: op.Name, Doc: op.Doc, Watch: op.Watch, Args: []DataArgument{}, Paths: []string{}}
	for _, f := range op.CallerArgs() {
		doc := f.Doc
		if f.Type == reflect.TypeFor[pageapi.Thread]() {
			doc = "The thread's id. Yours if left out."
		}
		out.Args = append(out.Args, DataArgument{Name: f.Name, Type: argWords(f.Type), Optional: f.Optional, Doc: doc})
	}
	if paths {
		out.Paths = op.Paths()
	}
	return out
}

// argWords says what an argument of type t is.
func argWords(t reflect.Type) string {
	if values := pageapi.Values(t); values != nil {
		return strings.Join(values, " or ")
	}
	switch t.Kind() {
	case reflect.Pointer:
		return argWords(t.Elem())
	case reflect.Slice:
		return "list of " + argWords(t.Elem())
	case reflect.Struct:
		var members []string
		for _, f := range pageapi.Fields(t) {
			members = append(members, optionalName(f.Name, f.Optional))
		}
		return "{" + strings.Join(members, ", ") + "}"
	case reflect.Int, reflect.Int32:
		return "number"
	}
	return t.Kind().String()
}

func optionalName(name string, optional bool) string {
	if optional {
		return "[" + name + "]"
	}
	return name
}

func formatResources(all []DataResource, one bool) string {
	var sb strings.Builder
	if one {
		for _, r := range all {
			watch := "read and watch"
			if !r.Watch {
				watch = "read only"
			}
			fmt.Fprintf(&sb, "%s (%s): %s\n", r.Name, watch, r.Doc)
			for _, a := range r.Args {
				line := fmt.Sprintf("  %s: %s", optionalName(a.Name, a.Optional), a.Type)
				if a.Doc != "" {
					line += ". " + a.Doc
				}
				sb.WriteString(line + "\n")
			}
			if len(r.Paths) > 0 {
				sb.WriteString("fields:\n")
			}
			for _, p := range r.Paths {
				sb.WriteString("  " + p + "\n")
			}
		}
		return strings.TrimRight(sb.String(), "\n")
	}
	tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
	_, _ = fmt.Fprintln(tw, "NAME\tWATCH\tARGUMENTS\tWHAT")
	for _, r := range all {
		watch := "-"
		if r.Watch {
			watch = "yes"
		}
		var args []string
		for _, a := range r.Args {
			args = append(args, optionalName(a.Name, a.Optional))
		}
		_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\t%s\n", r.Name, watch, cmp.Or(strings.Join(args, ", "), "-"), r.Doc)
		for _, p := range r.Paths {
			_, _ = fmt.Fprintf(tw, "  %s\n", p)
		}
	}
	_ = tw.Flush()
	return strings.TrimRight(sb.String(), "\n")
}

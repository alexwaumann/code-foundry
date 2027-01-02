package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/all"
	"github.com/alexwaumann/code-foundry/internal/pluginproto"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// contract is the declarations, as the rules look at them.
type contract struct {
	enums      []enum
	types      []object
	operations []operation
	commands   []verb
	// facts are the names a plugin's when can use.
	facts []member
}

// decl is where something is declared.
type decl struct {
	name string
	pos  position
}

type position struct {
	file string
	line int
}

func (p position) String() string { return fmt.Sprintf("%s:%d", p.file, p.line) }

// enum is a closed set of values: a type's, a flag's (name "pr.merge --method") or one constant
// of the plugin protocol with those declared beside it.
type enum struct {
	decl
	values []string
	// beside are more values of the set, which are declared, and so reported, on their own.
	beside []string
	// untyped: a constant of the protocol that is not of a type of its own.
	untyped bool
}

// object is a struct that is written as a JSON object.
type object struct {
	decl
	// args: it is what a call takes, or a part of that, and never what one gives.
	args   bool
	fields []member
}

type kind string

const (
	text    kind = "text"
	yesNo   kind = "bool"
	number  kind = "number"
	numeral kind = "a number as text"
	moment  kind = "time"
	bytes   kind = "bytes"
	oneOf   kind = "enum"
	list    kind = "list"
	other   kind = "object"
)

// member is a field, an argument, a flag or a fact.
type member struct {
	decl
	kind     kind
	optional bool
	// arg: somebody gives it, where a result's field is given to them.
	arg bool
	doc string
	// values are those of a oneOf, and typ the name of its type.
	values []string
	typ    string
	// objects: a list of objects, which a command takes as one JSON flag (command.ArgSpec.Shape).
	objects bool
}

type operation struct {
	decl
	args   []member
	result reflect.Type
	// read: it only tells something, and a page may watch it.
	read bool
}

type verb struct {
	decl
	args []flagged
	// json is the declared type of its --json, nil without a declaration.
	json reflect.Type
	// read: it only tells something.
	read bool
}

// flagged is a command's flag.
type flagged struct {
	member
	standard string // its default
	cliOnly  bool
	// filled: what it is called from gives it when it is left out, such as the active thread.
	filled bool
	// positional: it is given by its place, without the flag.
	positional bool
	// ids: a list of ids (command.ArgSpec.IDList), of which a page names one.
	ids bool
}

// noWindows is an Emitter nothing listens to: listing never emits.
type noWindows struct{}

func (noWindows) Emit(*v1.UiIntent) int { return 0 }
func (noWindows) Windows() int          { return 0 }

// load reads what the app declares. root is the repository's, for the source: a declaration
// itself does not know where it is.
func load(root string) (contract, error) {
	l := loader{source: newSource(root), seen: map[reflect.Type]int{}}
	codes := make([]string, len(pageapi.ErrorCodes()))
	for i, code := range pageapi.ErrorCodes() {
		codes[i] = string(code)
	}
	// Every call fails with an ErrorCode, and a result may name one too (UndoRefusal.Code): the
	// type is read once, here, so that it is not its own twin.
	errorCode := reflect.TypeFor[pageapi.ErrorCode]()
	l.seen[errorCode] = -1
	l.out.enums = append(l.out.enums, enum{decl: l.source.typ(errorCode), values: codes})
	for _, op := range pageapi.Operations() {
		l.operation(op)
	}

	reg := command.NewRegistry()
	if err := all.Register(reg, all.Deps{Emitter: noWindows{}}); err != nil {
		return contract{}, err
	}
	for _, c := range reg.List(command.Context{}, true) {
		l.command(c.Command)
	}
	l.settings(settings.StaticFields())
	for _, m := range pluginproto.Methods() {
		l.method(m)
	}
	// plugin.json is what the author of a plugin writes, as a call's arguments are.
	l.typ(reflect.TypeFor[pluginsdk.Manifest](), true)
	// The rest of what the protocol's packages declare, as far as the source tells: the SDK that
	// authors import, and what it shares with the app.
	for _, dir := range []string{"pluginsdk", "pluginsdk/unstable/hostkit"} {
		l.out.enums = append(l.out.enums, l.source.constants(dir)...)
		read := map[string]bool{}
		for t := range l.seen {
			if directory(t) == dir {
				read[t.Name()] = true
			}
		}
		l.out.types = append(l.out.types, l.source.structs(dir, read)...)
	}
	l.out.facts = l.source.keys("internal/store/plugin", "hostFacts")
	if len(l.out.facts) == 0 {
		l.source.errs = append(l.source.errs, errors.New("no facts in internal/store/plugin: where is hostFacts?"))
	}
	return l.out, errors.Join(l.source.errs...)
}

type loader struct {
	source *source
	out    contract
	// seen are the types that are read, with their place in out.types (-1 for an enum).
	seen map[reflect.Type]int
}

func (l *loader) operation(op pageapi.Operation) {
	o := operation{decl: l.source.literal("pluginsdk/pageapi", op.Name), result: op.Result(), read: op.Kind == pageapi.Read}
	for _, f := range op.OutsideArgs() {
		o.args = append(o.args, l.member(o.decl, f, true))
	}
	l.out.operations = append(l.out.operations, o)
	l.typ(op.ArgsType(), true)
	l.typ(op.Result(), false)
}

// settings reads the values of the settings that have a closed set of them. Their keys are the
// settings file's, whose tables and names are spelled as TOML files do, with underscores.
func (l *loader) settings(fields []settings.Field) {
	add := func(key string, values []string) {
		l.out.enums = append(l.out.enums, enum{decl: l.source.literal("internal/store/settings", key), values: values})
	}
	for _, f := range fields {
		switch {
		case f.Type == settings.Enum:
			add(f.Key, f.Enum)
		case f.Key == settings.KeySnoozeEvents:
			add(f.Key, settings.SnoozePullRequestEvents) // its other items name a plugin's
		}
	}
}

// method reads the types of a method of the plugin protocol, which pluginproto.Methods declares.
// What the plugin writes, the params of what it sends and its answers to the host, is held to
// the rules of arguments; what the host writes, to those of results.
func (l *loader) method(m pluginproto.Method) {
	if m.Params != nil {
		l.typ(m.Params, !m.FromHost)
	}
	if m.Result != nil {
		l.typ(m.Result, m.FromHost)
	}
}

func (l *loader) command(c command.Command) {
	v := verb{decl: l.source.literal("internal/command", c.Name), json: c.JSON, read: c.ReadOnly}
	kinds := map[command.ArgType]kind{command.Bool: yesNo, command.Int: number, command.Enum: oneOf, command.Object: other}
	for _, a := range c.Args {
		m := member{decl: v.decl, kind: kinds[a.Type], arg: true, doc: a.Description, values: a.Enum}
		m.name, m.optional = a.Name, !a.Required
		switch {
		case a.Repeatable || a.IDList:
			m.kind = list
		case m.kind == "", a.EnumFunc != nil:
			// The values of an EnumFunc are the user's (their themes): to a caller, any text.
			m.kind = text
		}
		v.args = append(v.args, flagged{
			member: m, standard: a.Default, cliOnly: a.CLIOnly,
			filled:     a.Context != command.NoContext || a.DefaultToThreadEnv || a.DefaultToCwd,
			positional: a.Positional, ids: a.IDList,
		})
		// The values of an EnumFunc are the user's, such as the themes.
		if a.Type == command.Enum && a.EnumFunc == nil {
			d := v.decl
			d.name += " --" + a.Name
			l.out.enums = append(l.out.enums, enum{decl: d, values: a.Enum})
		}
	}
	l.out.commands = append(l.out.commands, v)
	if v.json != nil && undeclared(v.json) == "" {
		l.typ(v.json, false)
	}
}

// typ adds a type and the types of its fields, each once. A type that something gives is a
// result, also where a call takes it back as it was given (a plugin's context).
func (l *loader) typ(t reflect.Type, args bool) {
	for t.Kind() == reflect.Pointer || t.Kind() == reflect.Slice {
		t = t.Elem()
	}
	if i, ok := l.seen[t]; ok {
		if !args && i >= 0 && l.out.types[i].args {
			l.out.types[i].args = false
			for j := range l.out.types[i].fields {
				l.out.types[i].fields[j].arg = false
			}
			for j := range t.NumField() {
				l.typ(t.Field(j).Type, false)
			}
		}
		return
	}
	if values := pageapi.Values(t); values != nil {
		l.seen[t] = -1
		l.out.enums = append(l.out.enums, enum{decl: l.source.typ(t), values: values})
		return
	}
	if t.Kind() != reflect.Struct || t == reflect.TypeFor[time.Time]() || t.Name() == "" {
		return
	}
	i := len(l.out.types)
	l.seen[t] = i
	l.out.types = append(l.out.types, object{decl: l.source.typ(t), args: args})
	var fields []member
	for j := range t.NumField() {
		// An embedded struct is reported as itself.
		if f := t.Field(j); f.IsExported() && (!f.Anonymous || f.Tag.Get("json") != "") {
			for _, field := range pageapi.Fields(reflect.StructOf([]reflect.StructField{f})) {
				if field.Name == "" {
					field.Name = f.Name
				}
				if field.Doc == "" {
					field.Doc = l.source.doc(t, f.Name)
				}
				fields = append(fields, l.member(l.source.field(t, f.Name), field, args))
			}
		}
		l.typ(t.Field(j).Type, args)
	}
	l.out.types[i].fields = fields
}

func (l *loader) member(at decl, f pageapi.Field, arg bool) member {
	m := member{decl: at, kind: kindOf(f.Type), optional: f.Optional, arg: arg, doc: f.Doc}
	m.name = f.Name
	if f.Text {
		m.kind = numeral
	}
	t := bare(f.Type)
	m.values, m.typ = pageapi.Values(t), t.Name()
	m.objects = t.Kind() == reflect.Slice && bare(t.Elem()).Kind() == reflect.Struct
	return m
}

func kindOf(t reflect.Type) kind {
	switch {
	case t.Kind() == reflect.Pointer:
		return kindOf(t.Elem())
	case t == reflect.TypeFor[time.Time]():
		return moment
	case t == reflect.TypeFor[json.RawMessage]():
		// JSON whose shape a plugin's page declares, as it is: no bytes, and nothing to name.
		return other
	case t == reflect.TypeFor[pageapi.SettingData]():
		// A setting's value is a number, a boolean, a text or a list, as the setting's type says.
		return other
	case pageapi.Values(t) != nil:
		return oneOf
	}
	switch t.Kind() {
	case reflect.String:
		return text
	case reflect.Bool:
		return yesNo
	case reflect.Int, reflect.Int32, reflect.Int64, reflect.Float64:
		return number
	case reflect.Slice:
		if t.Elem().Kind() == reflect.Uint8 {
			return bytes
		}
		return list
	}
	return other
}

// undeclared says why t describes no JSON that a script could be written against, or "".
func undeclared(t reflect.Type) string {
	seen := map[reflect.Type]bool{}
	var walk func(reflect.Type) string
	walk = func(t reflect.Type) string {
		if seen[t] || t == reflect.TypeFor[time.Time]() {
			return ""
		}
		seen[t] = true
		if strings.HasSuffix(t.PkgPath(), "/gen/go/codefoundry/v1") {
			return "the protobuf message " + t.Name()
		}
		switch t.Kind() {
		case reflect.Interface, reflect.Map:
			return "a " + t.String()
		case reflect.Pointer, reflect.Slice:
			return walk(t.Elem())
		case reflect.Struct:
			for i := range t.NumField() {
				if why := walk(t.Field(i).Type); why != "" {
					return why
				}
			}
		}
		return ""
	}
	return walk(t)
}

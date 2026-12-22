package pluginproto

import (
	"context"
	"reflect"
	"slices"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// otherForm are the calls of a plugin that are no such method of Host as TestHostMethods
// wants, each with why.
var otherForm = map[string]string{
	hostkit.MethodLog:          "Host.Log is a slog.Logger",
	hostkit.MethodViewUpdate:   "Host.UpdatePage takes a Page, which the host gets as raw JSON to check its size first",
	hostkit.MethodSecretGet:    "Host.Secrets: a value by its key, as a map has it",
	hostkit.MethodSecretSet:    "Host.Secrets",
	hostkit.MethodSecretDelete: "Host.Secrets",
	hostkit.MethodSecretList:   "Host.Secrets",
	hostkit.MethodDataRead:     "Read, typed by its operation",
	hostkit.MethodDataWatch:    "Watch, typed by its operation",
	hostkit.MethodDataNext:     "Watch",
	hostkit.MethodDataUnwatch:  "Watch",
}

// A call of the protocol has one method of Host: it takes a context and the call's params
// struct, and returns its result struct. A field that a call gains then needs no second
// method beside the first, and no signature changes.
func TestHostMethods(t *testing.T) {
	host := reflect.TypeFor[*pluginsdk.Host]()
	ctx, failure := reflect.TypeFor[context.Context](), reflect.TypeFor[error]()
	have := map[reflect.Type][]string{}
	for i := range host.NumMethod() {
		m := host.Method(i)
		in := []reflect.Type{}
		for j := 1; j < m.Type.NumIn(); j++ {
			in = append(in, m.Type.In(j))
		}
		if len(in) == 0 || in[0] != ctx || m.Name == "UpdatePage" {
			continue // what the plugin knows without a call
		}
		have[m.Type] = append(have[m.Type], m.Name)
	}
	for _, m := range Methods() {
		if m.FromHost || otherForm[m.Name] != "" {
			continue
		}
		in, out := []reflect.Type{host, ctx}, []reflect.Type{failure}
		if m.Params != nil {
			in = append(in, m.Params)
		}
		if m.Result != nil {
			out = slices.Insert(out, 0, m.Result)
		}
		want := reflect.FuncOf(in, out, false)
		if len(have[want]) != 1 {
			t.Errorf("%s: want one method %v, have %v", m.Name, want, have[want])
		}
		delete(have, want)
	}
	for sig, names := range have {
		t.Errorf("%v %v: no call of the protocol has these params and this result", names, sig)
	}
}

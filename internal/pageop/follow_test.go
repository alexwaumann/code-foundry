package pageop_test

import (
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// followed are the watches of a page, by operation or by the name a test gave each.
type followed struct {
	t   *testing.T
	m   *plugin.Manager
	chs map[string]<-chan plugin.ResourceSnapshot
	ops map[string]string // the operation of each
	cut map[string]bool   // those with fields selected, which the declaration does not check
}

// follow watches each operation with its arguments. Call it in a synctest bubble. A key may
// add #name to an operation, for a second watch of it.
func follow(t *testing.T, d pageop.Deps, ops map[string]string) *followed {
	t.Helper()
	calls := map[string]plugin.DataCall{}
	for op, args := range ops {
		resource, _, _ := strings.Cut(op, "#")
		calls[op] = plugin.DataCall{Resource: resource, Args: args}
	}
	return followCalls(t, d, calls)
}

// followCalls makes each call, by a name of the test's: one operation several times, with
// other fields selected. Call it in a synctest bubble.
func followCalls(t *testing.T, d pageop.Deps, calls map[string]plugin.DataCall) *followed {
	t.Helper()
	f := &followed{t: t, m: manager(t, d), chs: map[string]<-chan plugin.ResourceSnapshot{}, ops: map[string]string{}, cut: map[string]bool{}}
	for name, call := range calls {
		ch, err := f.m.WatchData(t.Context(), call)
		if err != nil {
			t.Fatal(err)
		}
		f.chs[name], f.ops[name], f.cut[name] = ch, call.Resource, len(call.Select) > 0
	}
	return f
}

// want is what the page got since the last time: a value with each text, or nothing from an
// operation that want does not have. Its result is the values.
func (f *followed) want(when string, want map[string][]string) map[string]string {
	f.t.Helper()
	time.Sleep(time.Second) // past every delay
	synctest.Wait()
	out := map[string]string{}
	for op, ch := range f.chs {
		select {
		case res := <-ch:
			out[op] = told(res)
			declared, _ := pageapi.Lookup(f.ops[op])
			if res.Err == nil && !f.cut[op] {
				if err := plugintest.CheckResult(declared, res.Data, false); err != nil {
					f.t.Errorf("%s: %v", when, err)
				}
			}
		default:
		}
		texts, expected := want[op]
		if got := out[op]; expected != (got != "") {
			f.t.Errorf("%s: %s gave %q, want something: %t", when, op, got, expected)
		}
		for _, text := range texts {
			if !strings.Contains(out[op], text) {
				f.t.Errorf("%s: %s gave %s\nwant %s", when, op, out[op], text)
			}
		}
	}
	return out
}

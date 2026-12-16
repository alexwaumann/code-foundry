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

// followed are the watches of a page, by operation.
type followed struct {
	t   *testing.T
	m   *plugin.Manager
	chs map[string]<-chan plugin.ResourceSnapshot
}

// follow watches each operation with its arguments. Call it in a synctest bubble.
func follow(t *testing.T, d pageop.Deps, ops map[string]string) *followed {
	t.Helper()
	f := &followed{t: t, m: manager(t, d), chs: map[string]<-chan plugin.ResourceSnapshot{}}
	for op, args := range ops {
		ch, err := f.m.WatchData(t.Context(), plugin.DataCall{Resource: op, Args: args})
		if err != nil {
			t.Fatal(err)
		}
		f.chs[op] = ch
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
			declared, _ := pageapi.Lookup(op)
			if res.Err == nil {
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

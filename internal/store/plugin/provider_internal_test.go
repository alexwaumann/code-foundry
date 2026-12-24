package plugin

import (
	"context"
	"encoding/json"
	"math"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"google.golang.org/protobuf/types/known/timestamppb"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// answers is a provider of R that always returns it.
type answers[R any] struct{ value R }

func (answers[R]) Normalize(*pageapi.None) error                   { return nil }
func (a answers[R]) Read(context.Context, pageapi.None) (R, error) { return a.value, nil }

// halves gives a page or a plugin only the first half of its text (CallerGuard).
type halves struct{ answers[string] }

func (halves) Keep(by command.Asker, _ pageapi.None) (func(string) string, error) {
	if !by.Outside {
		return nil, nil
	}
	return func(v string) string { return v[:len(v)/2] }, nil
}

type nowhere struct{}

func (nowhere) Normalize(*pageapi.None) error                          { return nil }
func (nowhere) Find(context.Context, pageapi.None) (ThreadWork, error) { return ThreadWork{}, nil }

// Each declared operation has one provider that can answer it. The table here is the
// test's own: the daemon's is checked where it is made (TestPageProviders).
func TestCheckProviders(t *testing.T) {
	read := func(name string, needs pageapi.Needs) (pageapi.Operation, Provider) {
		op := pageapi.NewRead[pageapi.None, pageapi.None](name, needs)
		return op.Operation, OneShot(op, answers[pageapi.None]{})
	}
	one, byOne := read("test.one", pageapi.AnyPage)
	two, byTwo := read("test.two", pageapi.AnyPage)
	_, byOther := read("test.other", pageapi.AnyPage)
	own, byOwn := read("test.own", pageapi.InstalledPlugin)
	companion, _ := read("companion.status", pageapi.InstalledPlugin)
	act, number := pageapi.NewAction[pageapi.None, pageapi.None]("test.act", pageapi.AnyPage), pageapi.NewAction[pageapi.None, leaf]("test.number", pageapi.AnyPage)
	byAct := ByCommand(act, nil, nil)
	show := pageapi.NewNavigation[pageapi.None, pageapi.None]("test.show", pageapi.AnyPage)
	byShow := ToThread(show, nowhere{})
	ops, all := []pageapi.Operation{one, two, companion, act.Operation, show.Operation, pageapi.SurfaceOpen.Operation}, []Provider{byOne, byTwo, byAct, byShow}
	for _, tc := range []struct {
		want      string
		ops       []pageapi.Operation
		providers []Provider
	}{
		{"", ops, all},
		{"test.two has no provider", ops, []Provider{byOne}},
		{"test.act has no provider", ops, []Provider{byOne, byTwo, byShow}},
		{"test.show has no provider", ops, []Provider{byOne, byTwo, byAct}},
		{"two providers for test.one", ops, []Provider{byOne, byTwo, byOne}},
		{`a provider for "test.other", which is not declared`, ops, append(slices.Clone(all), byOther)},
		{`a provider for "", which is not declared`, ops, append(slices.Clone(all), Provider{})},
		{"a provider for test.own, which is about the plugin that calls: no provider is told which", append(slices.Clone(ops), own), append(slices.Clone(all), byOwn)},
		{"test.own is about the plugin that calls, and the store does not answer it", append(slices.Clone(ops), own), all},
		{"the command test.number may have no such result to give: declare it as a pointer", append(slices.Clone(ops), number.Operation), append(slices.Clone(all), ByCommand(number, nil, nil))},
	} {
		err := checkProviders(tc.ops, tc.providers)
		if got := errorText(err); got != tc.want {
			t.Errorf("got %q, want %q", got, tc.want)
		}
	}
}

func errorText(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

type side string

func (side) Values() []string { return []string{"left", "right"} }

type leaf struct {
	Names []string `json:"names"`
	Side  side     `json:"side"`
}

// A declared result reaches a page as its type says, also where the compiler cannot tell:
// no list is null and no enum has a value of its own.
func TestDeclaredResults(t *testing.T) {
	type Leaf = leaf
	type result struct {
		List  []Leaf  `json:"list"`
		Extra []Leaf  `json:"extra,omitempty"`
		Maybe *Leaf   `json:"maybe"`
		Other side    `json:"other,omitempty"`
		Raw   []byte  `json:"raw"`
		Text  string  `json:"text"`
		Share float64 `json:"share,omitempty"`
	}
	op := pageapi.NewRead[pageapi.None, result]("test.result", pageapi.AnyPage)
	shared := []Leaf{{Side: "left"}, {Side: "right", Names: []string{"a"}}}
	for _, tc := range []struct {
		value     result
		want, err string
	}{
		{result{}, `{"list":[],"maybe":null,"raw":"","text":""}`, ""},
		{result{List: shared, Maybe: &shared[0], Extra: []Leaf{}, Other: "left", Raw: []byte("hi"), Text: "a<b> & c"},
			`{"list":[{"names":[],"side":"left"},{"names":["a"],"side":"right"}],"maybe":{"names":[],"side":"left"},"other":"left","raw":"aGk=","text":"a<b> & c"}`, ""},
		{result{List: []Leaf{{Side: "not_left"}}}, "", `test.result.list[].side is "not_left", not one of ["left" "right"]`},
		{result{Maybe: &Leaf{}}, "", `test.result.maybe.side is "", not one of ["left" "right"]`},
		{result{Other: "up"}, "", `test.result.other is "up", not one of ["left" "right"]`},
		{result{Share: math.Inf(1)}, "", "test.result.share is +Inf, which JSON has no number for"},
	} {
		r, err := OneShot(op, answers[result]{tc.value}).open(pageCall{args: "{}"})
		if err != nil {
			t.Fatal(err)
		}
		got, err := r.read(t.Context())
		if string(got) != tc.want || errorText(err) != tc.err {
			t.Errorf("%+v: %s %v", tc.value, got, err)
		}
		if tc.err != "" && ReadErrorCode(err) != pageapi.Failed {
			t.Errorf("%s: %s", tc.err, ReadErrorCode(err))
		}
	}
	if shared[0].Names != nil {
		t.Error("wrote into the provider's own value")
	}
	if got, want := reflect.TypeOf(result{}), op.Result(); got != want {
		t.Errorf("declared %s", want)
	}
}

// A caller from whose value CallerGuard takes something reads apart from those who get all of
// it, so that whoever opens a shared read first does not decide what the others get.
func TestKeptReadsApart(t *testing.T) {
	p := OneShot(pageapi.NewRead[pageapi.None, string]("test.kept", pageapi.AnyPage), halves{answers[string]{"abcd"}})
	keys := map[string]readKey{}
	for name, call := range map[string]pageCall{
		"user":  {args: "{}", pageless: true},
		"page":  {args: "{}"},
		"agent": {args: "{}", pageless: true, by: command.Asker{Agent: true, Thread: "s-1"}},
	} {
		r, err := p.open(call)
		if err != nil {
			t.Fatal(err)
		}
		got, err := r.read(t.Context())
		want := map[bool]string{true: `"ab"`, false: `"abcd"`}[name == "page"]
		if err != nil || string(got) != want {
			t.Errorf("%s read %s %v, want %s", name, got, err, want)
		}
		keys[name] = r.key
	}
	if keys["page"] == keys["user"] || keys["user"] != keys["agent"] {
		t.Errorf("keys %+v: the page shares a read with those who get all of it", keys)
	}
}

// A typed result is the JSON its type has anywhere, but for what TestDeclaredResults and
// TestResultTimes say.
func TestResultsAreTheirJSON(t *testing.T) {
	type Inner struct {
		A string `json:"a"`
		B bool   `json:"b,omitempty"`
	}
	type result struct {
		Inner
		Count int64   `json:"count,string"`
		Small int32   `json:"small"`
		Share float64 `json:"share"`
		Cost  float64 `json:"cost,omitempty"`
		None  *int32  `json:"none,omitempty"`
		Null  *Inner  `json:"null"`
		Deep  []Inner `json:"deep"`
		Raw   []byte  `json:"raw,omitempty"`
		Kept  Inner   `json:"kept,omitempty"`
		Zero  Inner   `json:"zero,omitzero"`
	}
	n := int32(4)
	for _, v := range []result{
		{Deep: []Inner{}},
		{Inner: Inner{"\"\\\n\x01 é \U0001F63A", true}, Count: 1 << 60, Small: -3, Share: 1.0 / 3, Cost: 1e-7, None: &n, Null: &Inner{A: "x"}, Deep: []Inner{{}, {A: "y"}}, Raw: []byte{0, 255}, Zero: Inner{A: "z"}},
	} {
		want, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		if got, err := encodeResult[result](pageapi.Operation{Name: "test"})(v); err != nil || string(got) != string(want) {
			t.Errorf("got %s %v, want %s", got, err, want)
		}
	}
}

// A time in UTC reads the same in a typed result, in a protobuf message and in an event. One in
// another offset keeps it, as the same instant: readers compare instants.
func TestResultTimes(t *testing.T) {
	type result struct {
		At time.Time `json:"at,omitzero"`
	}
	second := time.Date(2026, 12, 14, 9, 30, 15, 0, time.FixedZone("", 3600))
	for _, at := range []time.Time{{}, second, second.Add(120 * time.Millisecond), second.Add(1500 * time.Microsecond), second.Add(7)} {
		want := "{}"
		if !at.IsZero() {
			raw, err := ProtoJSON(timestamppb.New(at))
			if err != nil {
				t.Fatal(err)
			}
			want = `{"at":` + string(raw) + `}`
		}
		if got, err := encodeResult[result](pageapi.Operation{Name: "test"})(result{at.UTC()}); err != nil || string(got) != want {
			t.Errorf("got %s %v, want %s", got, err, want)
		}
		got, err := encodeResult[result](pageapi.Operation{Name: "test"})(result{at})
		var back result
		if err == nil {
			err = json.Unmarshal(got, &back)
		}
		if err != nil || !back.At.Equal(at) || !at.IsZero() && !strings.HasSuffix(string(got), `+01:00"}`) {
			t.Errorf("got %s %v, want %v in its own offset", got, err, at)
		}
	}
}

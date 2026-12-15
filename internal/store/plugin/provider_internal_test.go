package plugin

import (
	"context"
	"encoding/json"
	"reflect"
	"testing"
	"testing/synctest"
	"time"

	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// answers is a provider of R that always returns it.
type answers[R any] struct{ value R }

func (answers[R]) Normalize(*pageapi.None) error                   { return nil }
func (a answers[R]) Read(context.Context, pageapi.None) (R, error) { return a.value, nil }

// Each declared read has one provider that can answer it. The table here is the test's own:
// the daemon's is checked where it is made (TestPageProviders).
func TestCheckProviders(t *testing.T) {
	read := func(name string, needs pageapi.Needs) (pageapi.Operation, Provider) {
		op := pageapi.NewRead[pageapi.None, pageapi.None](name, needs)
		return op.Operation, OneShot(op, answers[pageapi.None]{})
	}
	one, byOne := read("test.one", pageapi.AnyPage)
	two, byTwo := read("test.two", pageapi.AnyPage)
	old, byOld := read("test.old", pageapi.AnyPage)
	_, byOther := read("test.other", pageapi.AnyPage)
	own, byOwn := read("test.own", pageapi.InstalledPlugin)
	companion, _ := read("companion.status", pageapi.InstalledPlugin)
	action := pageapi.Operation{Name: "test.act", Kind: pageapi.Action}
	ops, all := []pageapi.Operation{one, two, old, companion, action}, []Provider{byOne, byTwo}
	for _, tc := range []struct {
		want      string
		ops       []pageapi.Operation
		providers []Provider
	}{
		{"", ops, all},
		{"test.two has no provider", ops, []Provider{byOne}},
		{"two providers for test.one", ops, []Provider{byOne, byTwo, byOne}},
		{`a provider for "test.other", which is not declared`, ops, append(all[:2:2], byOther)},
		{`a provider for "", which is not declared`, ops, append(all[:2:2], Provider{})},
		{"test.old has a provider and is still one of legacyCommands", ops, append(all[:2:2], byOld)},
		{"a provider for test.own, which is about the plugin that calls: no provider is told which", append(ops[:5:5], own), append(all[:2:2], byOwn)},
		{"test.own is about the plugin that calls, and its actor does not answer it", append(ops[:5:5], own), all},
	} {
		err := checkProviders(tc.ops, tc.providers, []pageapi.Operation{old})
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
		List  []Leaf `json:"list"`
		Extra []Leaf `json:"extra,omitempty"`
		Maybe *Leaf  `json:"maybe"`
		Other side   `json:"other,omitempty"`
		Raw   []byte `json:"raw"`
		Text  string `json:"text"`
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
		{Inner: Inner{"\"\\\n\x01 é \U0001F63A", true}, Count: 1 << 60, Small: -3, None: &n, Null: &Inner{A: "x"}, Deep: []Inner{{}, {A: "y"}}, Raw: []byte{0, 255}, Zero: Inner{A: "z"}},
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

// A time reads the same in a typed result, in a protobuf message and in an event.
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
		if got, err := encodeResult[result](pageapi.Operation{Name: "test"})(result{at}); err != nil || string(got) != want {
			t.Errorf("got %s %v, want %s", got, err, want)
		}
	}
}

// A refresh by hand that ends while an older read is on its way reaches the pages, and the
// older answer does not replace it. Nor is it the last word: what that read may have been
// about is read again.
func TestRefreshDuringARead(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		target := pageapi.PullRequestTarget{Repo: "org/repo", Number: 12}
		gate := make(chan string)
		reads := 0
		r := pageRead{key: keyOf(pageapi.PRDetail.Operation, target), read: func(ctx context.Context) (json.RawMessage, error) {
			reads++
			select {
			case data := <-gate:
				return json.RawMessage(data), nil
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}, changes: func() []Change { return nil }}
		var p resourcePool
		ch, err := p.watch(t.Context(), r, resourceOwner{artifactDocument: "doc"}, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		next := func(want string) {
			t.Helper()
			synctest.Wait()
			select {
			case got := <-ch:
				if got.Err != nil || string(got.Data) != want {
					t.Fatalf("got %s %v, want %s", got.Data, got.Err, want)
				}
			default:
				t.Fatalf("nothing new, want %s", want)
			}
		}
		synctest.Wait()
		p.refreshing(map[string]string{"repo-slug": "Org/Repo", "number": "12"})(&v1.PullRequestDetail{PullRequest: &v1.PullRequest{RepoSlug: "org/repo", Number: 12}})
		fresh, err := ProtoJSON(&v1.GetPullRequestDetailResponse{Detail: &v1.PullRequestDetail{PullRequest: &v1.PullRequest{RepoSlug: "org/repo", Number: 12}}})
		if err != nil {
			t.Fatal(err)
		}
		next(string(fresh))
		gate <- `"from before the refresh"`
		synctest.Wait()
		if len(ch) != 0 {
			t.Fatalf("the older read replaced the refresh: %s", (<-ch).Data)
		}
		if reads != 2 {
			t.Fatalf("%d reads, want another after the refresh", reads)
		}
		gate <- `"newer than the refresh"`
		next(`"newer than the refresh"`)
		time.Sleep(time.Hour)
		if reads != 2 {
			t.Errorf("%d reads, want no more", reads)
		}
	})
}

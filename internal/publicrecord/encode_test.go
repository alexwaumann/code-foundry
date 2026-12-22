package publicrecord

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

type encodeInner struct {
	Tags []string `json:"tags"`
}

type encodeOwn struct{}

func (encodeOwn) MarshalJSON() ([]byte, error) { return []byte(`"own"`), nil }

type encodeOuter struct {
	*encodeInner
	Hidden  string          `json:"-"`
	private string          // left out, as encoding/json does
	Plain   int             // no tag: its Go name
	Raw     json.RawMessage `json:"raw,omitempty"`
	Own     encodeOwn       `json:"own"`
}

func TestEncode(t *testing.T) {
	chicago := time.FixedZone("CST", -6*60*60)
	at := time.Date(2026, 12, 17, 3, 51, 54, 2_100_000, chicago)
	for _, tc := range []struct {
		name    string
		v       any
		want    string
		wantErr bool
	}{
		{name: "nil list", v: struct {
			Items []string `json:"items"`
		}{}, want: `{"items":[]}`},
		{name: "top-level nil list", v: []pageapi.TranscriptItem(nil), want: `[]`},
		{name: "time in its offset, 3, 6 or 9 digits", v: struct {
			At time.Time `json:"at"`
		}{at}, want: `{"at":"2026-12-17T03:51:54.002100-06:00"}`},
		{name: "time in UTC", v: struct {
			At time.Time `json:"at"`
		}{at.UTC()}, want: `{"at":"2026-12-17T09:51:54.002100Z"}`},
		{name: "zero time left out", v: struct {
			At time.Time `json:"at,omitzero"`
		}{}, want: `{}`},
		{name: "embedded pointer", v: encodeOuter{encodeInner: &encodeInner{}, Hidden: "h", private: "p", Plain: 2, Raw: json.RawMessage(`{"a":1}`)},
			want: `{"tags":[],"Plain":2,"raw":{"a":1},"own":"own"}`},
		{name: "nil embedded pointer", v: encodeOuter{}, want: `{"Plain":0,"own":"own"}`},
		{name: "a word its enum has", v: struct {
			Level pageapi.NotificationLevel `json:"level"`
		}{"info"}, want: `{"level":"info"}`},
		{name: "a word its enum has not", v: struct {
			Level pageapi.NotificationLevel `json:"level"`
		}{"loud"}, wantErr: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := Encode(tc.v, "result")
			if tc.wantErr {
				if err == nil {
					t.Fatalf("Encode = %s, want an error", got)
				}
				return
			}
			if err != nil || string(got) != tc.want {
				t.Fatalf("Encode = %s, %v; want %s", got, err, tc.want)
			}
		})
	}
}

// Only a text whose doc says so may be "" (in the tests that ask for it).
func TestEncodeRefusesUnset(t *testing.T) {
	RefuseUnset = true
	defer func() { RefuseUnset = false }()
	for want, v := range map[string]any{
		`{}`: struct {
			Name string `json:"name,omitempty"`
		}{},
		`{"text":""}`: struct {
			Text string `json:"text" doc:"What was written. It can be \"\"."`
		}{},
		"": struct {
			Name string `json:"name" doc:"Empty when it has none."`
		}{},
	} {
		if got, err := Encode(v, "result"); string(got) != want || (err != nil) != (want == "") {
			t.Errorf("Encode = %s, %v; want %q", got, err, want)
		}
	}
}

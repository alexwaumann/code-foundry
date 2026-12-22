package pluginsdk

import (
	"encoding/json"
	"fmt"
	"testing"
)

func TestLogParamsKeepsIntegers(t *testing.T) {
	var p LogParams
	if err := json.Unmarshal([]byte(`{"level":"info","msg":"flagged","attrs":{"run":39128319017,"ratio":0.5,"name":"ci"}}`), &p); err != nil {
		t.Fatal(err)
	}
	if got := fmt.Sprint(p.Attrs["run"], " ", p.Attrs["ratio"], " ", p.Attrs["name"]); got != "39128319017 0.5 ci" {
		t.Errorf("attrs print as %q", got)
	}
	if p.Level != "info" || p.Msg != "flagged" {
		t.Errorf("%+v", p)
	}
}

// A toast without a description is the shape every host knows, so an older host shows it
// as before; the description is a field an older host's decoder drops.
func TestToastParamsWire(t *testing.T) {
	for _, tt := range []struct {
		name string
		p    ToastParams
		want string
	}{
		{"Toast", ToastParams{Level: ToastInfo, Text: "Saved"}, `{"level":"info","text":"Saved"}`},
		{"Toast for an instance", ToastParams{Instance: "i-1", Level: ToastWarning, Text: "Quota low"}, `{"instance":"i-1","level":"warning","text":"Quota low"}`},
		{"success with a description", ToastParams{Level: ToastSuccess, Text: "Note saved", Description: "3 lines"},
			`{"level":"success","text":"Note saved","description":"3 lines"}`},
	} {
		b, err := json.Marshal(tt.p)
		if err != nil || string(b) != tt.want {
			t.Errorf("%s: %s, %v; want %s", tt.name, b, err, tt.want)
		}
	}
}

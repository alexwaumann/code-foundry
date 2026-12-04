package termsave

import (
	"context"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
)

func TestWriteAndLoad(t *testing.T) {
	ctx := context.Background()
	d := New(dbtest.Open(t))
	at := time.UnixMilli(1_700_000_000_000)
	a := Shell{Terminal: "t-a", Labels: map[string]string{"kind": "shell", "thread": "th"}, Cwd: "/x/src", Foreground: "sleep 600", At: at}
	b := Shell{Terminal: "t-b", Labels: map[string]string{"kind": "shell"}, Cwd: "/home", At: at}
	if err := d.Write(ctx, []Shell{a, b}, nil); err != nil {
		t.Fatal(err)
	}
	a.Cwd, a.Foreground = "/x", ""
	if err := d.Write(ctx, []Shell{a}, []string{"t-b", "t-none"}); err != nil {
		t.Fatal(err)
	}
	got, err := d.Load(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || !got["t-a"].Same(a) || !got["t-a"].At.Equal(at) {
		t.Errorf("got %+v, want only %+v", got, a)
	}
	if err := d.Write(ctx, nil, nil); err != nil {
		t.Errorf("an empty write: %v", err)
	}
}

func TestSame(t *testing.T) {
	base := Shell{Terminal: "t", Labels: map[string]string{"kind": "shell"}, Cwd: "/a", Foreground: "x"}
	for _, tc := range []struct {
		name string
		o    Shell
		want bool
	}{
		{"same, another time", Shell{Terminal: "t", Labels: map[string]string{"kind": "shell"}, Cwd: "/a", Foreground: "x", At: time.Now()}, true},
		{"cwd", Shell{Terminal: "t", Labels: base.Labels, Cwd: "/b", Foreground: "x"}, false},
		{"foreground", Shell{Terminal: "t", Labels: base.Labels, Cwd: "/a"}, false},
		{"labels", Shell{Terminal: "t", Labels: map[string]string{"kind": "shell", "slot": "quick"}, Cwd: "/a", Foreground: "x"}, false},
		{"terminal", Shell{Terminal: "u", Labels: base.Labels, Cwd: "/a", Foreground: "x"}, false},
	} {
		if got := base.Same(tc.o); got != tc.want {
			t.Errorf("%s: %v, want %v", tc.name, got, tc.want)
		}
	}
}

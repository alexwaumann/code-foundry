package command_test

import (
	"errors"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/command"
)

type shower struct {
	shown []string
	err   error
}

func (s *shower) Show(tab, file string) error {
	s.shown = append(s.shown, tab+" "+file)
	return s.err
}

// The Show button is the window's: a thread, a page or the CLI that asks shows nothing.
func TestFileShowIsTheWindows(t *testing.T) {
	reg := command.NewRegistry()
	s := &shower{}
	if err := command.RegisterFileShow(reg, s); err != nil {
		t.Fatal(err)
	}
	args := map[string]string{"tab": "t-1", "path": "/h/.npmrc"}
	for _, ctx := range []command.Context{
		{Origin: command.OriginCLI},
		{Thread: "s-1", ActiveView: "thread"},
		{Window: true, ActiveView: "thread", Origin: command.OriginPage},
		{Window: true, ActiveView: "thread", Origin: command.OriginPlugin},
	} {
		if _, err := reg.Invoke(t.Context(), ctx, "file.show", args); err == nil {
			t.Errorf("shown for %+v", ctx)
		}
	}
	window := command.Context{Window: true, ActiveView: "file"}
	if res, err := reg.Invoke(t.Context(), window, "file.show", args); err != nil || res.Message != "shown" {
		t.Fatalf("the window's Show: %+v, %v", res, err)
	}
	s.err = connect.NewError(connect.CodeNotFound, errors.New("the tab shows /h/.netrc now"))
	if _, err := reg.Invoke(t.Context(), window, "file.show", args); connect.CodeOf(err) != connect.CodeNotFound {
		t.Fatalf("a tab that shows another file: %v", err)
	}
	if len(s.shown) != 2 || s.shown[0] != "t-1 /h/.npmrc" {
		t.Errorf("shown %q", s.shown)
	}
}

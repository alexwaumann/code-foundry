package plugin_test

import (
	"context"
	"encoding/json"
	"path/filepath"
	"slices"
	"testing"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/pageop/pageoptest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/windowdialog"
)

// callTime stands for the 15 s a page's call may take, so that the window answers after it.
const callTime = 100 * time.Millisecond

type oneWindow struct{}

func (oneWindow) Front() []string { return []string{"w1"} }
func (oneWindow) Kept() []string  { return []string{"w1"} }

// slowUser is the window in front: it answers the save dialog that a ShowView names with place,
// a while after the page's own time is up.
type slowUser struct {
	dialogs *windowdialog.Dialogs[string]
	place   string
}

func (u slowUser) Emit(i *v1.UiIntent) int {
	if v := i.GetShowView(); v.GetName() == command.ViewSaveAs {
		id, window := v.GetParams()["id"], v.GetParams()["window"]
		time.AfterFunc(3*callTime, func() { _ = u.dialogs.Answered(id, window, windowdialog.Answer[string]{Value: u.place}) })
	}
	return 1
}

func (slowUser) Windows() int { return 1 }

// saveAsEnv is the reader plugin with file.write, whose save dialog the window answers late.
func saveAsEnv(t *testing.T, place string) (*readerEnv, *[]string) {
	t.Helper()
	all, err := pageop.Providers(pageoptest.Deps())
	if err != nil {
		t.Fatal(err)
	}
	providers := slices.DeleteFunc(all, func(p plugin.Provider) bool { return p.Operation().Name != "file.write" })
	r := newReaderEnvWith(t, func(o *plugin.Options) {
		o.Providers = providers
		o.CallTime = callTime
	})
	dialogs := windowdialog.New[string](oneWindow{}, command.SaveDialogWords)
	var written []string
	if err := command.RegisterFileWrite(r.reg, command.FileWriteDeps{
		Files: &recordedWrites{written: &written}, Dialogs: dialogs, Emitter: slowUser{dialogs: dialogs, place: place},
	}); err != nil {
		t.Fatal(err)
	}
	return r, &written
}

// A call that waits for the user in the save dialog has that wait, both ways in: the relay of a
// plugin's view and the run of its action alike, and an HTML page's. Past the time any other call
// has, the place the user picked is written.
func TestSaveAsWaitsForTheUserBothWaysIn(t *testing.T) {
	dir := t.TempDir()
	place := filepath.Join(dir, "picked.md")
	args, err := json.Marshal(map[string]any{"path": filepath.Join(dir, "report.md"), "text": "# Report\n", "saveAs": true})
	if err != nil {
		t.Fatal(err)
	}

	t.Run("a plugin's view", func(t *testing.T) {
		r, written := saveAsEnv(t, place)
		view, _ := r.open(filepath.Join(dir, "report.md"), "s-1")
		res, err := r.m.CallFrontend(t.Context(), plugin.FrontendCall{Instance: view.Instance, Binding: view.PreferencesID, Version: view.Version,
			Command: "file.write", ArgsJSON: string(args), Window: true})
		if err != nil {
			t.Fatalf("save-as from a view: %v", err)
		}
		if want := []string{place + ": # Report\n"}; !slices.Equal(*written, want) || res.Message == "" {
			t.Fatalf("wrote %q (%q), want %q", *written, res.Message, want)
		}
	})

	t.Run("an HTML page", func(t *testing.T) {
		r, written := saveAsEnv(t, place)
		act, err := r.m.PageAct("file.write", string(args), `Page "x.html"`, "", plugin.Upfront{})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := act.Run(context.WithoutCancel(t.Context())); err != nil {
			t.Fatalf("save-as from an HTML page: %v", err)
		}
		if want := []string{place + ": # Report\n"}; !slices.Equal(*written, want) {
			t.Fatalf("wrote %q, want %q", *written, want)
		}
	})
}

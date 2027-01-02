package command_test

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func dictationSnapshot(state v1.DictationState, mut func(*v1.DictationSnapshot)) *v1.DictationSnapshot {
	s := &v1.DictationSnapshot{
		Enabled: state != v1.DictationState_DICTATION_STATE_DISABLED, State: state,
		Model: &v1.DictationModel{Name: "ggml-large-v3-turbo-q8_0.bin", SizeBytes: 874188075, Downloaded: true},
	}
	if mut != nil {
		mut(s)
	}
	return s
}

func newDictationRegistry(t *testing.T, b *commandtest.Dictation, snap *v1.DictationSnapshot, e command.Emitter) *command.Registry {
	t.Helper()
	reg := newRegistry()
	if err := command.RegisterDictation(reg, command.DictationDeps{
		Dictation: b, Status: func() *v1.DictationSnapshot { return snap }, Emitter: e,
	}); err != nil {
		t.Fatal(err)
	}
	return reg
}

func TestDictationAvailability(t *testing.T) {
	notDownloaded := func(s *v1.DictationSnapshot) { s.Model.Downloaded = false }
	downloading := func(s *v1.DictationSnapshot) {
		s.Model.Downloaded = false
		s.Model.Download = &v1.DictationDownload{ReceivedBytes: 1, TotalBytes: 2}
	}
	for _, tc := range []struct {
		name string
		snap *v1.DictationSnapshot
		// available lists the commands with a When that are available.
		available []string
	}{
		{"unavailable", nil, nil},
		{"off without model", dictationSnapshot(v1.DictationState_DICTATION_STATE_DISABLED, notDownloaded), []string{"dictation.model.download"}},
		{"off with model", dictationSnapshot(v1.DictationState_DICTATION_STATE_DISABLED, nil), []string{"dictation.model.remove"}},
		{"downloading", dictationSnapshot(v1.DictationState_DICTATION_STATE_DOWNLOADING, downloading), []string{"dictation.model.remove"}},
		{"ready", dictationSnapshot(v1.DictationState_DICTATION_STATE_READY, nil), []string{"dictation.toggle", "dictation.model.remove"}},
		{"on without model", dictationSnapshot(v1.DictationState_DICTATION_STATE_NO_MODEL, notDownloaded), []string{"dictation.model.download"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			reg := newDictationRegistry(t, &commandtest.Dictation{}, tc.snap, &commandtest.Emitter{})
			for _, name := range []string{"dictation.toggle", "dictation.model.download", "dictation.model.remove"} {
				c, _ := reg.Get(name)
				want := false
				for _, a := range tc.available {
					want = want || a == name
				}
				if got := c.Available(command.Context{}); got != want {
					t.Errorf("%s available = %v, want %v", name, got, want)
				}
			}
		})
	}
}

func TestDictationCommands(t *testing.T) {
	listening := dictationSnapshot(v1.DictationState_DICTATION_STATE_LISTENING, func(s *v1.DictationSnapshot) {
		s.Session = &v1.DictationSession{Id: "dict-1", ClientId: "composer-1"}
	})
	for _, tc := range []struct {
		name    string
		snap    *v1.DictationSnapshot
		command string
		args    map[string]string
		err     error
		// want is the request the backend got (nil: none), msg a substring of the message.
		want any
		msg  string
	}{
		{"download", dictationSnapshot(v1.DictationState_DICTATION_STATE_DISABLED, func(s *v1.DictationSnapshot) { s.Model.Downloaded = false }),
			"dictation.model.download", nil, nil, commandtest.DownloadDictationModel{}, "downloading ggml-large-v3-turbo-q8_0.bin (874 MB); dictation turns on"},
		{"download refused", dictationSnapshot(v1.DictationState_DICTATION_STATE_DISABLED, func(s *v1.DictationSnapshot) { s.Model.Downloaded = false }),
			"dictation.model.download", nil, errors.New("no network"), commandtest.DownloadDictationModel{}, ""},
		{"remove the model", dictationSnapshot(v1.DictationState_DICTATION_STATE_READY, nil), "dictation.model.remove", nil, nil,
			commandtest.RemoveDictationModel{}, "dictation model removed"},
		{"remove while it downloads", dictationSnapshot(v1.DictationState_DICTATION_STATE_DOWNLOADING, func(s *v1.DictationSnapshot) {
			s.Model.Downloaded = false
			s.Model.Download = &v1.DictationDownload{ReceivedBytes: 1, TotalBytes: 2}
		}), "dictation.model.remove", nil, nil, commandtest.CancelDictationDownload{}, "download canceled"},
		{"add a term", listening, "dictation.vocabulary.add", map[string]string{"term": " Kim Nguyen ", "misheard": "kim win\nkim when"}, nil,
			commandtest.AddDictationTerm{Term: &v1.DictationTerm{Spelling: "Kim Nguyen", Misheard: []string{"kim win", "kim when"}}}, "added to the dictation vocabulary"},
		{"change a spelling", listening, "dictation.vocabulary.add", map[string]string{"term": "Wails 3", "replaces": "wails"}, nil,
			commandtest.EditDictationTerm{Spelling: "wails", Term: &v1.DictationTerm{Spelling: "Wails 3"}, KeepMisheard: true}, "changed in"},
		{"change what it is misheard as", listening, "dictation.vocabulary.add", map[string]string{"term": "Wails", "replaces": "wails", "misheard": "wales"}, nil,
			commandtest.EditDictationTerm{Spelling: "wails", Term: &v1.DictationTerm{Spelling: "Wails", Misheard: []string{"wales"}}}, "changed in"},
		{"no misheard form any more", listening, "dictation.vocabulary.add", map[string]string{"term": "Wails", "replaces": "wails", "misheard": ""}, nil,
			commandtest.EditDictationTerm{Spelling: "wails", Term: &v1.DictationTerm{Spelling: "Wails"}}, "changed in"},
		{"remove a term", listening, "dictation.vocabulary.remove", map[string]string{"term": "wails"}, nil,
			commandtest.RemoveDictationTerm{Spelling: "wails"}, "removed from"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			b := &commandtest.Dictation{Err: tc.err, Snapshot: tc.snap}
			reg := newDictationRegistry(t, b, tc.snap, &commandtest.Emitter{})
			res, err := reg.Invoke(context.Background(), command.Context{}, tc.command, tc.args, command.Confirmed(true))
			if tc.err != nil {
				if err == nil {
					t.Fatal("no error")
				}
			} else if err != nil {
				t.Fatal(err)
			}
			reqs := b.Requests()
			switch {
			case tc.want == nil && len(reqs) != 0:
				t.Errorf("requests %v, want none", reqs)
			case tc.want != nil && (len(reqs) != 1 || !commandtest.Equal(reqs[0], tc.want)):
				t.Errorf("requests %v, want %v", reqs, tc.want)
			}
			if !strings.Contains(res.Message, tc.msg) {
				t.Errorf("message %q, want %q", res.Message, tc.msg)
			}
		})
	}
}

func TestDictationStatus(t *testing.T) {
	for _, tc := range []struct {
		name string
		snap *v1.DictationSnapshot
		want string
	}{
		{"ready", dictationSnapshot(v1.DictationState_DICTATION_STATE_READY, nil), "dictation: ready"},
		{"listening", dictationSnapshot(v1.DictationState_DICTATION_STATE_LISTENING, func(s *v1.DictationSnapshot) {
			s.Session = &v1.DictationSession{Id: "dict-1", ClientId: "system"}
		}), "dictation: listening (session dict-1)"},
		{"off without model", dictationSnapshot(v1.DictationState_DICTATION_STATE_DISABLED, func(s *v1.DictationSnapshot) {
			s.Model.Downloaded = false
		}), "dictation: off; the model is not downloaded (dictation.model.download)"},
		{"downloading", dictationSnapshot(v1.DictationState_DICTATION_STATE_DOWNLOADING, func(s *v1.DictationSnapshot) {
			s.Model.Download = &v1.DictationDownload{ReceivedBytes: 557_000_000, TotalBytes: 874_188_075, BytesPerSecond: 11_000_000}
		}), "dictation: downloading the model: 557 MB of 874 MB at 11 MB/s"},
		{"download failed from every source", dictationSnapshot(v1.DictationState_DICTATION_STATE_DISABLED, func(s *v1.DictationSnapshot) {
			s.Model.Downloaded = false
			s.Error = "Download failed:\nGitHub: gh is not logged in (run gh auth login)\nhuggingface.co: the server answered 403 Forbidden"
		}), "dictation: off; the model is not downloaded (dictation.model.download)\nDownload failed:\nGitHub: gh is not logged in (run gh auth login)\nhuggingface.co: the server answered 403 Forbidden"},
		{"download failed", dictationSnapshot(v1.DictationState_DICTATION_STATE_DISABLED, func(s *v1.DictationSnapshot) {
			s.Model.Downloaded = false
			s.Error = "Download failed: the downloaded model is damaged (sha256 mismatch)"
		}), "dictation: off; the model is not downloaded (dictation.model.download); Download failed: the downloaded model is damaged (sha256 mismatch)"},
		{"failed", dictationSnapshot(v1.DictationState_DICTATION_STATE_ERROR, func(s *v1.DictationSnapshot) {
			s.Error = "the dictation engine is not installed"
		}), "dictation: failed: the dictation engine is not installed"},
		{"denied mic", dictationSnapshot(v1.DictationState_DICTATION_STATE_UNLOADED, func(s *v1.DictationSnapshot) {
			s.MicDenied = true
		}), "dictation: unloaded; it loads again when you next dictate; macOS denied the microphone"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			reg := newDictationRegistry(t, &commandtest.Dictation{}, tc.snap, &commandtest.Emitter{})
			data := commandtest.WithData(reg)
			res, err := reg.Invoke(context.Background(), command.Context{}, "dictation.status", nil)
			if err != nil {
				t.Fatal(err)
			}
			if res.Message != tc.want {
				t.Errorf("message\n%q\nwant\n%q", res.Message, tc.want)
			}
			// --json is the read dictation.status, as a page has it.
			if _, ok := res.JSON.(pageapi.DictationSummary); !ok || len(data.Asked()) != 1 || data.Asked()[0].Resource != "dictation.status" {
				t.Errorf("JSON = %T after reading %v", res.JSON, data.Asked())
			}
		})
	}
}

func TestDictationToggleEmits(t *testing.T) {
	e := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
	reg := newDictationRegistry(t, &commandtest.Dictation{}, dictationSnapshot(v1.DictationState_DICTATION_STATE_READY, nil), e)
	if _, err := reg.Invoke(context.Background(), command.Context{Window: true, ActiveView: "thread"}, "dictation.toggle", nil); err != nil {
		t.Fatal(err)
	}
	got := e.Intents()
	if len(got) != 1 || got[0].GetShowView().GetName() != command.ViewDictationToggle {
		t.Errorf("intents %v", got)
	}
	c, _ := reg.Get("dictation.toggle")
	// No default chord, but bindable: an old override keeps working.
	if len(c.Keybindings) != 0 || c.NoKeybinding || c.Title != "Dictate" {
		t.Errorf("toggle %+v", c)
	}
}

func TestDictationHoldEmits(t *testing.T) {
	for _, tc := range []struct {
		name    string
		args    map[string]string
		want    string
		wantErr error
	}{
		{name: "press", args: map[string]string{"phase": "press"}, want: command.DictationHoldPress},
		{name: "neither phase nor paused", args: map[string]string{}, wantErr: command.ErrInvalidArgs},
		{name: "both", args: map[string]string{"phase": "press", "paused": "true"}, wantErr: command.ErrInvalidArgs},
		{name: "release", args: map[string]string{"phase": "release"}, want: command.DictationHoldRelease},
		{name: "discard", args: map[string]string{"phase": "discard"}, want: command.DictationHoldDiscard},
		{name: "anything else", args: map[string]string{"phase": "later"}, wantErr: command.ErrInvalidArgs},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
			reg := newDictationRegistry(t, &commandtest.Dictation{}, dictationSnapshot(v1.DictationState_DICTATION_STATE_READY, nil), e)
			_, err := reg.Invoke(context.Background(), inWindow, "dictation.hold-key", tc.args)
			if tc.wantErr != nil {
				if !errors.Is(err, tc.wantErr) {
					t.Fatalf("err %v, want %v", err, tc.wantErr)
				}
				if len(e.Intents()) != 0 {
					t.Errorf("intents %v", e.Intents())
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			got := e.Intents()
			if len(got) != 1 || got[0].GetShowView().GetName() != command.ViewDictationHold || got[0].GetShowView().GetParams()["phase"] != tc.want {
				t.Errorf("intents %v", got)
			}
		})
	}
}

func TestDictationAllow(t *testing.T) {
	ready := func(a *v1.DictationAccessibility, enabled bool) *v1.DictationSnapshot {
		return dictationSnapshot(v1.DictationState_DICTATION_STATE_READY, func(s *v1.DictationSnapshot) {
			s.Accessibility, s.Enabled = a, enabled
		})
	}
	for _, tc := range []struct {
		name    string
		snap    *v1.DictationSnapshot
		emits   bool
		wantWhy string
	}{
		{name: "not granted", snap: ready(&v1.DictationAccessibility{}, true), emits: true},
		{name: "granted", snap: ready(&v1.DictationAccessibility{Granted: true}, true), wantWhy: "already allows"},
		{name: "no host has reported", snap: ready(nil, true), wantWhy: "not open"},
		{name: "dictation off", snap: ready(&v1.DictationAccessibility{}, false), wantWhy: "dictation is off"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
			reg := newDictationRegistry(t, &commandtest.Dictation{}, tc.snap, e)
			_, err := reg.Invoke(context.Background(), inWindow, "dictation.allow", nil)
			if !tc.emits {
				if err == nil || !strings.Contains(err.Error(), tc.wantWhy) {
					t.Errorf("err %v, want it to say %q", err, tc.wantWhy)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if got := e.Intents(); len(got) != 1 || got[0].GetShowView().GetName() != command.ViewDictationAllow {
				t.Errorf("intents %v", got)
			}
		})
	}
}

// The host pastes dictated words for these two, so only the window's own keys, palette and
// buttons run them: whoever else did could read the words where they are typed.
func TestDictationRecentCommands(t *testing.T) {
	ready := dictationSnapshot(v1.DictationState_DICTATION_STATE_READY, nil)
	off := dictationSnapshot(v1.DictationState_DICTATION_STATE_DISABLED, func(s *v1.DictationSnapshot) { s.Enabled = false })
	for _, name := range []string{command.DictationPasteLast, command.DictationRecentOpen} {
		for _, tc := range []struct {
			name  string
			snap  *v1.DictationSnapshot
			ctx   command.Context
			emits bool
		}{
			{"the window", ready, inWindow, true},
			{"the window, dictation off", off, inWindow, false},
			{"a page in the window", ready, command.Context{Window: true, ActiveView: "thread", Origin: command.OriginPage}, false},
			{"a plugin", ready, command.Context{Window: true, ActiveView: "thread", Origin: command.OriginPlugin}, false},
			{"an agent", ready, command.Context{Thread: "s-1", Origin: command.OriginCLI}, false},
			{"an agent that says it is the window", ready, command.Context{Thread: "s-1", ActiveView: "thread"}, false},
			{"the user's CLI", ready, command.Context{Origin: command.OriginCLI}, false},
		} {
			t.Run(name+" "+tc.name, func(t *testing.T) {
				e := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
				reg := newDictationRegistry(t, &commandtest.Dictation{}, tc.snap, e)
				res, err := reg.Invoke(t.Context(), tc.ctx, name, nil)
				if !tc.emits {
					if err == nil || len(e.Intents()) != 0 {
						t.Errorf("err %v, intents %v", err, e.Intents())
					}
					return
				}
				if err != nil {
					t.Fatal(err)
				}
				if got := e.Intents(); len(got) != 1 || got[0].GetShowView().GetName() != name || len(got[0].GetShowView().GetParams()) != 0 {
					t.Errorf("intents %v", got)
				}
				if res.JSON != (pageapi.ShownInWindows{Windows: 1}) {
					t.Errorf("result %+v", res)
				}
			})
		}
	}
}

// The host has the hold key: pausing and resuming only tell it, for the window alone, and each only
// when it would change something.
func TestDictationHoldPause(t *testing.T) {
	snap := func(a *v1.DictationAccessibility, enabled bool) *v1.DictationSnapshot {
		return dictationSnapshot(v1.DictationState_DICTATION_STATE_READY, func(s *v1.DictationSnapshot) {
			s.Accessibility, s.Enabled = a, enabled
		})
	}
	listens, paused := &v1.DictationAccessibility{Granted: true}, &v1.DictationAccessibility{Granted: true, Paused: true}
	for _, tc := range []struct {
		name    string
		cmd     string
		snap    *v1.DictationSnapshot
		ctx     command.Context
		wantWhy string // "" when it tells the host
	}{
		{"pause", command.DictationHoldPause, snap(listens, true), inWindow, ""},
		{"resume", command.DictationHoldResume, snap(paused, true), inWindow, ""},
		{"pause, paused", command.DictationHoldPause, snap(paused, true), inWindow, "paused already"},
		{"resume, not paused", command.DictationHoldResume, snap(listens, true), inWindow, "is not paused"},
		{"pause, not granted", command.DictationHoldPause, snap(&v1.DictationAccessibility{}, true), inWindow, "Allow"},
		{"pause, no host", command.DictationHoldPause, snap(nil, true), inWindow, "the app is not open"},
		{"pause, dictation off", command.DictationHoldPause, snap(listens, false), inWindow, "dictation is off"},
		{"pause, a page in the window", command.DictationHoldPause, snap(listens, true), command.Context{Window: true, ActiveView: "thread", Origin: command.OriginPage}, "the app's own"},
		{"pause, an agent", command.DictationHoldPause, snap(listens, true), command.Context{Thread: "s-1", Origin: command.OriginCLI}, "the app's own"},
		{"pause, the user's CLI", command.DictationHoldPause, snap(listens, true), command.Context{Origin: command.OriginCLI}, "the app's own"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
			paused := map[string]string{"paused": strconv.FormatBool(tc.cmd == command.DictationHoldPause)}
			_, err := newDictationRegistry(t, &commandtest.Dictation{}, tc.snap, e).Invoke(t.Context(), tc.ctx, "dictation.hold-key", paused)
			if tc.wantWhy != "" {
				if err == nil || !strings.Contains(err.Error(), tc.wantWhy) || len(e.Intents()) != 0 {
					t.Errorf("err %v, want it to say %q; intents %v", err, tc.wantWhy, e.Intents())
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if got := e.Intents(); len(got) != 1 || got[0].GetShowView().GetName() != tc.cmd {
				t.Errorf("intents %v", got)
			}
		})
	}
}

// Without a term the verb shows the form, to who may put it on the screen.
func TestDictationTermForm(t *testing.T) {
	ready := dictationSnapshot(v1.DictationState_DICTATION_STATE_READY, nil)
	for _, tc := range []struct {
		name    string
		uctx    command.Context
		snap    *v1.DictationSnapshot
		windows int
		args    map[string]string
		wantErr error
	}{
		{name: "the window", uctx: command.Context{Window: true, ActiveView: "thread"}, snap: ready, windows: 1},
		{name: "a terminal", snap: ready, windows: 1},
		{name: "a thread's agent", uctx: command.Context{ActiveThreadID: "s-1", Origin: command.OriginCLI}, snap: ready, windows: 1, wantErr: command.ErrInvalidArgs},
		{name: "no window", snap: ready, wantErr: command.ErrUnavailable},
		{name: "a form of nothing", snap: ready, windows: 1, args: map[string]string{"misheard": "whales"}, wantErr: command.ErrInvalidArgs},
		{name: "dictation is off", snap: dictationSnapshot(v1.DictationState_DICTATION_STATE_DISABLED, nil), windows: 1, wantErr: command.ErrNotApplicable},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := &commandtest.Emitter{Delivered: tc.windows, OpenWindows: tc.windows}
			b := &commandtest.Dictation{}
			_, err := newDictationRegistry(t, b, tc.snap, e).Invoke(context.Background(), tc.uctx, "dictation.vocabulary.add", tc.args)
			if !errors.Is(err, tc.wantErr) {
				t.Fatalf("error %v, want %v", err, tc.wantErr)
			}
			var shown []string
			for _, in := range e.Intents() {
				shown = append(shown, in.GetShowView().GetName())
			}
			if want := tc.wantErr == nil; (len(shown) == 1 && shown[0] == command.ViewDictationTerm) != want || len(b.Requests()) > 0 {
				t.Errorf("shown %v, asked %v", shown, b.Requests())
			}
		})
	}
	reg := newDictationRegistry(t, &commandtest.Dictation{}, ready, &commandtest.Emitter{})
	for _, args := range []map[string]string{{"replaces": "wails"}, {"term": " ", "replaces": "wails"}} {
		if _, err := reg.Invoke(context.Background(), command.Context{}, "dictation.vocabulary.add", args); !errors.Is(err, command.ErrInvalidArgs) {
			t.Errorf("add %v: %v", args, err)
		}
	}
}

// dictation.learn reads at most 50 texts, refuses what is no list without quoting it, and answers
// what the vocabulary took.
func TestDictationLearn(t *testing.T) {
	before := &pageapi.DictationTerm{Term: "Kowalczyk", Misheard: []string{"koval chick"}, Learned: true}
	learned := []command.LearnedDictationTerm{{After: pageapi.DictationTerm{Term: "Kowalczyk", Misheard: []string{"koval chick", "koval check"}, Learned: true}, Before: before}}
	b := &commandtest.Dictation{Learned: learned}
	reg := newDictationRegistry(t, b, dictationSnapshot(v1.DictationState_DICTATION_STATE_READY, nil), &commandtest.Emitter{})
	learn := func(corrections string) (command.Result, error) {
		return reg.Invoke(context.Background(), inWindow, "dictation.learn", map[string]string{"corrections": corrections})
	}

	if _, err := learn(`Ask koval chick`); err == nil || strings.Contains(err.Error(), "koval") {
		t.Errorf("no JSON: %v", err)
	}
	if len(b.Requests()) > 0 {
		t.Fatalf("learned from no JSON: %v", b.Requests())
	}
	texts := slices.Repeat([]command.DictationCorrection{{Written: "See her.", Edited: "See him."}}, command.MaxDictationCorrections+1)
	raw, _ := json.Marshal(texts)
	res, err := learn(string(raw))
	if err != nil {
		t.Fatal(err)
	}
	if got := b.Requests(); len(got) != 1 || len(got[0].(commandtest.LearnDictation).Texts) != command.MaxDictationCorrections {
		t.Errorf("sent %v", got)
	}
	if want := (command.DictationLearned{Items: learned}); res.Message != "learned 1 term" || !reflect.DeepEqual(res.JSON, want) {
		t.Errorf("got %q %+v", res.Message, res.JSON)
	}

	b.Learned = nil
	if res, err := learn(`[]`); err != nil || res.Message != "learned nothing" || !reflect.DeepEqual(res.JSON, command.DictationLearned{Items: []command.LearnedDictationTerm{}}) {
		t.Errorf("nothing: %q %+v %v", res.Message, res.JSON, err)
	}
	if _, err := reg.Invoke(context.Background(), command.Context{}, "dictation.learn", map[string]string{"corrections": `[]`}); err == nil {
		t.Error("the CLI taught dictation")
	}
}

// dictation.unlearn takes the items of that answer as they came, and is the window's alone too.
func TestDictationUnlearn(t *testing.T) {
	learned := []command.LearnedDictationTerm{
		{After: pageapi.DictationTerm{Term: "Kowalczyk", Misheard: []string{}, Learned: true}},
		{After: pageapi.DictationTerm{Term: "Wails", Misheard: []string{"whales"}}, Before: &pageapi.DictationTerm{Term: "Wails", Misheard: []string{}}},
	}
	b := &commandtest.Dictation{}
	reg := newDictationRegistry(t, b, dictationSnapshot(v1.DictationState_DICTATION_STATE_READY, nil), &commandtest.Emitter{})
	items, _ := json.Marshal(learned)
	res, err := reg.Invoke(context.Background(), inWindow, "dictation.unlearn", map[string]string{"items": string(items)})
	if err != nil || res.Message != "took back 2 terms" || !reflect.DeepEqual(res.JSON, command.DictationUnlearned{Count: 2}) {
		t.Errorf("got %q %+v %v", res.Message, res.JSON, err)
	}
	if got := b.Requests(); len(got) != 1 || !reflect.DeepEqual(got[0], commandtest.UnlearnDictation{Learned: learned}) {
		t.Errorf("sent %+v", got)
	}
	if _, err := reg.Invoke(context.Background(), inWindow, "dictation.unlearn", map[string]string{"items": "Kowalczyk"}); err == nil || strings.Contains(err.Error(), "Kowal") {
		t.Errorf("no JSON: %v", err)
	}
	if _, err := reg.Invoke(context.Background(), command.Context{}, "dictation.unlearn", map[string]string{"items": "[]"}); err == nil {
		t.Error("the CLI undid it")
	}
}

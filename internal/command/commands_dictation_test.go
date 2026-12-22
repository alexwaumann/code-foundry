package command_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"google.golang.org/protobuf/proto"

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
		{"off without model", dictationSnapshot(v1.DictationState_DICTATION_STATE_DISABLED, notDownloaded), []string{"dictation.download"}},
		{"off with model", dictationSnapshot(v1.DictationState_DICTATION_STATE_DISABLED, nil), []string{"dictation.remove"}},
		{"downloading", dictationSnapshot(v1.DictationState_DICTATION_STATE_DOWNLOADING, downloading), []string{"dictation.download.cancel", "dictation.remove"}},
		{"ready", dictationSnapshot(v1.DictationState_DICTATION_STATE_READY, nil), []string{"dictation.toggle", "dictation.remove"}},
		{"on without model", dictationSnapshot(v1.DictationState_DICTATION_STATE_NO_MODEL, notDownloaded), []string{"dictation.download"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			reg := newDictationRegistry(t, &commandtest.Dictation{}, tc.snap, &commandtest.Emitter{})
			for _, name := range []string{"dictation.toggle", "dictation.download", "dictation.download.cancel", "dictation.remove"} {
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
		want proto.Message
		msg  string
	}{
		{"start from the cli", listening, "dictation.start", nil, nil, &v1.StartDictationRequest{ClientId: "cli"}, "listening (session dict-9)"},
		{"stop the open session", listening, "dictation.stop", nil, nil, &v1.StopDictationRequest{SessionId: "dict-1", Flush: true}, "stopped dict-1"},
		{"stop without flush", listening, "dictation.stop", map[string]string{"session": "dict-2", "flush": "false"}, nil, &v1.StopDictationRequest{SessionId: "dict-2"}, "stopped dict-2"},
		{"stop with nobody dictating", dictationSnapshot(v1.DictationState_DICTATION_STATE_READY, nil), "dictation.stop", nil, nil, nil, "nobody is dictating"},
		{"download", dictationSnapshot(v1.DictationState_DICTATION_STATE_DISABLED, func(s *v1.DictationSnapshot) { s.Model.Downloaded = false }),
			"dictation.download", nil, nil, &v1.DownloadDictationModelRequest{}, "downloading ggml-large-v3-turbo-q8_0.bin (874 MB); dictation turns on"},
		{"start refused", listening, "dictation.start", nil, errors.New("another composer is dictating"), &v1.StartDictationRequest{ClientId: "cli"}, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			b := &commandtest.Dictation{Err: tc.err, Snapshot: tc.snap, SessionID: "dict-9"}
			reg := newDictationRegistry(t, b, tc.snap, &commandtest.Emitter{})
			res, err := reg.Invoke(context.Background(), command.Context{}, tc.command, tc.args)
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
			case tc.want != nil && (len(reqs) != 1 || !proto.Equal(reqs[0], tc.want)):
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
		}), "dictation: off; the model is not downloaded (dictation.download)"},
		{"downloading", dictationSnapshot(v1.DictationState_DICTATION_STATE_DOWNLOADING, func(s *v1.DictationSnapshot) {
			s.Model.Download = &v1.DictationDownload{ReceivedBytes: 557_000_000, TotalBytes: 874_188_075, BytesPerSecond: 11_000_000}
		}), "dictation: downloading the model: 557 MB of 874 MB at 11 MB/s"},
		{"download failed from every source", dictationSnapshot(v1.DictationState_DICTATION_STATE_DISABLED, func(s *v1.DictationSnapshot) {
			s.Model.Downloaded = false
			s.Error = "Download failed:\nGitHub: gh is not logged in (run gh auth login)\nhuggingface.co: the server answered 403 Forbidden"
		}), "dictation: off; the model is not downloaded (dictation.download)\nDownload failed:\nGitHub: gh is not logged in (run gh auth login)\nhuggingface.co: the server answered 403 Forbidden"},
		{"download failed", dictationSnapshot(v1.DictationState_DICTATION_STATE_DISABLED, func(s *v1.DictationSnapshot) {
			s.Model.Downloaded = false
			s.Error = "Download failed: the downloaded model is damaged (sha256 mismatch)"
		}), "dictation: off; the model is not downloaded (dictation.download); Download failed: the downloaded model is damaged (sha256 mismatch)"},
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
		{name: "press by default", want: command.DictationHoldPress},
		{name: "release", args: map[string]string{"phase": "release"}, want: command.DictationHoldRelease},
		{name: "discard", args: map[string]string{"phase": "discard"}, want: command.DictationHoldDiscard},
		{name: "anything else", args: map[string]string{"phase": "later"}, wantErr: command.ErrInvalidArgs},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
			reg := newDictationRegistry(t, &commandtest.Dictation{}, dictationSnapshot(v1.DictationState_DICTATION_STATE_READY, nil), e)
			_, err := reg.Invoke(context.Background(), inWindow, "dictation.hold", tc.args)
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
			_, err := reg.Invoke(context.Background(), command.Context{}, "dictation.allow", nil)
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
				if res.JSON != (command.EmitResult{Windows: 1, Receivers: 1}) {
					t.Errorf("result %+v", res)
				}
			})
		}
	}
}

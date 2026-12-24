package main

import (
	"fmt"
	"reflect"
	"strings"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// menuRig is the menu over given state; what its items do is logged.
func menuRig(snap *v1.DictationSnapshot, status holdStatus, texts ...string) (*dictationMenu, *[]string) {
	var log []string
	add := func(s string) { log = append(log, s) }
	var recent []recentDictation
	for i, text := range texts {
		recent = append(recent, recentDictation{ID: uint64(i + 1), Text: text})
	}
	return &dictationMenu{
		snap:   func() *v1.DictationSnapshot { return snap },
		status: func() holdStatus { return status },
		recent: func() []recentDictation { return recent },
		start:  func() { add("start") }, stop: func() { add("stop") },
		pause:       func(on bool) { add(fmt.Sprint("pause ", on)) },
		pasteLast:   func() { add("paste last") },
		pasteRecent: func(id uint64) { add(fmt.Sprint("paste ", id)) },
		openPicker:  func() { add("picker") },
		run:         func(name string, args map[string]string) { add(fmt.Sprint("run ", name, " ", args)) },
		show:        func(name string, args map[string]string) { add(fmt.Sprint("show ", name, " ", args)) },
		openURL:     func(url string) { add("open " + url) },
	}, &log
}

// menuState is a snapshot with a MacBook's inputs.
func menuState(edit func(*v1.DictationSnapshot)) *v1.DictationSnapshot {
	return holdSnapshot(func(s *v1.DictationSnapshot) {
		s.PasteLastChord = "alt+shift+v"
		s.Inputs = &v1.DictationInputs{DefaultUid: "mac", Devices: []*v1.DictationInput{
			{Uid: "mac", Name: "MacBook Pro Microphone", Transport: "built_in"},
			{Uid: "pods", Name: "AirPods Pro", Transport: "bluetooth"},
			{Uid: "yeti", Name: "Yeti", Transport: "usb"},
		}}
		s.MicrophonePick = &v1.DictationMicrophonePick{State: "plain"}
		if edit != nil {
			edit(s)
		}
	})
}

const (
	recentNone = "Paste last dictation [alt+shift+v] (off)\nRecent dictations (off)\n"
	recentTwo  = "Paste last dictation [alt+shift+v]\nRecent dictations\n> Ship it.\n> Look at the login page.\n> ---\n> Show all…\n"
	micPlain   = "Microphone: MacBook Pro Microphone\n> ✓ System default\n> ---\n> MacBook Pro Microphone\n> AirPods Pro (Bluetooth)\n> Yeti (USB)\n"
	menuEnd    = "---\nOpen Code Foundry\nQuit Code Foundry\n"
)

func TestDictationMenu(t *testing.T) {
	ready := holdStatus{Trusted: true}
	two := []string{"Ship it.", "Look at the\nlogin page."}
	many := make([]string, recentMost)
	for i := range many {
		many[i] = fmt.Sprint("Number ", i+1)
	}
	tests := []struct {
		name   string
		snap   *v1.DictationSnapshot
		status holdStatus
		recent []string
		want   string
	}{
		{"ready, nothing dictated yet", menuState(nil), ready, nil,
			"Start dictation\n" + recentNone + "---\n" + micPlain + "Add to vocabulary…\nPause hold key\n" + menuEnd},
		{"ready, two dictations", menuState(nil), ready, two,
			"Start dictation\n" + recentTwo + "---\n" + micPlain + "Add to vocabulary…\nPause hold key\n" + menuEnd},
		{"one runs", menuState(nil), holdStatus{Trusted: true, Running: true}, two,
			"Stop dictation\n" + recentTwo + "---\n" + micPlain + "Add to vocabulary…\nPause hold key\n" + menuEnd},
		{"the hold key is paused", menuState(nil), holdStatus{Trusted: true, Paused: true}, nil,
			"Start dictation\n" + recentNone + "---\n" + micPlain + "Add to vocabulary…\n✓ Pause hold key\n" + menuEnd},
		{"macOS does not let it hear the key", menuState(nil), holdStatus{}, nil,
			"Start dictation\n" + recentNone + "---\n" + micPlain + "Add to vocabulary…\nAllow the hold key…\n" + menuEnd},
		{"no chord for paste last", menuState(func(s *v1.DictationSnapshot) { s.PasteLastChord = "" }), ready, []string{"One."},
			"Start dictation\nPaste last dictation\nRecent dictations\n> One.\n> ---\n> Show all…\n---\n" + micPlain + "Add to vocabulary…\nPause hold key\n" + menuEnd},
		{"no model", menuState(func(s *v1.DictationSnapshot) { s.Model.Downloaded = false }), ready, nil,
			"Download the dictation model…\n" + menuEnd},
		{"the model downloads", menuState(func(s *v1.DictationSnapshot) {
			s.Model = &v1.DictationModel{Download: &v1.DictationDownload{}}
		}), ready, nil, "Downloading the dictation model…\n" + menuEnd},
		{"macOS denied the microphone", menuState(func(s *v1.DictationSnapshot) { s.MicDenied = true }), ready, nil,
			"Allow the microphone…\n" + menuEnd},
		{"the engine failed, with words to paste", menuState(func(s *v1.DictationSnapshot) { s.State = v1.DictationState_DICTATION_STATE_ERROR }), ready, two,
			"Dictation is not working…\n" + recentTwo + menuEnd},
		{"dictation is off", menuState(func(s *v1.DictationSnapshot) { s.Enabled = false }), holdStatus{}, nil,
			"Open Code Foundry\nQuit Code Foundry\n"},
		{"the daemon has said nothing", nil, holdStatus{}, nil, "Open Code Foundry\nQuit Code Foundry\n"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			d, _ := menuRig(tt.snap, tt.status, tt.recent...)
			m := &barMenu{sections: append(d.sections(), appSection(nil, nil))}
			if got := menuText(m.build()); got != tt.want {
				t.Errorf("menu\n%s\nwant\n%s", got, tt.want)
			}
		})
	}
	d, _ := menuRig(menuState(nil), ready, many...)
	if got := d.dictating()[2].submenu; len(got) != menuRecentMost+2 || got[0].title != "Number 1" || got[menuRecentMost-1].title != "Number 10" {
		t.Errorf("of %d recent ones:\n%s", len(many), menuText(got))
	}
}

func TestDictationMenuMicrophone(t *testing.T) {
	head := "Microphone: "
	list := func(system, mac, pods, yeti string) string {
		return "\n> " + system + "System default\n> ---\n> " + mac + "MacBook Pro Microphone\n> " + pods + "AirPods Pro (Bluetooth)\n> " + yeti + "Yeti (USB)\n"
	}
	for _, tt := range []struct {
		name string
		edit func(*v1.DictationSnapshot)
		want string
	}{
		{"the system's", nil, head + "MacBook Pro Microphone" + list("✓ ", "", "", "")},
		{"a Bluetooth default is avoided", func(s *v1.DictationSnapshot) {
			s.Inputs.DefaultUid = "pods"
			s.MicrophonePick = &v1.DictationMicrophonePick{State: "avoiding", Name: "MacBook Pro Microphone", DefaultName: "AirPods Pro"}
		}, head + "MacBook Pro Microphone" + list("✓ ", "", "", "")},
		{"one is chosen", func(s *v1.DictationSnapshot) {
			s.Microphone, s.MicrophonePick = "yeti", &v1.DictationMicrophonePick{State: "named"}
		}, head + "Yeti" + list("", "", "", "✓ ")},
		{"the chosen one is away", func(s *v1.DictationSnapshot) {
			s.Microphone, s.MicrophonePick, s.Inputs.MicrophoneName = "gone", &v1.DictationMicrophonePick{State: "missing"}, "Studio Mic"
		}, head + "MacBook Pro Microphone" + list("", "", "", "") + "> ✓ Studio Mic (not connected)\n"},
		{"and was never named", func(s *v1.DictationSnapshot) {
			s.Microphone, s.MicrophonePick = "gone", &v1.DictationMicrophonePick{State: "missing"}
		}, head + "MacBook Pro Microphone" + list("", "", "", "") + "> ✓ That microphone (not connected)\n"},
		{"the inputs are not known yet", func(s *v1.DictationSnapshot) { s.Inputs, s.MicrophonePick = nil, nil },
			head + "System default\n> ✓ System default\n"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			d, _ := menuRig(menuState(tt.edit), holdStatus{Trusted: true})
			if got := menuText(d.setup()[:1]); got != tt.want {
				t.Errorf("menu\n%s\nwant\n%s", got, tt.want)
			}
		})
	}
}

func TestDictationMenuDoes(t *testing.T) {
	noModel := func(s *v1.DictationSnapshot) { s.Model.Downloaded = false }
	settings := []string{"show settings.open map[page:dictation]"}
	for _, tt := range []struct {
		path   string // the item, and under a "/" its submenu's
		edit   func(*v1.DictationSnapshot)
		status holdStatus
		want   []string
	}{
		{"Start dictation", nil, holdStatus{Trusted: true}, []string{"start"}},
		{"Stop dictation", nil, holdStatus{Running: true}, []string{"stop"}},
		{"Paste last dictation", nil, holdStatus{}, []string{"paste last"}},
		{"Recent dictations/Two.", nil, holdStatus{}, []string{"paste 2"}},
		{"Recent dictations/Show all…", nil, holdStatus{}, []string{"picker"}},
		{"Microphone: MacBook Pro Microphone/Yeti (USB)", nil, holdStatus{}, []string{"run settings.set map[key:dictation.microphone value:yeti]"}},
		{"Microphone: MacBook Pro Microphone/System default", nil, holdStatus{}, []string{"run settings.reset map[key:dictation.microphone]"}},
		{"Add to vocabulary…", nil, holdStatus{}, []string{"show dictation.vocabulary.add map[]"}},
		{"Pause hold key", nil, holdStatus{Trusted: true}, []string{"pause true"}},
		{"Pause hold key", nil, holdStatus{Trusted: true, Paused: true}, []string{"pause false"}},
		{"Allow the hold key…", nil, holdStatus{}, settings},
		{"Download the dictation model…", noModel, holdStatus{}, settings},
		{"Allow the microphone…", func(s *v1.DictationSnapshot) { s.MicDenied = true }, holdStatus{}, []string{"open " + micSettingsURL}},
	} {
		t.Run(tt.path, func(t *testing.T) {
			d, log := menuRig(menuState(tt.edit), tt.status, "One.", "Two.")
			items := (&barMenu{sections: d.sections()}).build()
			var do func()
			for name := range strings.SplitSeq(tt.path, "/") {
				var next []menuItem
				for _, it := range items {
					if it.title == name {
						do, next = it.do, it.submenu
					}
				}
				items = next
			}
			if do == nil {
				t.Fatal("no such item")
			}
			do()
			if !reflect.DeepEqual(*log, tt.want) {
				t.Errorf("did %q, want %q", *log, tt.want)
			}
		})
	}
}

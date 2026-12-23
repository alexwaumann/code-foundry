package main

import (
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/dictate"
)

// Dictation in the menu bar item's menu (docs/notes/dictation-menu-bar.md).

const (
	// menuRecentMost is how many recent dictations the menu lists; the picker has them all.
	menuRecentMost = 10
	// menuRecentLine and menuMicrophoneLine are the longest titles, in characters.
	menuRecentLine     = 48
	menuMicrophoneLine = 32

	// micSettingsURL is System Settings at Privacy & Security › Microphone (MIC_SETTINGS_URL in
	// frontend/src/lib/dictation.ts).
	micSettingsURL = "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"

	settingMicrophone = "dictation.microphone"
)

// dictationMenu is dictation's part of the menu. Its fields are read as the menu opens, on the main
// thread, so each gives what it has at once; the do ones run on goroutines of their own.
type dictationMenu struct {
	snap   func() *v1.DictationSnapshot
	status func() holdStatus
	recent func() []recentDictation

	start, stop func()
	pause       func(on bool)
	pasteLast   func()
	pasteRecent func(id uint64)
	openPicker  func()
	// run runs a command; show brings the window to the front first and waits for its page.
	run     func(name string, args map[string]string)
	show    func(name string, args map[string]string)
	openURL func(url string)
}

// sections are the two groups: dictating, and what it is set to.
func (d *dictationMenu) sections() []menuSection { return []menuSection{d.dictating, d.setup} }

func (d *dictationMenu) dictating() []menuItem {
	snap, status := d.snap(), d.status()
	if !snap.GetEnabled() {
		return nil
	}
	recent := d.recent()
	var out []menuItem
	switch ready := dictationUsable(snap); {
	case status.Running:
		out = append(out, menuItem{title: "Stop dictation", do: d.stop})
	case ready:
		out = append(out, menuItem{title: "Start dictation", do: d.start})
	default:
		out = append(out, d.missing(snap))
		if len(recent) == 0 {
			return out
		}
	}
	return append(out,
		menuItem{title: "Paste last dictation", chord: snap.GetPasteLastChord(), disabled: len(recent) == 0, do: d.pasteLast},
		menuItem{title: "Recent dictations", disabled: len(recent) == 0, submenu: d.recentItems(recent)},
	)
}

// missing stands in for Start dictation while none can start, and leads to where that is put right.
func (d *dictationMenu) missing(snap *v1.DictationSnapshot) menuItem {
	settings := func() { d.show("view.settings", map[string]string{"page": "dictation"}) }
	switch {
	case snap.GetModel().GetDownload() != nil:
		return menuItem{title: "Downloading the dictation model…", do: settings}
	case !snap.GetModel().GetDownloaded():
		return menuItem{title: "Download the dictation model…", do: settings}
	case snap.GetMicDenied():
		return menuItem{title: "Allow the microphone…", do: func() { d.openURL(micSettingsURL) }}
	}
	return menuItem{title: "Dictation is not working…", do: settings}
}

func (d *dictationMenu) recentItems(recent []recentDictation) []menuItem {
	if len(recent) == 0 {
		return nil
	}
	var out []menuItem
	for _, r := range recent[:min(len(recent), menuRecentMost)] {
		out = append(out, menuItem{title: menuLine(r.Text, menuRecentLine), do: func() { d.pasteRecent(r.ID) }})
	}
	return append(out, menuItem{separator: true}, menuItem{title: "Show all…", do: d.openPicker})
}

func (d *dictationMenu) setup() []menuItem {
	snap, status := d.snap(), d.status()
	if !snap.GetEnabled() || !dictationUsable(snap) {
		return nil
	}
	out := []menuItem{
		{title: "Microphone: " + menuLine(microphoneInUse(snap), menuMicrophoneLine), submenu: d.microphones(snap)},
		{title: "Add to vocabulary…", do: func() { d.show("dictation.vocabulary.add", nil) }},
	}
	if !status.Trusted {
		// Nothing hears the key, so there is nothing to pause.
		return append(out, menuItem{title: "Allow the hold key…", do: func() { d.show("view.settings", map[string]string{"page": "dictation"}) }})
	}
	return append(out, menuItem{title: "Pause hold key", checked: status.Paused, do: func() { d.pause(!status.Paused) }})
}

// microphoneInUse is the microphone a dictation would open now.
func microphoneInUse(snap *v1.DictationSnapshot) string {
	name := func(uid string) string {
		for _, in := range snap.GetInputs().GetDevices() {
			if in.GetUid() == uid && in.GetName() != "" {
				return in.GetName()
			}
		}
		return "System default"
	}
	switch pick := snap.GetMicrophonePick(); dictate.MicState(pick.GetState()) {
	case dictate.MicAvoiding:
		return pick.GetName()
	case dictate.MicNamed:
		return name(snap.GetMicrophone())
	}
	return name(snap.GetInputs().GetDefaultUid())
}

// microphones are the choices of Settings › Dictation, in its words (DictationMicrophoneEditor).
func (d *dictationMenu) microphones(snap *v1.DictationSnapshot) []menuItem {
	chosen := snap.GetMicrophone()
	choice := func(title, uid string) menuItem {
		return menuItem{title: title, checked: uid == chosen, do: func() {
			if uid == "" {
				d.run("settings.reset", map[string]string{"key": settingMicrophone})
				return
			}
			d.run("settings.set", map[string]string{"key": settingMicrophone, "value": uid})
		}}
	}
	out := []menuItem{choice("System default", "")}
	devices := snap.GetInputs().GetDevices()
	if len(devices) > 0 || chosen != "" {
		out = append(out, menuItem{separator: true})
	}
	listed := chosen == ""
	for _, in := range devices {
		title := menuLine(in.GetName(), menuRecentLine)
		switch dictate.Transport(in.GetTransport()) {
		case dictate.TransportBluetooth:
			title += " (Bluetooth)"
		case dictate.TransportUSB:
			title += " (USB)"
		}
		out = append(out, choice(title, in.GetUid()))
		listed = listed || in.GetUid() == chosen
	}
	if !listed {
		name := menuLine(snap.GetInputs().GetMicrophoneName(), menuRecentLine)
		if name == "" {
			name = "That microphone"
		}
		out = append(out, choice(name+" (not connected)", chosen))
	}
	return out
}

// newDictationMenu wires the menu to what the host already has. show is the window's part of it:
// it opens it, then has a command run there.
func newDictationMenu(hold *holdService, last *pasteLastService, commands *hostCommands, open func(), openURL func(string)) *dictationMenu {
	return &dictationMenu{
		snap: last.snap.Load, status: hold.status, recent: last.recent.all,
		start:     func() { at := tapClock(); hold.ask(func() { hold.startHandsFree(at) }) },
		stop:      func() { at := tapClock(); hold.ask(func() { hold.stopHandsFree(at) }) },
		pause:     func(on bool) { hold.ask(func() { hold.pause(on, time.Now()) }) },
		pasteLast: last.pasteLast, pasteRecent: last.pasteRecent, openPicker: last.openPicker,
		run:     commands.run,
		show:    func(name string, args map[string]string) { open(); commands.show(name, args) },
		openURL: openURL,
	}
}

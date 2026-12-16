package pageop

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/dictate"
	"github.com/alexwaumann/code-foundry/internal/store/dictation"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Dictation is the dictation store (*dictation.Store).
type Dictation interface {
	Snapshot() dictation.Snapshot
	Transcript() dictation.Transcript
}

var _ Dictation = (*dictation.Store)(nil)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.DictationStatus, dictationStatus{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.DictationSession, dictationSession{d}) })
}

// dictationStatus is how dictation is. What the store also passes on for the app's own window
// is not in it: the settings, and which of its fields has the keyboard.
type dictationStatus struct{ Deps }

func (dictationStatus) Normalize(*pageapi.None) error { return nil }

func (p dictationStatus) Read(context.Context, pageapi.None) (pageapi.DictationSummary, error) {
	s := p.Dictation.Snapshot()
	out := pageapi.DictationSummary{
		Enabled: s.Enabled, State: pageapi.DictationState(v1.DictationState(s.State).String()), Error: s.Error, MicDenied: s.MicDenied,
		Model:    pageapi.DictationModel{Name: s.Model.Name, SizeBytes: int(s.Model.Size), Downloaded: s.Model.Downloaded},
		Hardware: pageapi.DictationHardware{Chip: s.Hardware.Chip, MemoryBytes: int(s.Hardware.MemoryBytes), M1Family: s.Hardware.M1Family},
	}
	if d := s.Model.Download; d != nil {
		out.Model.Download = &pageapi.DictationDownload{ReceivedBytes: int(d.Received), TotalBytes: int(d.Total), BytesPerSecond: int(d.BytesPerSecond)}
	}
	if x := s.Session; x != nil {
		out.Session = &pageapi.DictationOpenSession{ID: x.ID, ClientID: x.ClientID, StartedAt: utc(x.StartedAt), Stopping: x.Stopping}
	}
	if a := s.Accessibility; a != nil {
		out.Accessibility = &pageapi.DictationAccessibility{Granted: a.Granted, TapSilent: a.TapSilent, ListName: a.ListName, Executable: a.Executable}
	}
	if in := s.Inputs; in != nil {
		out.Inputs = &pageapi.DictationInputs{Devices: make([]pageapi.DictationInput, len(in.Devices)), DefaultUID: in.Default, LidClosed: in.LidClosed, MicrophoneName: in.MicrophoneName}
		for i, d := range in.Devices {
			out.Inputs.Devices[i] = pageapi.DictationInput{UID: d.UID, Name: d.Name, Transport: pageapi.DictationTransport(d.Transport)}
		}
		pick := dictate.PickMicrophone(dictate.InputFacts{
			Inputs: in.Devices, Default: in.Default, LidClosed: in.LidClosed, Microphone: s.Prefs.Microphone, AvoidBluetooth: s.Prefs.AvoidBluetooth,
		})
		out.MicrophonePick = &pageapi.DictationMicrophone{State: pageapi.DictationPickState(pick.State), Name: pick.Name, DefaultName: pick.DefaultName}
	}
	return out, nil
}

func (p dictationStatus) Changes(pageapi.None) []plugin.Change {
	return []plugin.Change{calm(plugin.On[dictation.Changed](p.Bus, nil))}
}

// dictationSession is what is dictated. The level of the microphone, which the app draws, is the
// sound itself in another form, and is left out.
type dictationSession struct{ Deps }

func (dictationSession) Normalize(*pageapi.None) error { return nil }

func (p dictationSession) Read(context.Context, pageapi.None) (pageapi.DictationTranscript, error) {
	t := p.Dictation.Transcript()
	out := pageapi.DictationTranscript{
		ID: t.ID, ClientID: t.ClientID, Open: t.ID != "" && t.Reason == 0, StartedAt: utc(t.StartedAt), Phrases: orEmpty(t.Phrases), Dropped: t.Dropped,
	}
	if t.Reason != 0 {
		out.EndReason = pageapi.DictationEnd(v1.DictationEndReason(t.Reason).String())
	}
	return out, nil
}

func (p dictationSession) Changes(pageapi.None) []plugin.Change {
	return []plugin.Change{
		calm(plugin.On(p.Bus, func(e dictation.SessionEvent) bool { return e.Kind != dictation.SessionLevel })),
		calm(plugin.On[dictation.Changed](p.Bus, nil)), // one began
	}
}

package pageop

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/dictation"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Dictation is the dictation store (*dictation.Store). It has no way to what is said: that is for
// who opened the session, over DictationService.
type Dictation interface {
	Snapshot() dictation.Snapshot
}

var _ Dictation = (*dictation.Store)(nil)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.DictationStatus, dictationStatus{d}) })
}

// dictationStatus is how dictation is. What the store also passes on for the app's own window and
// its settings is not in it: the preferences, the microphones, the Mac, what macOS lets the hold
// key do, and who dictates.
type dictationStatus struct{ Deps }

func (dictationStatus) Normalize(*pageapi.None) error { return nil }

func (p dictationStatus) Read(context.Context, pageapi.None) (pageapi.DictationSummary, error) {
	s := p.Dictation.Snapshot()
	out := pageapi.DictationSummary{
		Enabled: s.Enabled, State: named[pageapi.DictationState](v1.DictationState(s.State)), Error: s.Error, MicDenied: s.MicDenied,
		Model: pageapi.DictationModel{Name: s.Model.Name, SizeBytes: int(s.Model.Size), Downloaded: s.Model.Downloaded},
	}
	if d := s.Model.Download; d != nil {
		out.Model.Download = &pageapi.DictationDownload{ReceivedBytes: int(d.Received), TotalBytes: int(d.Total), BytesPerSecond: int(d.BytesPerSecond)}
	}
	if x := s.Session; x != nil {
		out.Session = &pageapi.DictationOpenSession{ID: x.ID, StartedAt: utc(x.StartedAt), Stopping: x.Stopping}
	}
	return out, nil
}

func (p dictationStatus) Changes(pageapi.None) []plugin.Change {
	return []plugin.Change{calm(plugin.On[dictation.Changed](p.Bus, nil))}
}

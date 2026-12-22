package pageapi

import "time"

// Dictation into the app and, with the hold key, anywhere on the Mac. A page gets how it is, never
// what is said or its sound: the user may be dictating into any other app.
var (
	// DictationStatus is dictation.status.
	DictationStatus = watch[None, DictationSummary]("dictation.status", AnyPage, "Whether dictation can be used, and whether the user dictates now. What they say is in no read. While the model is downloaded model.download moves often: select what you show.")
)

// DictationState is how dictation is.
type DictationState string

func (DictationState) Values() []string {
	return []string{"disabled", "no-model", "downloading", "loading", "ready", "unloaded", "listening", "error"}
}

// DictationSummary is dictation.status's result.
type DictationSummary struct {
	Enabled   bool                  `json:"enabled" doc:"The setting dictation.enabled."`
	State     DictationState        `json:"state" doc:"unloaded: the Mac was short of memory, and the model is loaded again for the next session."`
	Error     string                `json:"error,omitempty" doc:"Why it does not work, or why the last download failed."`
	MicDenied bool                  `json:"micDenied" doc:"macOS does not let the app use the microphone."`
	Model     DictationModel        `json:"model"`
	Session   *DictationOpenSession `json:"session,omitempty" doc:"The session that is open. Left out when the user does not dictate."`
}

// DictationModel is the speech model.
type DictationModel struct {
	Name       string             `json:"name"`
	SizeBytes  int                `json:"sizeBytes"`
	Downloaded bool               `json:"downloaded"`
	Download   *DictationDownload `json:"download,omitempty" doc:"Left out when none runs."`
}

// DictationDownload is how far the model's download is.
type DictationDownload struct {
	ReceivedBytes  int `json:"receivedBytes"`
	TotalBytes     int `json:"totalBytes"`
	BytesPerSecond int `json:"bytesPerSecond,omitempty" doc:"Left out until it is known."`
}

// DictationOpenSession is the session that is open.
type DictationOpenSession struct {
	ID        string    `json:"id" doc:"What dictation.stop takes as session."`
	StartedAt time.Time `json:"startedAt,omitzero"`
	Stopping  bool      `json:"stopping" doc:"The user has stopped, and the last words are still being written."`
}

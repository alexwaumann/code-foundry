package pageapi

import "time"

// Dictation into the app and, with the hold key, anywhere on the Mac. A page gets the words and
// how it all is, never the sound: neither the audio nor its level.
var (
	// DictationStatus is dictation.status.
	DictationStatus = watch[None, DictationSummary]("dictation.status", AnyPage, "Whether dictation can be used, and what with: the model, the microphones and the permission of macOS. While the model is downloaded model.download moves often: select what you show.")
	// DictationSession is dictation.session.
	DictationSession = watch[None, DictationTranscript]("dictation.session", AnyPage, "What the user dictates, phrase by phrase, wherever it goes. After a session ends it stays here until the next one begins or the app's daemon restarts.")
)

// DictationState is how dictation is.
type DictationState string

func (DictationState) Values() []string {
	return prefixed("DICTATION_STATE_", "DISABLED", "NO_MODEL", "DOWNLOADING", "LOADING", "READY", "UNLOADED", "LISTENING", "ERROR")
}

// DictationSummary is dictation.status's result.
type DictationSummary struct {
	Enabled        bool                    `json:"enabled" doc:"The setting dictation.enabled."`
	State          DictationState          `json:"state" doc:"UNLOADED: the Mac was short of memory, and the model is loaded again for the next session."`
	Error          string                  `json:"error,omitempty" doc:"Why it does not work, or why the last download failed."`
	Model          DictationModel          `json:"model"`
	Hardware       DictationHardware       `json:"hardware"`
	Session        *DictationOpenSession   `json:"session,omitempty" doc:"The session that is open. dictation.session has what is said."`
	MicDenied      bool                    `json:"micDenied" doc:"macOS does not let the app use the microphone."`
	Accessibility  *DictationAccessibility `json:"accessibility,omitempty" doc:"What macOS lets the hold key do. Left out until the app's window has said so."`
	Inputs         *DictationInputs        `json:"inputs,omitempty" doc:"The microphones. Left out until the app's window has listed them."`
	MicrophonePick *DictationMicrophone    `json:"microphonePick,omitempty" doc:"The one a session would use now."`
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
	BytesPerSecond int `json:"bytesPerSecond" doc:"0 until it is known."`
}

// DictationHardware is what the model runs on.
type DictationHardware struct {
	Chip        string `json:"chip"`
	MemoryBytes int    `json:"memoryBytes"`
	M1Family    bool   `json:"m1Family" doc:"A phrase takes some seconds on these."`
}

// DictationOpenSession is the session that is open.
type DictationOpenSession struct {
	ID        string    `json:"id"`
	ClientID  string    `json:"clientId" doc:"Who dictates: system for the hold key outside the app, anything else for a composer."`
	StartedAt time.Time `json:"startedAt,omitzero"`
	Stopping  bool      `json:"stopping" doc:"The user has stopped, and the last words are still being written."`
}

// DictationAccessibility is what macOS lets the hold key do.
type DictationAccessibility struct {
	Granted    bool   `json:"granted"`
	TapSilent  bool   `json:"tapSilent" doc:"It is granted, and no key reaches the app until it starts again."`
	ListName   string `json:"listName" doc:"What System Settings calls the list to add the app to."`
	Executable string `json:"executable" doc:"What to add there."`
}

// DictationTransport is how a microphone is connected.
type DictationTransport string

func (DictationTransport) Values() []string {
	return []string{"built_in", "bluetooth", "usb", "virtual", "continuity", "other"}
}

// DictationInputs is the Mac's microphones.
type DictationInputs struct {
	Devices        []DictationInput `json:"devices"`
	DefaultUID     string           `json:"defaultUid,omitempty" doc:"The one that macOS would use."`
	LidClosed      bool             `json:"lidClosed" doc:"The built-in one is then off, though it is in the list."`
	MicrophoneName string           `json:"microphoneName,omitempty" doc:"The name of the one in the setting dictation.microphone, also when it is not connected."`
}

// DictationInput is a microphone.
type DictationInput struct {
	UID       string             `json:"uid"`
	Name      string             `json:"name"`
	Transport DictationTransport `json:"transport"`
}

// DictationPickState is how a microphone came to be the one.
type DictationPickState string

func (DictationPickState) Values() []string {
	return []string{"plain", "avoiding", "named", "missing"}
}

// DictationMicrophone is the microphone that a session would use.
type DictationMicrophone struct {
	State       DictationPickState `json:"state" doc:"plain: the one of macOS. avoiding: another one, as the one of macOS is a Bluetooth headset. named: the one in the settings. missing: that one is not connected."`
	Name        string             `json:"name,omitempty" doc:"With avoiding, the one that is used."`
	DefaultName string             `json:"defaultName,omitempty" doc:"With avoiding, the one that is not."`
}

// DictationEnd is why a session ended.
type DictationEnd string

func (DictationEnd) Values() []string {
	return prefixed("DICTATION_END_REASON_", "STOPPED", "SILENCE", "DISABLED", "ERROR", "DISCARDED")
}

// DictationTranscript is dictation.session's result.
type DictationTranscript struct {
	ID        string       `json:"id,omitempty" doc:"Left out if there was no session yet, and then so is the rest."`
	ClientID  string       `json:"clientId,omitempty" doc:"As in dictation.status."`
	Open      bool         `json:"open" doc:"The session goes on."`
	StartedAt time.Time    `json:"startedAt,omitzero"`
	EndReason DictationEnd `json:"endReason,omitempty" doc:"DISCARDED: the user cancelled it, and what was not a phrase yet is dropped."`
	Phrases   []string     `json:"phrases" doc:"In order, each as it is inserted. A line break is meant, and can be all of one."`
	Dropped   int          `json:"dropped" doc:"How many phrases there were before these: the last 500 are kept. dropped and the length of phrases together only grow in a session."`
}

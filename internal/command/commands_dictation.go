package command

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// dictation.* (docs/notes/dictation-2-daemon.md): voice dictation into the composers.
// The GUI's mic runs dictation.toggle in the focused composer (it has no default chord:
// the hold key starts dictation, and a user may still bind one); the rest are for the
// CLI and the settings page's model row.

// ViewDictationToggle is the ShowView name of dictation.toggle: an action on the window's
// focused composer, like ViewComposerHistory. The GUI presents the command itself in the
// window it was pressed in; the CLI's reaches every window, where a window without a
// focused composer ignores it.
const ViewDictationToggle = "dictation.toggle"

// ViewDictationHold is the ShowView name of dictation.hold: the hold key, routed to a
// composer (docs/notes/dictate-anywhere.md). Its "phase" param is one of the
// DictationHold* phases. The window starts and stops its own session with them, so the
// composer's session has one state machine, the one the mic already uses.
const ViewDictationHold = "dictation.hold"

// The phases of dictation.hold: the key went down, it came up after a counted hold, or
// the hold was discarded (too short, or a shortcut).
const (
	DictationHoldPress   = "press"
	DictationHoldRelease = "release"
	DictationHoldDiscard = "discard"
)

// ViewDictationAllow is the ShowView name of dictation.allow. Only the GUI host acts on
// it, on UiService.WatchIntents: AXIsProcessTrustedWithOptions has to run in the process
// that needs the grant. Windows ignore it.
const ViewDictationAllow = "dictation.allow"

// DictationPasteLast and DictationRecentOpen are commands, and the ShowView names they emit. Like
// dictation.allow, only the GUI host acts on them: it alone has the dictated words
// (docs/notes/dictation-recent.md). DictationPasteLast's keybinding is also the chord that the
// host listens for in every app.
const (
	DictationPasteLast  = "dictation.paste-last"
	DictationRecentOpen = "dictation.recent.open"
)

// DictationHoldPause and DictationHoldResume are such commands too: the host has the key
// (docs/notes/dictation-menu-bar.md).
const (
	DictationHoldPause  = "dictation.hold.pause"
	DictationHoldResume = "dictation.hold.resume"
)

// DictationBackend is the slice of DictationService the dictation.* commands need, in
// generated Connect signatures (see TerminalBackend for why).
type DictationBackend interface {
	Download(context.Context, *connect.Request[v1.DownloadDictationModelRequest]) (*connect.Response[v1.DownloadDictationModelResponse], error)
	CancelDownload(context.Context, *connect.Request[v1.CancelDictationDownloadRequest]) (*connect.Response[v1.CancelDictationDownloadResponse], error)
	RemoveModel(context.Context, *connect.Request[v1.RemoveDictationModelRequest]) (*connect.Response[v1.RemoveDictationModelResponse], error)
	Start(context.Context, *connect.Request[v1.StartDictationRequest]) (*connect.Response[v1.StartDictationResponse], error)
	Stop(context.Context, *connect.Request[v1.StopDictationRequest]) (*connect.Response[v1.StopDictationResponse], error)
	AddTerm(context.Context, *connect.Request[v1.AddDictationTermRequest]) (*connect.Response[v1.AddDictationTermResponse], error)
	EditTerm(context.Context, *connect.Request[v1.EditDictationTermRequest]) (*connect.Response[v1.EditDictationTermResponse], error)
	RemoveTerm(context.Context, *connect.Request[v1.RemoveDictationTermRequest]) (*connect.Response[v1.RemoveDictationTermResponse], error)
}

var (
	_ DictationBackend = codefoundryv1connect.DictationServiceHandler(nil)
	_ DictationBackend = codefoundryv1connect.DictationServiceClient(nil)
)

// DictationDeps are the dependencies of the dictation.* commands. Nil Dictation or
// Status make them fail with Unimplemented, or unavailable.
type DictationDeps struct {
	Dictation DictationBackend
	// Status is the dictation snapshot now.
	Status  func() *v1.DictationSnapshot
	Emitter Emitter
}

const dictationCategory = "Dictation"

// DictationSummary is a one-line description of a dictation snapshot ("ready", "off",
// "downloading the model: 557 MB of 874 MB", ...), plus a line per source after a
// download that failed from several.
func DictationSummary(s *v1.DictationSnapshot) string {
	if s == nil {
		return "dictation unavailable"
	}
	m := s.GetModel()
	var out string
	switch s.GetState() {
	case v1.DictationState_DICTATION_STATE_DISABLED:
		out = "off"
		if !m.GetDownloaded() {
			out += "; the model is not downloaded (dictation.download)"
		}
	case v1.DictationState_DICTATION_STATE_NO_MODEL:
		out = "on, but the model is not downloaded (dictation.download)"
	case v1.DictationState_DICTATION_STATE_DOWNLOADING:
		d := m.GetDownload()
		out = fmt.Sprintf("downloading the model: %s of %s", megabytes(d.GetReceivedBytes()), megabytes(d.GetTotalBytes()))
		if bps := d.GetBytesPerSecond(); bps > 0 {
			out += fmt.Sprintf(" at %s/s", megabytes(bps))
		}
	case v1.DictationState_DICTATION_STATE_LOADING:
		out = "loading the model"
	case v1.DictationState_DICTATION_STATE_READY:
		out = "ready"
	case v1.DictationState_DICTATION_STATE_UNLOADED:
		out = "unloaded; it loads again when you next dictate"
	case v1.DictationState_DICTATION_STATE_LISTENING:
		out = fmt.Sprintf("listening (session %s)", s.GetSession().GetId())
	case v1.DictationState_DICTATION_STATE_ERROR:
		return "failed: " + s.GetError()
	default:
		out = "unknown"
	}
	if e := s.GetError(); strings.Contains(e, "\n") {
		// A download that failed from every source: one line per source.
		out += "\n" + e
	} else if e != "" {
		out += "; " + e
	}
	if s.GetMicDenied() {
		out += "; macOS denied the microphone"
	}
	return out
}

func megabytes(n int64) string { return fmt.Sprintf("%d MB", n/1_000_000) }

// RegisterDictation registers dictation.toggle, dictation.hold, dictation.hold.pause, dictation.hold.resume, dictation.allow,
// dictation.paste-last, dictation.recent.open, dictation.start, dictation.stop, dictation.download, dictation.download.cancel,
// dictation.remove, dictation.status and dictation.vocabulary.*.
func RegisterDictation(r *Registry, d DictationDeps) error {
	if d.Dictation == nil {
		d.Dictation = codefoundryv1connect.UnimplementedDictationServiceHandler{}
	}
	status := func() *v1.DictationSnapshot {
		if d.Status == nil {
			return nil
		}
		return d.Status()
	}
	// The mic works once dictation is on and the model is there.
	usable := func(Context) bool { s := status(); return s.GetEnabled() && s.GetModel().GetDownloaded() }
	state := func() v1.DictationState { return status().GetState() }
	enabled := func(Context) bool { return status().GetEnabled() }
	// forHost is a command that only the GUI host can carry out.
	forHost := func(name string) func(context.Context, Context, Args) (Result, error) {
		return func(_ context.Context, uctx Context, _ Args) (Result, error) {
			if d.Emitter == nil {
				return Result{}, fmt.Errorf("%w: the app is not open", ErrUnavailable)
			}
			return EmitTo(d.Emitter, showViewIntent(name, nil)).CLIResult(uctx), nil
		}
	}
	off := func(Context) string { return "dictation is off (Settings → Dictation)" }
	// holdKey is whether the host hears the hold key, paused or not.
	holdKey := func(paused bool) func(Context) bool {
		return func(Context) bool {
			s := status()
			return s.GetEnabled() && s.GetAccessibility().GetGranted() && s.GetAccessibility().GetPaused() == paused
		}
	}
	noHoldKey := func(otherwise string) func(Context) string {
		return func(Context) string {
			s := status()
			switch {
			case !s.GetEnabled():
				return "dictation is off (Settings → Dictation)"
			case s.GetAccessibility() == nil:
				return "the app is not open"
			case !s.GetAccessibility().GetGranted():
				return "macOS does not let the app hear the hold key (dictation.allow)"
			}
			return otherwise
		}
	}
	return r.RegisterAll(append(vocabularyCommands(r, d, status),
		Command{
			Name:        "dictation.toggle",
			JSON:        emitJSON,
			Title:       "Dictate",
			Description: "Start or stop dictating into the focused composer. Speech is transcribed on this Mac; each phrase lands at the caret.",
			Category:    dictationCategory,
			When:        usable,
			WhyUnavailable: func(Context) string {
				if !status().GetEnabled() {
					return "dictation is off (Settings → Dictation)"
				}
				return "the dictation model is not downloaded (dictation.download)"
			},
			Run: func(_ context.Context, uctx Context, _ Args) (Result, error) {
				if d.Emitter == nil {
					return Result{}, fmt.Errorf("%w: no app windows to dictate in", ErrUnavailable)
				}
				return EmitTo(d.Emitter, showViewIntent(ViewDictationToggle, nil)).CLIResult(uctx), nil
			},
		},
		Command{
			Internal:     ForWindow,
			Name:         "dictation.hold",
			JSON:         emitJSON,
			NoPalette:    true,
			NoKeybinding: true,
			Title:        "Hold to Dictate",
			Description: "The hold key pressed or let go, for the composer dictation.toggle would pick. The GUI host runs this when the key goes down with " +
				"Code Foundry in front; the window opens and ends the session.",
			Category: dictationCategory,
			Args: []ArgSpec{
				{Name: "phase", Type: Enum, Enum: []string{DictationHoldPress, DictationHoldRelease, DictationHoldDiscard}, Default: DictationHoldPress,
					Description: "press, release (transcribe the rest) or discard (drop it)"},
			},
			Run: func(_ context.Context, uctx Context, a Args) (Result, error) {
				phase := a.String("phase")
				if d.Emitter == nil {
					return Result{}, fmt.Errorf("%w: no app windows to dictate in", ErrUnavailable)
				}
				return EmitTo(d.Emitter, showViewIntent(ViewDictationHold, map[string]string{"phase": phase})).CLIResult(uctx), nil
			},
		},
		// The window's alone, as the menu bar item is the user's: nobody else has the user's keys to
		// switch off.
		Command{
			Internal: ForWindow,
			Name:     DictationHoldPause,
			JSON:     emitJSON,
			Title:    "Pause Dictation Hold Key",
			Description: "The hold key does nothing until it is resumed, or until the app quits. A hands-free dictation ends and its text " +
				"lands; Dictate and the menu bar item still start one.",
			Category:       dictationCategory,
			When:           holdKey(false),
			WhyUnavailable: noHoldKey("the hold key is paused already"),
			Run:            forHost(DictationHoldPause),
		},
		Command{
			Internal:       ForWindow,
			Name:           DictationHoldResume,
			JSON:           emitJSON,
			Title:          "Resume Dictation Hold Key",
			Description:    "Let the hold key dictate again after dictation.hold.pause.",
			Category:       dictationCategory,
			When:           holdKey(true),
			WhyUnavailable: noHoldKey("the hold key is not paused"),
			Run:            forHost(DictationHoldResume),
		},
		Command{
			Name:        "dictation.allow",
			JSON:        emitJSON,
			Title:       "Allow the Dictation Hold Key",
			Description: "Ask macOS to let Code Foundry hear the hold key and paste, and open the list in System Settings where that is turned on.",
			Category:    dictationCategory,
			When: func(Context) bool {
				s := status()
				return s.GetEnabled() && s.GetAccessibility() != nil && !s.GetAccessibility().GetGranted()
			},
			WhyUnavailable: func(Context) string {
				s := status()
				switch {
				case !s.GetEnabled():
					return "dictation is off (Settings → Dictation)"
				case s.GetAccessibility() == nil:
					return "the app is not open"
				}
				return "macOS already allows it"
			},
			Run: func(_ context.Context, uctx Context, _ Args) (Result, error) {
				if d.Emitter == nil {
					return Result{}, fmt.Errorf("%w: no app to ask from", ErrUnavailable)
				}
				return EmitTo(d.Emitter, showViewIntent(ViewDictationAllow, nil)).CLIResult(uctx), nil
			},
		},
		// Both are the window's alone: an agent or a plugin that ran them would have words the user
		// dictated typed where it can read them.
		Command{
			Internal: ForWindow,
			Name:     DictationPasteLast,
			JSON:     emitJSON,
			Title:    "Paste Last Dictation",
			Description: "Paste the newest dictation again, into the app in front. Its keybinding works in every app, and held down it opens the " +
				"recent dictations instead.",
			Category:         dictationCategory,
			Keybindings:      []string{"alt+shift+v"},
			KeybindingsYield: true,
			When:             enabled,
			WhyUnavailable:   off,
			Run:              forHost(DictationPasteLast),
		},
		Command{
			Internal:       ForWindow,
			Name:           DictationRecentOpen,
			JSON:           emitJSON,
			Title:          "Recent Dictations",
			Description:    "Choose one of the last 20 dictations to paste or copy. They are kept in the app's memory until it quits.",
			Category:       dictationCategory,
			When:           enabled,
			WhyUnavailable: off,
			Run:            forHost(DictationRecentOpen),
		},
		Command{
			Name:         "dictation.start",
			JSON:         dictationJSON,
			NoPalette:    true,
			NoKeybinding: true,
			Title:        "Start Dictation",
			Description: "Open a dictation session: the app's microphone listens until dictation.stop, 30 s without speech, or 2 min without any audio. " +
				"Prints the session id. Refused while another composer is dictating.",
			Category: dictationCategory,
			Args:     []ArgSpec{},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				res, err := d.Dictation.Start(ctx, connect.NewRequest(&v1.StartDictationRequest{ClientId: "cli"}))
				if err != nil {
					return Result{}, err
				}
				id := res.Msg.GetSessionId()
				return dictationResult(ctx, r, "listening (session "+id+")")
			},
		},
		Command{
			Name:         "dictation.stop",
			JSON:         dictationJSON,
			NoPalette:    true,
			NoKeybinding: true,
			Title:        "Stop Dictation",
			Description:  "End a dictation session (default: the open one), transcribing the speech it holds first unless --flush=false.",
			Category:     dictationCategory,
			Args: []ArgSpec{
				{Name: "session", Type: String, Description: "Session id (default: the open session)"},
				{Name: "flush", Type: Bool, Default: "true", Description: "Transcribe the last phrase before stopping"},
			},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				id := a.String("session")
				if id == "" {
					id = status().GetSession().GetId()
				}
				if id == "" {
					return dictationResult(ctx, r, "nobody is dictating")
				}
				if _, err := d.Dictation.Stop(ctx, connect.NewRequest(&v1.StopDictationRequest{SessionId: id, Flush: a.Bool("flush")})); err != nil {
					return Result{}, err
				}
				return dictationResult(ctx, r, "stopped "+id)
			},
		},
		Command{
			Name:  "dictation.download",
			JSON:  dictationJSON,
			Title: "Download Dictation Model",
			Description: "Download the Whisper model dictation uses (about 0.9 GB, once) in the background; an interrupted download resumes. " +
				"Dictation turns on when it finishes.",
			Category: dictationCategory,
			When: func(Context) bool {
				s := status()
				return s != nil && !s.GetModel().GetDownloaded() && s.GetModel().GetDownload() == nil
			},
			WhyUnavailable: func(Context) string {
				if status().GetModel().GetDownloaded() {
					return "the model is already downloaded"
				}
				return "the model is downloading"
			},
			Run: func(ctx context.Context, _ Context, _ Args) (Result, error) {
				res, err := d.Dictation.Download(ctx, connect.NewRequest(&v1.DownloadDictationModelRequest{}))
				if err != nil {
					return Result{}, err
				}
				s := res.Msg.GetSnapshot()
				return dictationResult(ctx, r, fmt.Sprintf("downloading %s (%s); dictation turns on when it finishes (dictation.status shows progress)",
					s.GetModel().GetName(), megabytes(s.GetModel().GetSizeBytes())))
			},
		},
		Command{
			Name:        "dictation.download.cancel",
			JSON:        dictationJSON,
			Title:       "Cancel Dictation Model Download",
			Description: "Stop downloading the dictation model, keeping what arrived so the next download resumes.",
			Category:    dictationCategory,
			When:        func(Context) bool { return state() == v1.DictationState_DICTATION_STATE_DOWNLOADING },
			WhyUnavailable: func(Context) string {
				return "the model is not downloading"
			},
			Run: func(ctx context.Context, _ Context, _ Args) (Result, error) {
				if _, err := d.Dictation.CancelDownload(ctx, connect.NewRequest(&v1.CancelDictationDownloadRequest{})); err != nil {
					return Result{}, err
				}
				return dictationResult(ctx, r, "download canceled")
			},
		},
		Command{
			Name:         "dictation.remove",
			JSON:         dictationJSON,
			Title:        "Remove Dictation Model",
			Description:  "Delete the dictation model from this Mac, stopping dictation until it is downloaded again.",
			Category:     dictationCategory,
			Confirm:      "Remove the dictation model? Dictation stops until you download it again (about 0.9 GB).",
			ConfirmLabel: "Remove",
			When: func(Context) bool {
				m := status().GetModel()
				return m.GetDownloaded() || m.GetDownload() != nil
			},
			WhyUnavailable: func(Context) string { return "the model is not downloaded" },
			Run: func(ctx context.Context, _ Context, _ Args) (Result, error) {
				if _, err := d.Dictation.RemoveModel(ctx, connect.NewRequest(&v1.RemoveDictationModelRequest{})); err != nil {
					return Result{}, err
				}
				return dictationResult(ctx, r, "dictation model removed")
			},
		},
		Command{
			Name:         "dictation.status",
			JSON:         dictationJSON,
			NoPalette:    true,
			NoKeybinding: true,
			ReadOnly:     true,
			Title:        "Dictation Status",
			Description:  "Show dictation's state: on or off, the model and its download, the open session.",
			Category:     dictationCategory,
			Run: func(ctx context.Context, _ Context, _ Args) (Result, error) {
				s := status()
				if s == nil {
					return Result{}, errors.New("dictation is unavailable in this daemon")
				}
				return dictationResult(ctx, r, "dictation: "+DictationSummary(s))
			},
		},
	)...)
}

// dictationJSON is the --json of the dictation verbs: dictation as dictation.status has it.
var dictationJSON = reflect.TypeFor[pageapi.DictationSummary]()

// dictationResult is msg, and dictation as dictation.status has it now.
func dictationResult(ctx context.Context, r *Registry, msg string) (Result, error) {
	return changed[pageapi.DictationSummary](ctx, r, Result{Message: msg}, "dictation.status", nil, nil), nil
}

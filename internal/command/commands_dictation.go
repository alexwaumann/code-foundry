package command

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// dictation.*: voice dictation into the composers. The GUI's mic runs dictation.toggle
// in the focused composer (it has no default chord: the hold key starts dictation, and
// a user may still bind one); the model and the vocabulary are for everybody, and the
// rest is the window's.

// ViewDictationToggle is the ShowView name of dictation.toggle: an action on the window's
// focused composer, like ViewComposerHistory. The GUI presents the command itself in the
// window it was pressed in; the CLI's reaches every window, where a window without a
// focused composer ignores it.
const ViewDictationToggle = "dictation.toggle"

// ViewDictationHold is the ShowView name of dictation.hold-key --phase: the hold key, routed
// to a composer. Its "phase" param is one of the DictationHold* phases. The window starts
// and stops its own session with them, so the composer's session has one state
// machine, the one the mic already uses.
const ViewDictationHold = "dictation.hold-key"

// The phases of dictation.hold-key: the key went down, it came up after a counted hold, or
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
// dictation.allow, only the GUI host acts on them: it alone has the dictated words.
// DictationPasteLast's keybinding is also the chord that the host listens for in every app.
const (
	DictationPasteLast  = "dictation.paste-last"
	DictationRecentOpen = "dictation.recent.open"
)

// DictationHoldPause and DictationHoldResume are the ShowView names of dictation.hold-key
// --paused: like those, only the GUI host acts on them, as it has the key.
const (
	DictationHoldPause  = "dictation.hold-key.pause"
	DictationHoldResume = "dictation.hold-key.resume"
)

// DictationBackend is what the dictation.* commands need of internal/api's Dictation.
type DictationBackend interface {
	Download(context.Context) (*v1.DictationSnapshot, error)
	CancelDownload(context.Context) (*v1.DictationSnapshot, error)
	RemoveModel(context.Context) (*v1.DictationSnapshot, error)
	AddTerm(ctx context.Context, term *v1.DictationTerm) error
	EditTerm(ctx context.Context, spelling string, term *v1.DictationTerm, keepMisheard bool) error
	RemoveTerm(ctx context.Context, spelling string) error
	// Learn adds what the corrections teach to the vocabulary, and says what it added or changed.
	Learn(ctx context.Context, texts []DictationCorrection) []LearnedDictationTerm
	// The undo of Learn, a part for each term: how it stands, taking it back, and the spelling
	// that its way back (dictation.vocabulary.remove) names.
	LearnStands(p undo.Part) (undo.Where, string)
	Unlearn(ctx context.Context, p undo.Part) error
	LearnedSpelling(p undo.Part) (string, error)
	// The undo of RemoveTerm, of one part: how it stands, putting the term back, and the spelling
	// that its way back (dictation.vocabulary.add) names.
	RemoveStands(p undo.Part) (undo.Where, string)
	RestoreTerm(ctx context.Context, p undo.Part) error
	RemovedSpelling(p undo.Part) (string, error)
}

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
			out += "; the model is not downloaded (dictation.model.download)"
		}
	case v1.DictationState_DICTATION_STATE_NO_MODEL:
		out = "on, but the model is not downloaded (dictation.model.download)"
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

// RegisterDictation registers dictation.status, dictation.model.download, dictation.model.remove and
// dictation.vocabulary.*, and the window's dictation.toggle, dictation.hold-key, dictation.allow,
// dictation.paste-last and dictation.recent.open.
func RegisterDictation(r *Registry, d DictationDeps) error {
	status := func() *v1.DictationSnapshot {
		if d.Status == nil {
			return nil
		}
		return d.Status()
	}
	// The mic works once dictation is on and the model is there.
	usable := func(Context) bool { s := status(); return s.GetEnabled() && s.GetModel().GetDownloaded() }
	downloading := func() bool { return status().GetState() == v1.DictationState_DICTATION_STATE_DOWNLOADING }
	enabled := func(Context) bool { return status().GetEnabled() }
	// forHost is a command that only the GUI host can carry out.
	forHost := func(name string) func(context.Context, Context, Args) (Result, error) {
		return func(_ context.Context, uctx Context, _ Args) (Result, error) {
			if d.Emitter == nil {
				return Result{}, Passing("the app is not open")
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
				return "macOS does not let the app hear the hold key (Settings → Dictation → Allow)"
			}
			return otherwise
		}
	}
	return r.RegisterAll(needs(d.Dictation, append(vocabularyCommands(r, d, status), learnCommand(d),
		Command{
			Internal:    ForWindow,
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
				return "the dictation model is not downloaded (dictation.model.download)"
			},
			Run: func(_ context.Context, uctx Context, _ Args) (Result, error) {
				if d.Emitter == nil {
					return Result{}, Passing("no app windows to dictate in")
				}
				return EmitTo(d.Emitter, showViewIntent(ViewDictationToggle, nil)).CLIResult(uctx), nil
			},
		},
		// The window's alone, as the menu bar item is the user's: nobody else has the user's keys to
		// switch off, or to press.
		Command{
			Internal:     ForWindow,
			Name:         "dictation.hold-key",
			JSON:         emitJSON,
			NoPalette:    true,
			NoKeybinding: true,
			Title:        "Dictation Hold Key",
			Description: "The hold key: with phase, pressed or let go, for the composer dictation.toggle would pick (the GUI host runs it when the key " +
				"goes down with Code Foundry in front; the window opens and ends the session). With paused, it does nothing until it is resumed, " +
				"or until the app quits: a hands-free dictation ends and its text lands; Dictate and the menu bar item still start one.",
			Category: dictationCategory,
			Args: []ArgSpec{
				{Name: "phase", Type: Enum, Enum: []string{DictationHoldPress, DictationHoldRelease, DictationHoldDiscard},
					Description: "press, release (transcribe the rest) or discard (drop it)"},
				{Name: "paused", Type: Bool, Description: "Pause the hold key (true) or let it dictate again (false)"},
			},
			Rows: []Row{
				{Args: map[string]string{"paused": "true"}, Title: "Pause Dictation Hold Key", When: holdKey(false)},
				{Args: map[string]string{"paused": "false"}, Title: "Resume Dictation Hold Key", When: holdKey(true)},
			},
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				switch {
				case a.Has("phase") == a.Has("paused"):
					return Result{}, InvalidArg("phase", "give phase or paused")
				case a.Has("phase"):
					if d.Emitter == nil {
						return Result{}, Passing("no app windows to dictate in")
					}
					return EmitTo(d.Emitter, showViewIntent(ViewDictationHold, map[string]string{"phase": a.String("phase")})).CLIResult(uctx), nil
				}
				paused := a.Bool("paused")
				if !holdKey(!paused)(uctx) {
					why := "the hold key is paused already"
					if !paused {
						why = "the hold key is not paused"
					}
					if s := status(); s.GetEnabled() && s.GetAccessibility() == nil {
						return Result{}, Passing("the app is not open")
					}
					return Result{}, NotApplicable("%s", noHoldKey(why)(uctx))
				}
				view := DictationHoldPause
				if !paused {
					view = DictationHoldResume
				}
				return forHost(view)(ctx, uctx, a)
			},
		},
		Command{
			Internal:    ForWindow,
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
			// The host says whether macOS allows it once the app is open.
			WhenUnknown: func(Context) bool { s := status(); return s.GetEnabled() && s.GetAccessibility() == nil },
			Run: func(_ context.Context, uctx Context, _ Args) (Result, error) {
				if d.Emitter == nil {
					return Result{}, Passing("no app to ask from")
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
			Name:  "dictation.model.download",
			Page:  &PageAction{Changes: []string{"dictation.status"}},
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
				s, err := d.Dictation.Download(ctx)
				if err != nil {
					return Result{}, err
				}
				return dictationResult(ctx, r, fmt.Sprintf("downloading %s (%s); dictation turns on when it finishes (dictation.status shows progress)",
					s.GetModel().GetName(), megabytes(s.GetModel().GetSizeBytes())))
			},
		},
		Command{
			Name:  "dictation.model.remove",
			Page:  &PageAction{Changes: []string{"dictation.status"}},
			JSON:  dictationJSON,
			Title: "Remove Dictation Model",
			// While the model downloads, it is the download that stops: the palette names that.
			DynamicTitle: func(Context) string {
				if downloading() {
					return "Cancel Dictation Model Download"
				}
				return ""
			},
			Description: "Delete the dictation model from this Mac, stopping dictation until it is downloaded again. While it downloads, " +
				"stop the download instead, keeping what arrived so the next download resumes.",
			Category:     dictationCategory,
			Confirm:      "Remove the dictation model? Dictation stops until you download it again (about 0.9 GB).",
			ConfirmLabel: "Remove",
			// A download that stops loses nothing: it resumes. The user's own removal is downloaded
			// again from the app's message.
			ConfirmIf: othersAsked(func(context.Context, Context, Args) bool { return !downloading() }),
			When: func(Context) bool {
				m := status().GetModel()
				return m.GetDownloaded() || m.GetDownload() != nil
			},
			WhyUnavailable: func(Context) string { return "the model is not downloaded" },
			Run: func(ctx context.Context, _ Context, _ Args) (Result, error) {
				if downloading() {
					if _, err := d.Dictation.CancelDownload(ctx); err != nil {
						return Result{}, err
					}
					return dictationResult(ctx, r, "download canceled")
				}
				if _, err := d.Dictation.RemoveModel(ctx); err != nil {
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
	)...)...)
}

// dictationJSON is the --json of the dictation verbs: dictation as dictation.status has it.
var dictationJSON = reflect.TypeFor[pageapi.DictationSummary]()

// dictationResult is msg, and dictation as dictation.status has it now.
func dictationResult(ctx context.Context, r *Registry, msg string) (Result, error) {
	return changed[pageapi.DictationSummary](ctx, r, Result{Message: msg}, "dictation.status", nil, nil), nil
}

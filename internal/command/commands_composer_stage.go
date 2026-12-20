package command

import (
	"context"
	"fmt"
	"reflect"
	"strings"
	"unicode/utf8"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// composerStageText is composer.stage's text: "windows=1 thread=s-…", or that no window shows
// the thread. Its JSON is the action's (pageapi.ComposerStaged).
func composerStageText(staged bool, windows int, thread string) string {
	if !staged {
		return fmt.Sprintf("no app window shows thread %s: nothing was staged", thread)
	}
	return fmt.Sprintf("windows=%d thread=%s", windows, thread)
}

// composerStageMost is how long composer.stage's text may be, in characters, as the action has it.
const composerStageMost = 16384

// composerStageCommand is composer.stage: text in a thread's composer, not sent
// (UiIntent.StageComposer). For pages (cf.run from a page shown in a thread) and agents,
// so it is not in the palette. Only a window that shows the thread takes it, so the
// daemon sends nothing when no window does (ViewDeps.Viewed) and says so, exit 0: there
// was nothing wrong with the call.
func (d ViewDeps) composerStageCommand() Command {
	return Command{
		Name:      "composer.stage",
		JSON:      reflect.TypeFor[pageapi.ComposerStaged](),
		NoPalette: true,
		Title:     "Put Text in Composer",
		Description: "Put text in a thread's composer without sending it, in every app window that shows the thread, and focus its prompt: " +
			"it replaces an empty draft, else goes on a new line after it. The user reads, edits and sends it.",
		Category:     "View",
		NoKeybinding: true,
		Args: []ArgSpec{
			{Name: "text", Type: String, Required: true, Positional: true, Description: "The text to put in the composer"},
			{
				Name: "thread", Type: String, Context: ContextThread, ID: ThreadID,
				Description: "Thread whose composer gets the text (default: the thread this runs in, $CODE_FOUNDRY_THREAD; in the app: the selected one)" + IDHelp,
			},
		},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			text, id := a.String("text"), a.String("thread")
			if strings.TrimSpace(text) == "" {
				return Result{}, InvalidArg("text", "is empty")
			}
			if n := utf8.RuneCountInString(text); n > composerStageMost {
				return Result{}, InvalidArg("text", "is %d characters, more than %d", n, composerStageMost)
			}
			if id == "" {
				return Result{}, InvalidArg("thread", "needs a thread: pass its id as thread (--thread in the CLI, or run it inside a thread)")
			}
			if d.Thread != nil {
				if _, err := d.Thread.Get(ctx, connect.NewRequest(&v1.GetThreadRequest{Id: id})); err != nil {
					return Result{}, err
				}
			}
			out, windows := pageapi.ComposerStaged{ThreadID: id}, d.Emitter.Windows()
			if windows > 0 && (d.Viewed == nil || d.Viewed(id)) {
				windows, out.Staged = EmitTo(d.Emitter, &v1.UiIntent{Intent: &v1.UiIntent_StageComposer_{StageComposer: &v1.UiIntent_StageComposer{ThreadId: id, Text: text}}}).Windows, true
			}
			res := Result{JSON: out}
			if uctx.ActiveView == "" {
				res.Message = composerStageText(out.Staged, windows, id)
			}
			return res, nil
		},
	}
}

package command

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	composerstore "github.com/alexwaumann/code-foundry/internal/store/composer"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// What a page, a thread or the user's terminal puts in a thread's composer for the user to send
// (composer.stage), and how an app window takes it (composer.take). The daemon holds it
// (internal/store/composer) until a composer of the thread is on screen in a window: at once when
// one is, else when the thread is next shown, also after the window was reloaded or opened. It is
// never sent: the user reads, changes and sends it.

// ComposerDeps are RegisterComposer's dependencies.
type ComposerDeps struct {
	Emitter Emitter
	// Thread checks that a thread exists, and which is Ember's. Nil: nothing is checked.
	Thread ThreadGetter
	// Attachments stages the files, read as their caller may read them (internal/api). Nil:
	// composer.stage takes no attachments.
	Attachments AttachmentBackend
	// Viewed reports whether a window shows a thread now (PresenceDeps.Viewed). Nil: any window does.
	Viewed func(threadID string) bool
	// Held holds what is staged until a window takes it. Nil: the commands fail with Unimplemented.
	Held *composerstore.Store
}

// RegisterComposer registers composer.stage and composer.take.
func RegisterComposer(r *Registry, d ComposerDeps) error {
	return r.RegisterAll(d.stageCommand(), d.takeCommand())
}

const (
	// composerStageMost is how long composer.stage's text, and its quote, may be, in characters,
	// as the action has them.
	composerStageMost = 16384
	// quoteFileMost is how long a quote's file may be, in characters.
	quoteFileMost = 1024
	// stageAttachmentsMost is how many files one staging takes: as many as a message (the composer's MAX_ATTACHMENTS).
	stageAttachmentsMost = 10
)

// lineBreaks are all that a composer or a reader takes for the end of a line, as a line feed.
var lineBreaks = strings.NewReplacer("\r\n", "\n", "\r", "\n", "\v", "\n", "\f", "\n", "\u0085", "\n", "\u2028", "\n", "\u2029", "\n")

// quoteLines is a quote's lines: one line, or the first and the last.
var quoteLines = regexp.MustCompile(`^([1-9][0-9]*)(?:-([1-9][0-9]*))?$`)

func (d ComposerDeps) stageCommand() Command {
	return Command{
		Name:      "composer.stage",
		JSON:      reflect.TypeFor[pageapi.ComposerStaged](),
		NoPalette: true,
		Title:     "Put in Composer",
		Description: "Put text, a quote of a file's lines or files in a thread's composer without sending it: on a new line after what the " +
			"user has typed, for them to read, change and send. A window that shows the thread takes it at once and focuses its prompt " +
			"when the thread is selected; for any other thread the app keeps it until the thread is shown, also with no window open " +
			"(a restart of the app drops it). The quote shows its file and lines, then each of its lines after \"> \", as the file " +
			"viewers quote. Files are read as the caller may read them: keys and Code Foundry's own data are refused, as by file.read.",
		Category:     "View",
		NoKeybinding: true,
		Args: []ArgSpec{
			{Name: "text", Type: String, Positional: true, Description: "Words for the composer, after the quote"},
			{Name: "quote-text", Type: String, FileOrStdin: true, Description: "The quoted lines, with --quote-file" + FileInput},
			{Name: "quote-file", Type: String, Description: "The file the quote is of, as the user knows it (a path in the project)"},
			{Name: "quote-lines", Type: String, Description: "One line, as 12, or the first and the last, as 12-18"},
			{Name: "attachments", Type: Path, Repeatable: true, Description: "An image or PDF to attach (at most 10)"},
			{
				Name: "thread", Type: String, Context: ContextThread, ID: ThreadID,
				Description: "Thread whose composer gets it (default: the thread this runs in, $CODE_FOUNDRY_THREAD; in the app: the selected one)" + IDHelp,
			},
		},
		Run: d.stage,
	}
}

func (d ComposerDeps) stage(ctx context.Context, uctx Context, a Args) (Result, error) {
	if d.Held == nil {
		return Result{}, connect.NewError(connect.CodeUnimplemented, errors.New("composer.stage is not available"))
	}
	words, quote, file, lines := a.String("text"), a.String("quote-text"), a.String("quote-file"), a.String("quote-lines")
	var files []string
	if v := a.String("attachments"); v != "" {
		files = strings.Split(v, "\n")
	}
	switch {
	case (quote != "" || lines != "") && file == "":
		return Result{}, InvalidArg("quote-file", "a quote names the file it is of")
	case strings.TrimSpace(words) == "" && file == "" && len(files) == 0:
		return Result{}, InvalidArg("text", "is empty: give text, a quote with --quote-file, or --attachments")
	case utf8.RuneCountInString(words) > composerStageMost:
		return Result{}, InvalidArg("text", "is %d characters, more than %d", utf8.RuneCountInString(words), composerStageMost)
	case utf8.RuneCountInString(quote) > composerStageMost:
		return Result{}, InvalidArg("quote-text", "is %d characters, more than %d", utf8.RuneCountInString(quote), composerStageMost)
	case file != "" && (strings.TrimSpace(file) != file || strings.Contains(lineBreaks.Replace(file), "\n")):
		return Result{}, InvalidArg("quote-file", "is one line, without spaces around it")
	case utf8.RuneCountInString(file) > quoteFileMost:
		return Result{}, InvalidArg("quote-file", "is %d characters, more than %d", utf8.RuneCountInString(file), quoteFileMost)
	case len(files) > stageAttachmentsMost:
		return Result{}, InvalidArg("attachments", "are %d files, more than %d", len(files), stageAttachmentsMost)
	case len(files) > 0 && d.Attachments == nil:
		return Result{}, connect.NewError(connect.CodeUnimplemented, errors.New("attachments are not available"))
	}
	if lines != "" {
		m := quoteLines.FindStringSubmatch(lines)
		if m == nil {
			return Result{}, InvalidArg("quote-lines", "%q: a line, as 12, or the first and the last, as 12-18", lines)
		}
		if first, _ := strconv.Atoi(m[1]); m[2] != "" {
			if last, _ := strconv.Atoi(m[2]); last < first {
				return Result{}, InvalidArg("quote-lines", "%q: the last line comes before the first", lines)
			}
		}
	}
	id := a.String("thread")
	if id == "" {
		return Result{}, InvalidArg("thread", "needs a thread: pass its id as thread (--thread in the CLI, or run it inside a thread)")
	}
	if d.Thread != nil {
		th, err := d.Thread.Get(ctx, id, false)
		if err != nil {
			return Result{}, err
		}
		if err := keepEmberComposer(uctx, th); err != nil {
			return Result{}, err
		}
	}
	staged := composerstore.Staged{Text: stagedText(words, quote, file, lines), Attachments: []composerstore.Attachment{}}
	for _, f := range files {
		res, err := d.Attachments.StageAttachment(ctx, connect.NewRequest(&v1.StageAttachmentRequest{Path: f}))
		if err != nil {
			return Result{}, err
		}
		staged.Attachments = append(staged.Attachments, composerstore.Attachment{Path: res.Msg.GetPath(), Name: filepath.Base(f)})
	}
	if err := d.Held.Put(id, staged); errors.Is(err, composerstore.ErrFull) {
		return Result{}, connect.NewError(connect.CodeResourceExhausted,
			fmt.Errorf("thread %s holds %d things that no app window has shown yet: show the thread first", id, composerstore.MostHeld))
	}
	// Every window learns that the thread holds something, and one that shows it takes it now.
	out := pageapi.ComposerStaged{ThreadID: id}
	if EmitTo(d.Emitter, heldIntent(id)).Windows > 0 {
		out.Shown = d.Viewed == nil || d.Viewed(id)
	}
	res := Result{JSON: out}
	if uctx.ActiveView == "" {
		res.Message = composerStageText(out.Shown, id)
	}
	return res, nil
}

// heldIntent tells the windows that thread holds what composer.stage put there.
func heldIntent(thread string) *v1.UiIntent {
	return &v1.UiIntent{Intent: &v1.UiIntent_StageComposer_{StageComposer: &v1.UiIntent_StageComposer{ThreadId: thread}}}
}

// HeldIntents are the standing intents of what is staged (api.EventsDeps.Standing): one for each
// thread that holds something, so that a window that connects later takes it once it shows the
// thread.
func HeldIntents(held *composerstore.Store) func() []*v1.UiIntent {
	return func() []*v1.UiIntent {
		var out []*v1.UiIntent
		for _, thread := range held.Holding() {
			out = append(out, heldIntent(thread))
		}
		return out
	}
}

// composerStageText is composer.stage's text for the CLI. Its JSON is the action's
// (pageapi.ComposerStaged).
func composerStageText(shown bool, thread string) string {
	if shown {
		return fmt.Sprintf("in thread %s's composer, which a window shows", thread)
	}
	return fmt.Sprintf("held for thread %s's composer until a window shows the thread", thread)
}

// stagedText is what composer.stage puts in the composer: a quote as the file viewers quote
// lines, its source first ("path:3-4") and then each of its lines after "> ", then the words. A
// line of the quote never stands alone, whatever breaks it, so that nothing quoted reads as the
// user's own words.
// Spaces at the end of a quoted line go, as the viewers drop them.
func stagedText(words, quote, file, lines string) string {
	var parts []string
	if file != "" {
		source := file
		if lines != "" {
			source += ":" + lines
		}
		parts = append(parts, source)
		// A file's lines, or stdin, end with a line break: it ends the last line, and starts no other.
		if quote = strings.TrimSuffix(lineBreaks.Replace(quote), "\n"); quote != "" {
			quoted := strings.Split(quote, "\n")
			for i, line := range quoted {
				quoted[i] = strings.TrimRightFunc("> "+line, unicode.IsSpace)
			}
			parts = append(parts, strings.Join(quoted, "\n"))
		}
	}
	if strings.TrimSpace(words) != "" {
		parts = append(parts, words)
	}
	return strings.Join(parts, "\n")
}

// keepEmberComposer refuses a page, a plugin or a thread other than Ember the composer of Ember's
// chat, which is for the user and Ember alone (internal/api keepChat).
func keepEmberComposer(uctx Context, th *v1.Thread) error {
	if th.GetKind() != v1.ThreadKind_THREAD_KIND_RESIDENT || th.GetResidentName() != ember.Name {
		return nil
	}
	by := uctx.dataAsker()
	if !by.Outside && (!by.Agent || by.Thread == th.GetId()) {
		return nil
	}
	return connect.NewError(connect.CodePermissionDenied,
		fmt.Errorf("thread %s is Ember's chat, which is for the user and Ember alone: send Ember a message instead", th.GetId()))
}

// ComposerTaken is composer.take's result.
type ComposerTaken struct {
	// Items are what was staged for the thread, the oldest first.
	Items []composerstore.Staged `json:"items"`
}

func (d ComposerDeps) takeCommand() Command {
	return Command{
		Name: "composer.take", JSON: reflect.TypeFor[ComposerTaken](), Title: "Take Staged", Category: "View",
		Description: "Give what composer.stage holds for a thread, and hold it no longer: a composer of the thread puts it in its draft.",
		Args:        []ArgSpec{{Name: "thread", Type: String, ID: ThreadID, Required: true, Positional: true, Description: "The thread" + IDHelp}},
		Internal:    ForWindow, NoPalette: true, NoKeybinding: true,
		Run: func(_ context.Context, _ Context, a Args) (Result, error) {
			if d.Held == nil {
				return Result{}, connect.NewError(connect.CodeUnimplemented, errors.New("composer.take is not available"))
			}
			items := d.Held.Take(a.String("thread"))
			return Result{JSON: ComposerTaken{Items: items}, Message: fmt.Sprintf("%d taken", len(items))}, nil
		},
	}
}

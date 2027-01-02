package command

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"unicode/utf8"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/refuse"
	composerstore "github.com/alexwaumann/code-foundry/internal/store/composer"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The composer as a tab and its drafts. composer.open is the shell's New thread: it focuses the
// space's empty composer or opens one, filled in with --text and --attachments for the user to send. The draft
// verbs are the composer's and the sidebar row's: the composer starts, relabels and clears its
// draft as the user types; the row opens or discards it. So the draft verbs are the window's
// alone (ForWindow): a draft is the user's, and a model starts threads with thread.new.

func draftArg() ArgSpec {
	return positional(ArgSpec{Name: "draft", Type: String, ID: DraftID, Required: true, Description: "The draft" + IDHelp})
}

// AskThemeText is what the Themes page's Ask the model puts in a new No project composer, and
// the palette's Ask the Model for a Theme: the user goes on with the theme in their words, and
// the code-foundry skill has how to make one.
const AskThemeText = "Make a color theme for Code Foundry and apply it: "

func (l layout) composerCommands() []Command {
	return []Command{
		{
			Name: "composer.open", JSON: reflect.TypeFor[pageapi.NavigationResult](), Title: "New Thread in a Tab", Category: layoutCategory,
			Description: "Focus the space's empty composer, or open one where a thread's tab opens (thread.open) (--pane: that pane, which an " +
				"empty composer open elsewhere in the space moves to, at --index from 0; --beside: a new pane on the right of that pane, " +
				"or of that thread's pane, which keeps its thread, as thread.open --beside, refused when layout.threads_open_as is " +
				"single; with --edge or --size, a new pane on that side of that pane, tab's pane or thread's pane; --outer: a new pane on that edge " +
				"of the whole pane area; under single, where a new composer replaces the thread shown, --size is refused). --project, --workspace, --like or --no-project say what the thread will start from; " +
				"without them the composer starts from what it did. --worktree picks a checkout of the project for it, as the " +
				"checkout's New thread here does: a pick the user made in that composer stays, unless the user chose this one (a " +
				"click in a page, or the user's own window or CLI). --text and --attachments fill it in, as a draft the user " +
				"reads, edits and sends. Files are read as the caller may read them: keys and Code Foundry's own data are refused, as by file.read.",
			// A page names no space or pane: its composer opens where a thread's tab opens.
			Args: []ArgSpec{
				notForPages(spaceArg("The space (default: the pane's, else the current one)")),
				notForPages(paneIDArg("pane", "The pane it opens in")),
				notForPages(ArgSpec{Name: "index", Type: Int, Description: "With --pane: its place in the strip, from 0"}),
				notForPages(ArgSpec{Name: "beside", Type: String, Description: "In a new pane beside this pane, or beside this tab's or thread's pane (an id, " +
					"in the space): on its right, and with --edge on that side (refused when layout.threads_open_as is single)"}),
				notForPages(edgeArg("edge", "With --beside: the side it goes on (default: right)")),
				notForPages(edgeArg("outer", "In a new pane on this edge of the whole pane area")),
				notForPages(sizeArg),
				{Name: "project", Type: String, ID: ProjectID, Description: "The project the thread starts in: its id, its name, or a path inside it"},
				{Name: "workspace", Type: String, Description: "The workspace the thread starts in: its id or its name"},
				{Name: "like", Type: String, ID: ThreadID, Description: "A thread the new one starts like" + IDHelp},
				{Name: "no-project", Type: Bool, Description: "The thread starts in no project, in your home folder"},
				{Name: "worktree", Type: Path, Description: "The checkout the thread starts in: a project's registered checkout (worktree list). " +
					"It names the project, and with --project has to be that project's"},
				{Name: "primary", Type: String, Description: "With --workspace: where the thread starts, a project of the workspace (id or name) or " +
					"workspace for its folder (a project named workspace wins over the keyword). Picked in the composer, where the user can change it"},
				{Name: "text", Type: String, FileOrStdin: true, Description: "Text in the composer, not sent: a draft the user reads, edits and sends" + FileInput},
				{Name: "attachments", Type: Path, Repeatable: true, Description: "An image or PDF in the composer (at most 10)"},
				focusArg,
			},
			Rows: []Row{{
				Args: map[string]string{"no-project": "true", "text": AskThemeText}, Title: "Ask the Model for a Theme…", Category: "Settings",
				Description: "Open a new thread's composer to describe the color theme you want: the model makes it, saves it and applies it, " +
					"and the thread shows it as a card with Undo and Edit.",
			}},
			NoPalette: true, NoIndex: true,
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				params := map[string]string{}
				for _, k := range []string{"project", "workspace", "like"} {
					if v := a.String(k); v != "" {
						params[k] = v
					}
				}
				if a.Bool("no-project") && len(params) > 0 {
					return Result{}, InvalidArg("no-project", "a thread in no project has no --project, --workspace or --like")
				}
				// The composer's params hold ids, of what exists: no backend reports one
				// that does not, as a project's verbs have (like resolves as an IDKind).
				if p := params["project"]; p != "" && l.projects != nil {
					id, err := resolveProjectRef(ctx, l.projects, p)
					if err != nil {
						return Result{}, err
					}
					params["project"] = id
				}
				if ws := params["workspace"]; ws != "" && l.workspaces != nil {
					w, err := findWorkspace(ctx, l.workspaces, ws)
					if err != nil {
						return Result{}, err
					}
					params["workspace"] = w.GetId()
				}
				primary, err := l.composerPrimary(ctx, a, params["workspace"])
				if err != nil {
					return Result{}, err
				}
				worktree := a.String("worktree")
				if worktree != "" {
					for _, other := range []string{"workspace", "like", "no-project"} {
						if a.Given(other) {
							return Result{}, InvalidArg("worktree", "a checkout is of one project: not with --%s", other)
						}
					}
					if params["project"], worktree, err = l.checkoutOf(ctx, worktree, params["project"]); err != nil {
						return Result{}, err
					}
				}
				text := a.String("text")
				if n := utf8.RuneCountInString(text); n > composerStageMost {
					return Result{}, InvalidArg("text", "is %d characters, more than %d", n, composerStageMost)
				}
				op := &core.NewThread{Space: a.String("space"), Params: params, Text: text, Worktree: worktree, Primary: primary, Focus: wantsFocus(uctx, a)}
				// The user chose the checkout: a click in a page, or their own window or CLI. A thread's
				// call, even one that takes them there, leaves a pick of theirs as it is.
				op.WorktreeChosen = op.Focus && (uctx.Origin == OriginPage || uctx.Origin == OriginPlugin || uctx.ByUser())
				if err := l.composerPlace(a, op); err != nil {
					return Result{}, err
				}
				if op.Attachments, err = l.composerFiles(ctx, a); err != nil {
					return Result{}, err
				}
				switch {
				case a.Bool("no-project"):
					op.Params = map[string]string{} // none: the composer of no project
				case len(params) == 0:
					op.Params = nil // the composer starts from what it did
				}
				c, err := l.take(ctx, uctx, op, op.Focus)
				if err != nil {
					return Result{}, err
				}
				msg := fmt.Sprintf("composer tab %s in pane %s of space %s", c.Result.Tab, c.Result.Pane, c.Result.Space)
				if worktree != "" {
					msg += ", in " + worktree
				}
				if text != "" || op.Attachments != "" {
					msg += ", filled in"
				}
				if c.Result.Collapsed {
					msg += " (folded: no room for another open pane)"
				}
				res := layoutResult(uctx, c, msg)
				res = navigated(res, c.Result.Existing, op.Focus, c.Result.Tab, c.Rev)
				return res, nil
			},
		},
		{
			Internal: ForWindow,
			Name:     "composer.draft.start", JSON: layoutJSON, Title: "Start Draft", Category: layoutCategory,
			Description: "Turn an empty composer tab into a draft (its first text was typed). Prints the draft's id.",
			Args: []ArgSpec{
				{Name: "tab", Type: String, ID: TabID, Required: true, Description: "The empty composer's tab" + IDHelp},
				{Name: "id", Type: String, Description: "The draft's id, when the caller chose one (unused anywhere in the layout)"},
				{Name: "label", Type: String, Description: "Its label: the text's first line"},
			},
			NoPalette: true, NoKeybinding: true,
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				c, err := l.apply(ctx, &core.StartDraft{Tab: a.String("tab"), Draft: a.String("id"), Label: a.String("label")}, !uctx.FromUser())
				if err != nil {
					return Result{}, err
				}
				return layoutResult(uctx, c, "draft "+c.Result.Draft), nil
			},
		},
		{
			Internal: ForWindow,
			Name:     "composer.draft.label", JSON: layoutJSON, Title: "Label Draft", Category: layoutCategory,
			Description: "Set a draft's label (one line, at most 80 characters).",
			Args:        []ArgSpec{draftArg(), positional(ArgSpec{Name: "label", Type: String, Rest: true, Description: "The label"})},
			NoPalette:   true, NoKeybinding: true,
			Run: l.draftOp("labeled draft", func(a Args) core.Op { return &core.LabelDraft{Draft: a.String("draft"), Label: a.String("label")} }),
		},
		{
			Internal: ForWindow,
			Name:     "composer.draft.clear", JSON: layoutJSON, Title: "Clear Draft", Category: layoutCategory,
			Description: "End a draft whose text was deleted: its tab is the space's empty composer again, or closes when " +
				"the space has one already.",
			Args:      []ArgSpec{draftArg()},
			NoPalette: true, NoKeybinding: true,
			Run: l.draftOp("cleared draft", func(a Args) core.Op { return &core.ClearDraft{Draft: a.String("draft")} }),
		},
		{
			Internal: ForWindow,
			Name:     "composer.draft.discard", JSON: layoutJSON, Title: "Discard Draft", Category: layoutCategory,
			Description: "End a draft and close its tab when it is open; its text is gone.",
			Args:        []ArgSpec{draftArg()},
			NoPalette:   true, NoKeybinding: true,
			Run: l.draftOp("discarded draft", func(a Args) core.Op { return &core.DiscardDraft{Draft: a.String("draft")} }),
		},
		{
			Internal: ForWindow,
			Name:     "composer.draft.open", JSON: layoutJSON, Title: "Open Draft", Category: layoutCategory,
			Description: "Focus a draft's tab, or open it in its space where a thread's tab opens (thread.open).",
			Args:        []ArgSpec{draftArg(), focusArg},
			NoPalette:   true, NoKeybinding: true,
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				focus := wantsFocus(uctx, a)
				c, err := l.take(ctx, uctx, &core.OpenDraft{Draft: a.String("draft"), Focus: focus}, focus)
				if err != nil {
					return Result{}, err
				}
				return layoutResult(uctx, c, fmt.Sprintf("draft %s is tab %s in pane %s", c.Result.Draft, c.Result.Tab, c.Result.Pane)), nil
			},
		},
	}
}

// checkoutOf is the project whose registered checkout is at path, and the checkout's path as the
// project store has it. One that is gone by now, or is another project's than project (an id; ""
// for any), is refused by its path, rather than the composer starting somewhere else.
func (l layout) checkoutOf(ctx context.Context, path, project string) (string, string, error) {
	if l.projects == nil {
		return "", "", connect.NewError(connect.CodeUnimplemented, errors.New("composer.open --worktree is not available here"))
	}
	list, err := l.projects.List(ctx)
	if err != nil {
		return "", "", err
	}
	real := realPath(path)
	same := func(p string) bool { return p != "" && within(real, p) && within(p, real) }
	for _, p := range list {
		var at string
		for _, w := range p.GetWorktrees() {
			if same(w.GetPath()) {
				at = w.GetPath()
			}
		}
		// A folder without Git is its one checkout.
		if !p.GetGit() && same(p.GetPath()) {
			at = p.GetPath()
		}
		switch {
		case at == "":
			continue
		case project != "" && p.GetId() != project:
			named := project
			if i := slices.IndexFunc(list, func(n *v1.Project) bool { return n.GetId() == project }); i >= 0 {
				named = list[i].GetName()
			}
			return "", "", InvalidArg("worktree", "%s is a checkout of project %s, not of %s", path, p.GetName(), named)
		}
		if _, err := os.Stat(at); err != nil {
			return "", "", refuse.Said(pageapi.NotFound, fmt.Errorf("the checkout %s of project %s is gone: its folder is not there", at, p.GetName()))
		}
		return p.GetId(), at, nil
	}
	return "", "", connect.NewError(connect.CodeNotFound, fmt.Errorf("no project has a checkout at %s (code-foundry worktree list)", path))
}

// draftOp runs the op build makes, saying what it did.
func (l layout) draftOp(did string, build func(Args) core.Op) func(context.Context, Context, Args) (Result, error) {
	return func(ctx context.Context, uctx Context, a Args) (Result, error) {
		c, err := l.apply(ctx, build(a), !uctx.FromUser())
		if err != nil {
			return Result{}, err
		}
		return layoutResult(uctx, c, did+" "+a.String("draft")), nil
	}
}

// composerPlace is composer.open's place in op, as thread.open takes one: --pane with --index;
// --beside alone, a new pane on the right that the space's composer moves to (core.NewThread
// Beside); --beside a pane or a tab with --edge or --size; or --outer.
func (l layout) composerPlace(a Args, op *core.NewThread) error {
	pane, beside, edge, outer := a.String("pane"), a.String("beside"), a.String("edge"), a.String("outer")
	switch {
	case pane != "" && (beside != "" || outer != ""), beside != "" && outer != "":
		return InvalidArg("pane", "give one of --pane, --beside (with --edge) or --outer")
	case edge != "" && beside == "":
		return InvalidArg("edge", "--edge goes with --beside; an edge of the whole area is --outer")
	case a.Has("index") && pane == "":
		return InvalidArg("index", "--index goes with --pane")
	case a.Has("size") && beside == "" && outer == "":
		return InvalidArg("size", "--size is that of a new pane: it goes with --beside or --outer")
	case beside != "" && edge == "" && !a.Has("size"):
		op.Beside = beside
	case beside != "":
		snap, err := l.state()
		if err != nil {
			return err
		}
		if op.Pane, err = l.paneOf(snap.State, beside); err != nil {
			return err
		}
		op.Edge = edgeOf(a)
	case outer != "":
		op.Edge = core.Edge(outer)
	default:
		op.Pane = pane
	}
	if a.Has("index") {
		i := a.Int("index")
		op.Index = &i
	}
	var err error
	op.Frac, err = size(a)
	return err
}

// composerFiles stages composer.open's --attachments, read as the caller may read them, and gives
// them as the composer tab's param takes them (core.AttachmentsParam).
func (l layout) composerFiles(ctx context.Context, a Args) (string, error) {
	v := a.String("attachments")
	if v == "" {
		return "", nil
	}
	files := strings.Split(v, "\n")
	switch {
	case len(files) > stageAttachmentsMost:
		return "", InvalidArg("attachments", "are %d files, more than %d", len(files), stageAttachmentsMost)
	case l.thread == nil:
		return "", connect.NewError(connect.CodeUnimplemented, errors.New("attachments are not available"))
	}
	out := make([]composerstore.Attachment, 0, len(files))
	for _, f := range files {
		res, err := l.thread.StageAttachment(ctx, connect.NewRequest(&v1.StageAttachmentRequest{Path: f}))
		if err != nil {
			return "", err
		}
		out = append(out, composerstore.Attachment{Path: res.Msg.GetPath(), Name: filepath.Base(f)})
	}
	b, err := json.Marshal(out)
	return string(b), err
}

// composerPrimary is composer.open's --primary as the composer picks it: a member project's id, or
// workspace.PrimaryWorkspace for the workspace's folder, as workspace.edit --primary reads it (a
// project named workspace wins over the keyword). It needs --workspace, whose id is ws; "" when
// not given.
func (l layout) composerPrimary(ctx context.Context, a Args, ws string) (string, error) {
	ref := strings.TrimSpace(a.String("primary"))
	switch {
	case !a.Given("primary"):
		return "", nil
	case ref == "":
		return "", InvalidArg("primary", "give a project of the workspace, or workspace")
	case ws == "":
		return "", InvalidArg("primary", "a primary needs --workspace: it is where a workspace's thread starts")
	case l.workspaces == nil || l.projects == nil:
		return "", connect.NewError(connect.CodeUnimplemented, errors.New("composer.open --primary is not available here"))
	}
	w, err := findWorkspace(ctx, l.workspaces, ws)
	if err != nil {
		return "", err
	}
	list, err := l.projects.List(ctx)
	if err != nil {
		return "", err
	}
	// Among the workspace's projects, by id or name.
	for _, p := range list {
		if slices.Contains(w.GetMembers(), p.GetId()) && (p.GetId() == ref || p.GetName() == ref) {
			return p.GetId(), nil
		}
	}
	if strings.EqualFold(ref, workspace.PrimaryWorkspace) {
		return workspace.PrimaryWorkspace, nil
	}
	return "", InvalidArg("primary", "%s is no project of workspace %s (code-foundry workspace list)", legible(ref), legible(w.GetName()))
}

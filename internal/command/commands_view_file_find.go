package command

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"strings"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ViewFileGoto is the ShowView name of file.goto: the file finder (Go to File…) over the thread
// on screen, with the params query, its text, and text=true for its Text mode (Search in
// Files…). An action on per-window GUI state like the thread info card's toggle: a window that
// shows a thread with a project opens the finder over it, any other ignores it.
const ViewFileGoto = "file.goto"

// canFindFiles is file.goto's availability: a thread view whose thread has a project or a
// workspace (the GUI sends the thread's primary project, or its workspace for one that runs in
// the workspace's folder). A thread without a project (cwd ~) has no checkout to search, and
// pages have no thread. The CLI (no view) may always ask; windows decide.
func canFindFiles(c Context) bool {
	if c.ActiveView == "" {
		return true
	}
	return c.ActiveView == "thread" && hasThread(c) && (c.ActiveProjectID != "" || c.ActiveWorkspaceID != "")
}

// fileGotoCommand is file.goto. The GUI presents it in the window (keys/bindings.ts): the
// palette's file finder, whose Enter opens a File tab beside the thread; with --text its Text
// mode, the lines of the thread's files that contain the typed text. cmd+shift+p, which the
// command palette gave up (cmd+k stays its chord). The CLI's reaches every window through
// ShowView.
func (d ViewDeps) fileGotoCommand() Command {
	return Command{
		Name:        "file.goto",
		Page:        &PageAction{AfterClick: true},
		JSON:        reflect.TypeFor[pageapi.FileGotoResult](),
		Dialog:      d.filePicker(),
		Title:       "Go to File…",
		Description: "Let the user find a file in the thread's checkouts by name and open it as a tab beside the thread (⌘⏎ puts it in the prompt as an @ file instead); with --text, by what is in it, at the line. With --pick, from a page or a view, it opens nothing: the user picks a file by name in the checkouts of its thread, and it answers with that file.",
		Category:    "View",
		Keybindings: []string{"cmd+p"},
		Args: []ArgSpec{
			{Name: "query", Type: String, Positional: true, Description: "What the finder starts with"},
			{Name: "text", Type: Bool, Description: "Search the text of the files, not their names"},
		},
		Rows: []Row{{
			Args: map[string]string{"text": "true"}, Title: "Search in Files…", Keybindings: []string{"cmd+shift+p"},
			Description: "Search the text of the thread's checkouts' files and open a match as a tab beside the thread at its line (⌘⏎ puts the file and line in the prompt as an @ file instead).",
		}},
		When: canFindFiles,
		WhyUnavailable: func(c Context) string {
			if c.ActiveView == "thread" && hasThread(c) {
				return "the thread has no project"
			}
			return "no thread is on screen"
		},
		Run: func(_ context.Context, uctx Context, a Args) (Result, error) {
			var params map[string]string
			if q, text := a.String("query"), a.Bool("text"); q != "" || text {
				params = map[string]string{"query": q}
				if text {
					params["text"] = "true"
				}
			}
			out := EmitTo(d.Emitter, showViewIntent(ViewFileGoto, params)).CLIResult(uctx)
			out.JSON = pageapi.FileGotoResult{Windows: out.JSON.(pageapi.ShownInWindows).Windows}
			return out, nil
		},
	}
}

// filePicker is file.goto's picker: Go to File over the checkouts of the thread that the caller
// acts for, where Enter picks the file for the caller (pick) and opens nothing. The window names
// it by its absolute path, which has to be in one of those checkouts.
func (d ViewDeps) filePicker() *AppDialog {
	dlg := &AppDialog{View: ViewFileGoto, Name: "the Go to File picker", Guarded: true, Pick: true}
	dlg.Params = func(_ context.Context, uctx Context, a Args) (map[string]string, error) {
		if err := pickByName(a, dlg); err != nil {
			return nil, err
		}
		// The thread of the page or the view that picks; the user's terminal names none. Invalid,
		// not unavailable: the same call from there fails again, where unavailable would read as a
		// window that could not show the picker now.
		thread := uctx.ActiveThreadID
		if thread == "" {
			return nil, Failed(pageapi.Errorf(pageapi.Invalid, "no thread's checkouts to pick a file from: %s picks in the thread of the page or the view that asks", dlg.Name))
		}
		params := pickParams(a)
		params["thread"] = thread
		return params, nil
	}
	dlg.Resolve = func(ctx context.Context, params map[string]string, path string) (Result, error) {
		if d.Checkouts == nil {
			return Result{}, connect.NewError(connect.CodeUnimplemented, errors.New("checkouts are not configured"))
		}
		if !filepath.IsAbs(path) {
			return Result{}, InvalidArg("value", "%s answers with the file's absolute path", dlg.Name)
		}
		res, err := d.Checkouts.Checkouts(ctx, params["thread"], "")
		if err != nil {
			return Result{}, fmt.Errorf("the checkouts of thread %s: %w", params["thread"], err)
		}
		path = filepath.Clean(path)
		roots := make([]string, 0, len(res.Checkouts)+1)
		for _, c := range res.Checkouts {
			roots = append(roots, c.GetPath())
		}
		if res.WorkspaceDir != "" {
			roots = append(roots, res.WorkspaceDir)
		}
		// The innermost checkout that holds it: a workspace's folder may hold the others.
		worktree := ""
		for _, root := range roots {
			root = filepath.Clean(root)
			if root != "" && strings.HasPrefix(path, root+string(filepath.Separator)) && len(root) > len(worktree) {
				worktree = root
			}
		}
		if worktree == "" {
			return Result{}, InvalidArg("value", "%s is in none of the thread's checkouts", path)
		}
		picked := pageapi.PickedFile{Path: path, Worktree: worktree}
		return Result{Message: "the user picked " + path, JSON: pageapi.FileGotoResult{File: &picked}}, nil
	}
	return dlg
}

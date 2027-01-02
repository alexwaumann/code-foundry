package command

import (
	"context"
	"reflect"
	"strconv"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// workspaceInstructionsEdit is workspace.instructions.edit: a new thread's composer in the
// workspace's folder, with what the thread needs to know about its instructions written in as a
// draft that ends where the user says what to change. Nothing is sent: the user reads it, finishes
// it and presses send. It needs no page: the palette picks the workspace when none is in front.
func workspaceInstructionsEdit(r *Registry, b WorkspaceLister) Command {
	return Command{
		Name:  "workspace.instructions.edit",
		Page:  &PageAction{Changes: []string{"layout.get"}, Navigation: true},
		JSON:  reflect.TypeFor[pageapi.NavigationResult](),
		Title: "Edit Workspace Instructions",
		Description: "Open a new thread's composer in the workspace's folder with a draft that says where its instructions and " +
			"skills are, for you to finish with what to change and send. Nothing is sent. A draft you already have stays as it " +
			"is: this opens the space's empty composer (composer.open).",
		Category: "Workspace",
		Args: []ArgSpec{
			{Name: "workspace", Type: String, Required: true, Positional: true, Context: ContextWorkspace, Pick: PickWorkspace,
				Description: "Workspace id or name (default: the active workspace)"},
			notForPages(focusArg),
		},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			w, err := findWorkspace(ctx, b, a.String("workspace"))
			if err != nil {
				return Result{}, err
			}
			raw := map[string]string{"workspace": w.GetId(), "primary": workspace.PrimaryWorkspace, "text": instructionsDraft(w)}
			if a.Given("focus") {
				raw["focus"] = strconv.FormatBool(a.Bool("focus"))
			}
			return r.Invoke(ctx, uctx, "composer.open", raw)
		},
	}
}

// instructionsDraft is the draft of workspace.instructions.edit. It starts with what the thread is
// for, as its first words name the thread's row and tab; then the file the instructions are in
// (CLAUDE.md, else AGENTS.md; where a new one goes when there is none), that they reach every thread
// of the workspace, and where its skills go. It ends where the user writes what they want.
func instructionsDraft(w *v1.Workspace) string {
	dir := strings.TrimRight(workspaceFolder(w), "/")
	file := w.GetInstructions()
	if file == "" {
		file = dir + "/CLAUDE.md"
	}
	rest := " They reach every thread in the workspace, so keep them to what spans its projects. Its skills go in " +
		dir + "/.claude/skills/<name>/SKILL.md."
	if w.GetInstructions() == "" {
		return "Write the instructions of workspace " + w.GetName() + ": they go in " + file + "." + rest + " They should say: "
	}
	return "Change the instructions of workspace " + w.GetName() + ": they are in " + file + "." + rest + " Read them, then change them: "
}

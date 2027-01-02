package pageop

import (
	"context"
	"slices"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.UndoList, undoList{d}) })
}

// Undos are the changes that can still be taken back (internal/store/undo).
type Undos interface {
	List(ctx context.Context, by string) ([]undo.Undo, error)
}

// undoList is undo.list. The read has every live undo, which the user may use, and the window
// has it whole. A page's act after the user's click is the user's, and its undo the user's
// (command.Context.ShowsToast), so a page reads the user's, and what its act made. A plugin's page
// or program has its plugin's own besides, and no other plugin's or thread's. A thread has its
// own, and an agent of no thread none (Keep).
type undoList struct{ Deps }

var (
	_ plugin.CallerGuard[pageapi.UndoListArgs, pageapi.UndoListResult] = undoList{}
	_ plugin.CallerKeyed[pageapi.UndoListArgs]                         = undoList{}
)

func (undoList) Normalize(*pageapi.UndoListArgs) error { return nil }

func (u undoList) Read(ctx context.Context, _ pageapi.UndoListArgs) (pageapi.UndoListResult, error) {
	return u.list(ctx, undo.User)
}

// Keep leaves an agent the undos it may use, its thread's own, and a plugin the user's and its own.
func (u undoList) Keep(by command.Asker, _ pageapi.UndoListArgs) (func(pageapi.UndoListResult) pageapi.UndoListResult, error) {
	if by.Outside && by.Plugin != "" {
		return u.keepPrincipals(undo.User, undo.PluginPrincipal(by.Plugin)), nil
	}
	if !by.Agent {
		return nil, nil
	}
	principal := ""
	if by.Thread != "" {
		principal = undo.ThreadPrincipal(by.Thread)
	}
	return func(all pageapi.UndoListResult) pageapi.UndoListResult {
		own := map[string]bool{}
		if principal != "" && u.Undos != nil {
			list, _ := u.Undos.List(context.Background(), principal)
			for _, x := range list {
				own[x.ID] = true
			}
		}
		all.Items = slices.DeleteFunc(slices.Clone(all.Items), func(x pageapi.UndoItem) bool { return !own[x.UndoID] })
		return all
	}, nil
}

// DropKey is the agent's thread, or the plugin, whose undos Keep leaves.
func (undoList) DropKey(by command.Asker, _ pageapi.UndoListArgs) string {
	return by.Thread + "\x00" + by.Plugin
}

func (u undoList) list(ctx context.Context, by string) (pageapi.UndoListResult, error) {
	out := pageapi.UndoListResult{Items: []pageapi.UndoItem{}}
	if u.Undos == nil || by == "" {
		return out, nil
	}
	all, err := u.Undos.List(ctx, by)
	if err != nil {
		return out, err
	}
	for _, x := range all {
		p := command.PublicUndo(x)
		item := pageapi.UndoItem{UndoID: p.UndoID, Class: p.Class, Action: p.Action, Label: p.Label, Loses: p.Loses,
			ExpiresAt: p.ExpiresAt, Command: x.Command, CreatedAt: x.CreatedAt}
		item.Stands, item.Why = command.PublicStanding(x)
		out.Items = append(out.Items, item)
	}
	return out, nil
}

// keepPrincipals keeps the undos that one of principals made.
func (u undoList) keepPrincipals(principals ...string) func(pageapi.UndoListResult) pageapi.UndoListResult {
	return func(all pageapi.UndoListResult) pageapi.UndoListResult {
		own := map[string]bool{}
		if u.Undos != nil {
			list, _ := u.Undos.List(context.Background(), undo.User)
			for _, x := range list {
				own[x.ID] = slices.Contains(principals, x.Principal)
			}
		}
		all.Items = slices.DeleteFunc(slices.Clone(all.Items), func(x pageapi.UndoItem) bool { return !own[x.UndoID] })
		return all
	}
}

func (u undoList) Changes(pageapi.UndoListArgs) []plugin.Change {
	return []plugin.Change{plugin.On(u.Bus, func(undo.Changed) bool { return true })}
}

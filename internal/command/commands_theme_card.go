package command

import (
	"context"
	"fmt"
	"log/slog"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/theme"
)

// Theme cards: theme.save run from a thread puts a card in that thread's conversation
// (Thread.ShowTheme) and, when the save changed what a slot shows, a toast in every window
// with Edit. The card's Undo is the save's undo (commands_theme_undo.go), which the card
// draws from the window's undo list. The thread is how most users edit a theme: the model
// saves, the app switches, the next message adjusts it.

// ThemeCardShower appends a theme item to a thread (Thread.ShowTheme).
type ThemeCardShower interface {
	ShowTheme(ctx context.Context, threadID string, theme *v1.ThemeItem) (*v1.ThreadItem, error)
}

// ThemeEditLinkPrefix + id opens the editor on the theme (theme.open): the toast's link
// (UiIntent.Notify.link, the GUI's stores/notifyLinks.ts).
const ThemeEditLinkPrefix = "theme-edit:"

// showThemeCard puts the saved theme's card in thread `by` and, with toast, shows the
// toast. applied: the slot shows the theme (the card's badge); prev is what the slot
// showed immediately before the save (themeUndoOf), and undoID the undo that puts it back,
// "" for none. A card that cannot be added is a warning, not a failure: the theme is saved.
func showThemeCard(ctx context.Context, d ThemeDeps, by string, f theme.File, applied bool, prev themeUndo, undoID string, toast bool) (warnings []string) {
	if !applied {
		prev, undoID = themeUndo{}, ""
	}
	if d.Cards != nil {
		_, err := d.Cards.ShowTheme(ctx, by, &v1.ThemeItem{
			Theme: theme.ToProto(f, ""), Applied: applied, Previous: prev.id, PreviousVersion: prev.version, PreviousGone: prev.gone,
			UndoId: undoID,
		})
		if err != nil {
			slog.Warn("theme: card not shown", "thread", by, "theme", f.ID, "err", err)
			warnings = append(warnings, fmt.Sprintf("the theme is saved, but its card was not added to thread %s: %v", by, err))
		}
	}
	if toast && d.Emitter != nil {
		d.Emitter.Emit(themeAppliedToast(f))
	}
	return warnings
}

// themeAppliedToast is "<name> applied to <scheme>" with Edit; a window showing the Themes
// page skips it. Its Undo is the card's alone: one place for each undo.
func themeAppliedToast(f theme.File) *v1.UiIntent {
	n := &v1.UiIntent_Notify{
		Level: v1.UiIntent_Notify_LEVEL_INFO, Title: truncateRunes(fmt.Sprintf("%s applied to %s", f.Name, f.Scheme), 120),
		UnlessShowing: ViewThemes, Link: ThemeEditLinkPrefix + f.ID, LinkLabel: "Edit",
	}
	return &v1.UiIntent{Intent: &v1.UiIntent_Notify_{Notify: n}}
}

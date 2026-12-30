package main

import (
	"fmt"
	"testing"
)

// A page under one of the app's dialogs took the keyboard from it: its menu, closing, focused its
// button a moment after its item opened the dialog, and Escape and typing went to the page
// (cfMayTakeKeyboard). A blocked page refuses, and the keyboard goes back to the shell; a page
// nothing blocks takes it.
func TestPageUnderADialogKeepsOffTheKeyboard(t *testing.T) { runOnMainThread(t, "page-keyboard") }

func init() {
	onMainThread["page-keyboard"] = func() error {
		for _, tc := range []struct {
			name    string
			blocked bool
			want    int
		}{
			{"a page under a dialog", true, 0},
			{"a page nothing blocks", false, 1},
		} {
			if got := pageKeyboardCase(tc.blocked); got != tc.want {
				return fmt.Errorf("%s: the keyboard is with %d (0 the shell, 1 the page, 2 nobody), want %d", tc.name, got, tc.want)
			}
		}
		return nil
	}
}

package command

// The user's default snooze: where cmd+shift+s (thread.snooze --snoozed) and a thread.snooze
// with no time put a thread, one of the snooze menu's presets or save for later (the setting
// threads.default_snooze, which the daemon passes as thread.snooze's default at,
// Overrides.ArgDefaults).

// SnoozeSave is the default snooze that saves the thread for later (no wake time).
const SnoozeSave = "save"

// SnoozeDefaults are the values of threads.default_snooze:
// the snooze menu's presets (gui/frontend/src/lib/snooze.ts snoozePresets, each a form
// parseSnoozeUntil reads the same way) and save.
var SnoozeDefaults = []string{"1h", "3h", "tomorrow", "next-week", SnoozeSave}

// SnoozeDefaultFallback is threads.default_snooze's default: tomorrow at 9:00 AM.
const SnoozeDefaultFallback = "tomorrow"

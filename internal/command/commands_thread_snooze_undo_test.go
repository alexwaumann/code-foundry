package command_test

import (
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// thread is id as it stands.
func (e *archiveUndoEnv) get(t *testing.T, id string) thread.Thread {
	t.Helper()
	s, err := e.thread.Get(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// A snooze, a save, an unsnooze and a pin are each one undo, named as undo.list says, that
// gives back the pin and the reminder the call found; one of an archived thread leaves it
// unarchived, says so, and is compensating. A call on several threads puts back each.
func TestSnoozeAndPinUndo(t *testing.T) {
	const at = "2099-01-01T09:00:00Z"
	tests := []struct {
		name   string
		before func(e *archiveUndoEnv, t *testing.T)
		cmd    string
		args   map[string]string
		label  string
		class  pageapi.UndoClass
		loses  string
		// want is how each thread stands after the undo.
		want func(t *testing.T, s thread.Thread)
	}{
		{name: "snooze", cmd: "thread.snooze", args: map[string]string{"thread": secondID, "at": at},
			label: "Snoozed “Other” until ", class: pageapi.UndoExact,
			want: func(t *testing.T, s thread.Thread) {
				if s.Snoozed() {
					t.Errorf("%s still snoozed", s.ID)
				}
			}},
		{name: "save several", cmd: "thread.snooze", args: map[string]string{"thread": loginID + "," + secondID, "save": "true"},
			label: "Saved 2 threads for later", class: pageapi.UndoExact,
			want: func(t *testing.T, s thread.Thread) {
				if s.Snoozed() {
					t.Errorf("%s still saved", s.ID)
				}
			}},
		{name: "unsnooze", before: func(e *archiveUndoEnv, t *testing.T) {
			e.run(t, "thread.snooze", map[string]string{"thread": secondID, "at": at})
		}, cmd: "thread.snooze", args: map[string]string{"thread": secondID, "snoozed": "false"},
			label: "Unsnoozed “Other”", class: pageapi.UndoExact,
			want: func(t *testing.T, s thread.Thread) {
				if !s.SnoozedUntil.Equal(time.Date(2099, 1, 1, 9, 0, 0, 0, time.UTC)) {
					t.Errorf("until %v, want the snooze back", s.SnoozedUntil)
				}
			}},
		{name: "snooze over an event", before: func(e *archiveUndoEnv, t *testing.T) {
			e.run(t, "thread.snooze", map[string]string{"thread": secondID, "repo": "acme/web", "number": "7", "until": "merged"})
		}, cmd: "thread.snooze", args: map[string]string{"thread": secondID, "at": at},
			label: "Snoozed “Other” until ", class: pageapi.UndoExact,
			want: func(t *testing.T, s thread.Thread) {
				if ev := s.SnoozeEvent; ev == nil || ev.Target != "acme/web#7" || ev.Condition != thread.CondMerged || !s.SnoozedUntil.IsZero() {
					t.Errorf("event %+v until %v, want the snooze until #7 is merged back", ev, s.SnoozedUntil)
				}
			}},
		{name: "snooze an archived thread", before: func(e *archiveUndoEnv, t *testing.T) {
			e.run(t, "thread.archive", map[string]string{"thread": secondID})
		}, cmd: "thread.snooze", args: map[string]string{"thread": secondID, "at": at},
			label: "Snoozed “Other” until ", class: pageapi.UndoCompensating, loses: "It stays unarchived",
			want: func(t *testing.T, s thread.Thread) {
				if s.Snoozed() || !s.ArchivedAt.IsZero() {
					t.Errorf("snoozed %t archived %v, want listed", s.Snoozed(), s.ArchivedAt)
				}
			}},
		{name: "pin", cmd: "thread.pin", args: map[string]string{"thread": secondID},
			label: "Pinned “Other”", class: pageapi.UndoExact,
			want: func(t *testing.T, s thread.Thread) {
				if s.Pinned {
					t.Error("still pinned")
				}
			}},
		{name: "unpin", cmd: "thread.pin", args: map[string]string{"thread": loginID, "pinned": "false"},
			label: "Unpinned “Login”", class: pageapi.UndoExact,
			want: func(t *testing.T, s thread.Thread) {
				if !s.Pinned {
					t.Error("not pinned again")
				}
			}},
		{name: "pin a snoozed thread", before: func(e *archiveUndoEnv, t *testing.T) {
			e.run(t, "thread.snooze", map[string]string{"thread": secondID, "save": "true"})
		}, cmd: "thread.pin", args: map[string]string{"thread": secondID},
			label: "Pinned and unsnoozed “Other”", class: pageapi.UndoExact,
			want: func(t *testing.T, s thread.Thread) {
				if s.Pinned || s.SavedAt.IsZero() {
					t.Errorf("pinned %t saved %v, want unpinned and saved again", s.Pinned, s.SavedAt)
				}
			}},
		{name: "pin an archived thread", before: func(e *archiveUndoEnv, t *testing.T) {
			e.run(t, "thread.archive", map[string]string{"thread": secondID})
		}, cmd: "thread.pin", args: map[string]string{"thread": secondID},
			label: "Pinned and unarchived “Other”", class: pageapi.UndoCompensating, loses: "It stays unarchived",
			want: func(t *testing.T, s thread.Thread) {
				if s.Pinned || !s.ArchivedAt.IsZero() {
					t.Errorf("pinned %t archived %v, want unpinned and listed", s.Pinned, s.ArchivedAt)
				}
			}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newArchiveUndoEnv(t)
			if tt.before != nil {
				tt.before(e, t)
			}
			res := e.run(t, tt.cmd, tt.args)
			u := res.Undo
			if u == nil || !strings.HasPrefix(u.Label, tt.label) || u.Class != tt.class || u.Loses != tt.loses {
				t.Fatalf("undo %+v, want %q %s loses %q", u, tt.label, tt.class, tt.loses)
			}
			ran := e.undo(t, u)
			if len(ran.Refused) != 0 || len(ran.Done) == 0 {
				t.Fatalf("ran %+v", ran)
			}
			for _, id := range strings.Split(tt.args["thread"], ",") {
				tt.want(t, e.get(t, id))
			}
		})
	}
}

// A snooze changed since is left as it is: the undo says how it moved on.
func TestSnoozeUndoRefusedOnceMoved(t *testing.T) {
	e := newArchiveUndoEnv(t)
	res := e.run(t, "thread.snooze", map[string]string{"thread": secondID, "at": "2099-01-01T09:00:00Z"})
	e.run(t, "thread.snooze", map[string]string{"thread": secondID, "save": "true"})
	ran := e.undo(t, res.Undo)
	if len(ran.Done) != 0 || len(ran.Refused) != 1 || ran.Refused[0].Code != pageapi.Changed || ran.Refused[0].Error != "it was saved for later since" {
		t.Fatalf("ran %+v, want refused: saved for later since", ran)
	}
	if s := e.get(t, secondID); s.SavedAt.IsZero() {
		t.Error("the refused undo took the save away")
	}
}

// A snooze or a pin that a thread, or a plugin's page in a thread's tab, makes by its own act is a
// line in that thread, named as undo.list names it.
func TestSnoozeAndPinShowInTheirThread(t *testing.T) {
	const at = "2099-01-01T09:00:00Z"
	tests := []struct {
		name string
		by   command.Context
		cmd  string
		args map[string]string
		want string // the line, up to the snooze's time
	}{
		{name: "a thread snoozes itself", by: byThread(secondID), cmd: "thread.snooze",
			args: map[string]string{"thread": secondID, "at": at}, want: secondID + " Snoozed “Other” until "},
		{name: "a thread saves itself", by: byThread(secondID), cmd: "thread.snooze",
			args: map[string]string{"thread": secondID, "save": "true"}, want: secondID + " Saved “Other” for later"},
		{name: "a lead pins its worker", by: byThread(loginID), cmd: "thread.pin",
			args: map[string]string{"thread": "s-worker"}, want: loginID + " Pinned “Worker”"},
		{name: "a page snoozes its thread", by: pageOf("tidy", secondID), cmd: "thread.snooze",
			args: map[string]string{"thread": secondID, "at": at}, want: secondID + " Snoozed “Other” until "},
		{name: "a page pins a thread", by: pageOf("tidy", loginID), cmd: "thread.pin",
			args: map[string]string{"thread": secondID}, want: loginID + " Pinned “Other” Project tidy-up"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newArchiveUndoEnv(t)
			e.thread.Put(thread.Thread{ID: "s-worker", Name: "Worker", ProjectID: "web", ParentID: loginID, State: thread.StateDisconnected})
			lines := &shownLines{}
			e.reg.SetUndoLines(lines)
			res, err := e.reg.Invoke(t.Context(), tt.by, tt.cmd, tt.args, command.Confirmed(true), command.Yes("test"))
			if err != nil {
				t.Fatal(err)
			}
			got := lines.take()
			if res.Undo == nil || len(got) != 1 || !strings.HasPrefix(got[0], tt.want) {
				t.Fatalf("undo %+v shown %q, want one line %q…", res.Undo, got, tt.want)
			}
			if !strings.Contains(got[0], res.Undo.Label) {
				t.Errorf("line %q, want the undo's label %q", got[0], res.Undo.Label)
			}
			if page := tt.by.PageName; page != "" && !strings.HasSuffix(got[0], " "+page) {
				t.Errorf("line %q does not name the page %q", got[0], page)
			}
		})
	}
}

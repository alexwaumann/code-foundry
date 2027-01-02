package command_test

import (
	"context"
	"errors"
	"testing"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
)

// thread.snooze --snoozed (cmd+shift+s) is the default
// preset: the setting threads.default_snooze reaches it as its at arg's default
// (Overrides.ArgDefaults), and it asks nothing, as a snooze cuts nothing off.
func TestThreadSnoozeDefault(t *testing.T) {
	a := idle("s-aaaa11112222", "one")
	busy := &v1.Thread{Id: "s-cccc55556666", Name: "three", State: v1.ThreadState_THREAD_STATE_CONNECTED, Status: v1.ThreadStatus_THREAD_STATUS_BUSY}
	inView := func(id string) command.Context {
		return command.Context{Window: true, ActiveView: "thread", ActiveThreadID: id}
	}
	now := time.Now()
	tomorrow := time.Date(now.Year(), now.Month(), now.Day()+1, 9, 0, 0, 0, time.Local)
	tests := []struct {
		name      string
		ctx       command.Context
		setting   string // threads.default_snooze, "" for none set
		args      map[string]string
		confirmed bool
		wantAsk   string
		wantErr   error
		wantSave  bool
		wantUntil func(time.Time) bool
	}{
		{name: "without a setting: tomorrow at 9:00 AM", ctx: inView("s-aaaa11112222"),
			wantUntil: func(u time.Time) bool { return u.Equal(tomorrow) }},
		{name: "the setting's preset", ctx: inView("s-aaaa11112222"), setting: "3h",
			wantUntil: func(u time.Time) bool { d := time.Until(u); return d > 179*time.Minute && d <= 3*time.Hour }},
		{name: "save for later", ctx: inView("s-aaaa11112222"), setting: "save", wantSave: true},
		{name: "a setting the arg does not take falls back to tomorrow", ctx: inView("s-aaaa11112222"), setting: "soon",
			wantUntil: func(u time.Time) bool { return u.Equal(tomorrow) }},
		{name: "at given wins over the setting", ctx: inView("s-aaaa11112222"), setting: "save", args: map[string]string{"at": "1h"},
			wantUntil: func(u time.Time) bool { return time.Until(u) <= time.Hour && time.Until(u) > 59*time.Minute }},
		{name: "a busy thread snoozes without asking", ctx: inView("s-cccc55556666"),
			wantUntil: func(u time.Time) bool { return u.Equal(tomorrow) }},
		{name: "a busy thread saves without asking", ctx: inView("s-cccc55556666"), setting: "save", wantSave: true},
		{name: "from the CLI with an id", args: map[string]string{"thread": "11112222"}, wantUntil: func(u time.Time) bool { return u.Equal(tomorrow) }},
		{name: "an at it does not know", ctx: inView("s-aaaa11112222"), args: map[string]string{"at": "soon"}, wantErr: command.ErrInvalidArgs},
		{name: "no thread in a window", ctx: command.Context{Window: true, ActiveView: "pullrequests"}, wantErr: command.ErrNotApplicable},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, fake := newBulkRegistry(t, a, busy)
			if tt.setting != "" {
				reg.SetOverrides(command.Overrides{ArgDefaults: map[string]map[string]string{"thread.snooze": {"at": tt.setting}}})
			}
			_, err := reg.Invoke(context.Background(), tt.ctx, "thread.snooze", withSnoozed(tt.args), command.Confirmed(tt.confirmed))
			var ce *command.ConfirmError
			switch {
			case tt.wantErr != nil:
				if !errors.Is(err, tt.wantErr) {
					t.Fatalf("err = %v, want %v", err, tt.wantErr)
				}
				return
			case tt.wantAsk != "":
				if !errors.As(err, &ce) || ce.Message != tt.wantAsk {
					t.Fatalf("err = %v, want the confirmation %q", err, tt.wantAsk)
				}
				return
			case err != nil:
				t.Fatal(err)
			}
			var reqs []command.SnoozeThreadParams
			for _, r := range fake.Requests() {
				if r, ok := r.(command.SnoozeThreadParams); ok {
					reqs = append(reqs, r)
				}
			}
			if len(reqs) != 1 {
				t.Fatalf("snooze requests = %v, want one", reqs)
			}
			r := reqs[0]
			if r.Save != tt.wantSave {
				t.Errorf("save = %v, want %v", r.Save, tt.wantSave)
			}
			if tt.wantUntil != nil && (r.Until.IsZero() || !tt.wantUntil(r.Until)) {
				t.Errorf("until = %v", r.Until.Local())
			}
		})
	}
}

// withSnoozed is args as the Snooze to Default row gives them.
func withSnoozed(args map[string]string) map[string]string {
	out := map[string]string{"snoozed": "true"}
	for k, v := range args {
		out[k] = v
	}
	return out
}

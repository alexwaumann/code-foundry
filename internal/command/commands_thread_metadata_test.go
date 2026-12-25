package command_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

func TestThreadMetadataCommands(t *testing.T) {
	auto := v1.PermissionMode_PERMISSION_MODE_AUTO
	done := v1.ThreadReportStatus_THREAD_REPORT_STATUS_DONE
	inThread := command.Context{ActiveThreadID: "s-me"}
	tests := []struct {
		name     string
		cmd      string
		ctx      command.Context
		args     map[string]string
		current  *v1.Thread
		others   []*v1.Thread // listed after current
		getErrs  map[string]error
		wantErr  error
		wantCode connect.Code
		wantMsg  string
		wantReqs []any
	}{
		{name: "new with metadata", cmd: "thread.new",
			args:    map[string]string{"project": "r1", "created-by": "s-parent", "brief": "say hi", "labels": "test, b", "budget": "5.00"},
			wantMsg: "created thread s1 in ",
			wantReqs: []any{command.CreateThreadParams{ProjectID: "r1", PermissionMode: auto, CreatedBy: "s-parent", Brief: "say hi",
				Labels: []string{"test", "b"}, BudgetUSD: 5}}},
		// The active thread is the one the user views in the GUI: never the creator.
		{name: "new never takes the creator from the context", cmd: "thread.new", ctx: command.Context{ActiveThreadID: "s-viewed", ActiveProjectID: "r1"},
			wantReqs: []any{command.CreateThreadParams{ProjectID: "r1", PermissionMode: auto}}},
		{name: "new with a $ budget", cmd: "thread.new", args: map[string]string{"project": "r1", "budget": "$0.25"},
			wantReqs: []any{command.CreateThreadParams{ProjectID: "r1", PermissionMode: auto, BudgetUSD: 0.25}}},
		{name: "new with a bad budget", cmd: "thread.new", args: map[string]string{"project": "r1", "budget": "five"}, wantErr: command.ErrInvalidArgs},
		{name: "new with a negative budget", cmd: "thread.new", args: map[string]string{"project": "r1", "budget": "-1"}, wantErr: command.ErrInvalidArgs},

		// thread.edit's labels and budget.
		{name: "labels of the context thread", cmd: "thread.edit", ctx: inThread,
			args:     map[string]string{"add-label": "x,y", "remove-label": "test"},
			current:  &v1.Thread{Name: "child", Labels: []string{"test"}},
			wantMsg:  "thread child (s-me): labels x, y",
			wantReqs: []any{commandtest.GetThread{ID: "s-me"}, command.LabelThreadParams{ID: "s-me", Add: []string{"x", "y"}, Remove: []string{"test"}}}},
		{name: "the last label removed", cmd: "thread.edit", args: map[string]string{"thread": "s-2", "remove-label": "a"},
			current:  &v1.Thread{Labels: []string{"a"}},
			wantMsg:  "thread s-2: labels none",
			wantReqs: []any{commandtest.GetThread{ID: "s-2"}, command.LabelThreadParams{ID: "s-2", Remove: []string{"a"}}}},
		{name: "a label no thread can have", cmd: "thread.edit", ctx: inThread, args: map[string]string{"add-label": "Not OK"}, wantErr: command.ErrInvalidArgs},

		{name: "report on the context thread", cmd: "thread.report", ctx: inThread,
			args:     map[string]string{"status": "done", "summary": "all good", "data": `{"n":1}`},
			wantMsg:  "reported done on thread s-me: all good",
			wantReqs: []any{command.ReportThreadParams{ID: "s-me", Status: done, Summary: "all good", Data: `{"n":1}`}}},
		{name: "report on another thread", cmd: "thread.report", ctx: inThread, args: map[string]string{"thread": "s-9", "status": "blocked"},
			wantMsg:  "reported blocked on thread s-9",
			wantReqs: []any{command.ReportThreadParams{ID: "s-9", Status: v1.ThreadReportStatus_THREAD_REPORT_STATUS_BLOCKED}}},
		{name: "report says a long summary was cut", cmd: "thread.report", ctx: inThread,
			args: map[string]string{"status": "done", "summary": strings.Repeat("x", 1200)},
			wantMsg: "reported done on thread s-me (the summary had 1200 characters and was cut to 1000; details belong in --data): " +
				strings.Repeat("x", 999) + "…",
			wantReqs: []any{command.ReportThreadParams{ID: "s-me", Status: done, Summary: strings.Repeat("x", 1200)}}},
		{name: "report needs a status", cmd: "thread.report", ctx: inThread, args: map[string]string{"summary": "x"}, wantErr: command.ErrInvalidArgs},
		{name: "report refuses an unknown status", cmd: "thread.report", ctx: inThread, args: map[string]string{"status": "meh"}, wantErr: command.ErrInvalidArgs},

		{name: "budget", cmd: "thread.edit", ctx: inThread, args: map[string]string{"budget": "0.0001"},
			current:  &v1.Thread{CostUsd: 0.25},
			wantMsg:  "thread s-me: budget $0.0001 (spent $0.25)",
			wantReqs: []any{commandtest.GetThread{ID: "s-me"}, commandtest.SetThreadBudget{ID: "s-me", BudgetUSD: 0.0001}}},
		{name: "budget 0 removes it", cmd: "thread.edit", ctx: inThread, args: map[string]string{"budget": "0"},
			wantMsg:  "thread s-me: no budget (spent $0.00)",
			wantReqs: []any{commandtest.GetThread{ID: "s-me"}, commandtest.SetThreadBudget{ID: "s-me"}}},
		{name: "budget refuses words", cmd: "thread.edit", ctx: inThread, args: map[string]string{"budget": "lots"}, wantErr: command.ErrInvalidArgs},

		{name: "one thread prints the metadata", cmd: "thread.list", args: map[string]string{"thread": "s-2"},
			current: &v1.Thread{Name: "child", State: v1.ThreadState_THREAD_STATE_CONNECTED, Status: v1.ThreadStatus_THREAD_STATUS_NEEDS_ATTENTION,
				StatusReason: "budget reached", WorktreePath: "/wt", CreatedBy: "s-1", CreatedByName: "Parent", Brief: "say hi",
				Labels: []string{"a", "b"}, ReportStatus: done, ReportSummary: "all good", ReportData: `{"n":1}`,
				CostUsd: 1.5, BudgetUsd: 5},
			others: []*v1.Thread{{Id: "s-1", Name: "Parent"}},
			wantMsg: "thread child (s-2)\nstatus: needs attention (budget reached)\nworktree: /wt\ncreated by: Parent (s-1)\nbrief: say hi\n" +
				"labels: a, b\nreport: done: all good\nreport data: {\"n\":1}\ncost: $1.50 of a $5.00 budget",
			wantReqs: []any{commandtest.GetThread{ID: "s-2", WithDetail: true}, commandtest.GetThread{ID: "s-1"}}},
		// The creator is resolved by its id: its current name, the recorded one only
		// once it is removed.
		{name: "one thread shows a renamed creator's current name", cmd: "thread.list", args: map[string]string{"thread": "s-2"},
			current: &v1.Thread{Name: "child", Status: v1.ThreadStatus_THREAD_STATUS_IDLE, WorktreePath: "/wt", CreatedBy: "s-1", CreatedByName: "Parent"},
			others:  []*v1.Thread{{Id: "s-1", Name: "Parent, renamed"}},
			wantMsg: "thread child (s-2)\nstatus: idle\nworktree: /wt\ncreated by: Parent, renamed (s-1)\ncost: $0.00"},
		{name: "one thread names an unnamed creator by its id", cmd: "thread.list", args: map[string]string{"thread": "s-2"},
			current: &v1.Thread{Name: "child", Status: v1.ThreadStatus_THREAD_STATUS_IDLE, WorktreePath: "/wt", CreatedBy: "s-1", CreatedByName: "Parent"},
			others:  []*v1.Thread{{Id: "s-1"}},
			wantMsg: "thread child (s-2)\nstatus: idle\nworktree: /wt\ncreated by: s-1 (s-1)\ncost: $0.00"},
		{name: "one thread keeps a removed creator's recorded name", cmd: "thread.list", args: map[string]string{"thread": "s-2"},
			current: &v1.Thread{Name: "child", Status: v1.ThreadStatus_THREAD_STATUS_IDLE, WorktreePath: "/wt", CreatedBy: "s-1", CreatedByName: "Parent"},
			getErrs: map[string]error{"s-1": connect.NewError(connect.CodeNotFound, errors.New("thread s-1 not found"))},
			wantMsg: "thread child (s-2)\nstatus: idle\nworktree: /wt\ncreated by: Parent (s-1, removed)\ncost: $0.00"},
		{name: "one thread fails when the creator cannot be read", cmd: "thread.list", args: map[string]string{"thread": "s-2"},
			current:  &v1.Thread{Name: "child", CreatedBy: "s-1"},
			getErrs:  map[string]error{"s-1": connect.NewError(connect.CodeUnavailable, errors.New("down"))},
			wantCode: connect.CodeUnavailable},
		{name: "one thread shows the branch a new worktree was created for", cmd: "thread.list", ctx: inThread, args: map[string]string{"thread": "s-me"},
			current: &v1.Thread{Status: v1.ThreadStatus_THREAD_STATUS_IDLE, WorktreePath: "/wt/cf-x", CreatedWorktree: true, Branch: "cf/x"},
			wantMsg: "thread s-me\nstatus: idle\nworktree: /wt/cf-x\ncreated for branch: cf/x\ncost: $0.00"},
		{name: "one plain thread", cmd: "thread.list", ctx: inThread, args: map[string]string{"thread": "s-me"},
			current: &v1.Thread{State: v1.ThreadState_THREAD_STATE_DISCONNECTED, Status: v1.ThreadStatus_THREAD_STATUS_IDLE, StatusReason: "at prompt", WorktreePath: "/wt"},
			wantMsg: "thread s-me\nstatus: idle (at prompt), disconnected\nworktree: /wt\ncost: $0.00"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, b, _ := newLifecycleRegistry(t)
			withListOne(t, reg, b)
			b.Current, b.Others, b.GetErrs = tt.current, tt.others, tt.getErrs
			res, err := reg.Invoke(context.Background(), tt.ctx, tt.cmd, tt.args, command.Confirmed(true))
			switch {
			case tt.wantCode != 0:
				if connect.CodeOf(err) != tt.wantCode {
					t.Fatalf("err = %v, want code %v", err, tt.wantCode)
				}
			case !errors.Is(err, tt.wantErr):
				t.Fatalf("err = %v, want %v", err, tt.wantErr)
			}
			if tt.wantErr != nil {
				if got := b.Requests(); len(got) != 0 {
					t.Errorf("requests = %v, want none", got)
				}
				return
			}
			if tt.wantMsg != "" && res.Message != tt.wantMsg {
				t.Errorf("message = %q, want %q", res.Message, tt.wantMsg)
			}
			if tt.wantReqs != nil {
				if got := b.Requests(); !slices.EqualFunc(got, tt.wantReqs, commandtest.Equal) {
					t.Errorf("requests = %v, want %v", got, tt.wantReqs)
				}
			}
		})
	}
}

func TestThreadListOneShowsReportTime(t *testing.T) {
	reg, b, _ := newLifecycleRegistry(t)
	withListOne(t, reg, b)
	at := time.Date(2026, 10, 17, 9, 30, 0, 0, time.Local)
	b.Current = &v1.Thread{ReportStatus: v1.ThreadReportStatus_THREAD_REPORT_STATUS_PROGRESS, ReportAt: timestamppb.New(at)}
	res, err := reg.Invoke(context.Background(), command.Context{}, "thread.list", map[string]string{"thread": "s-1"})
	if err != nil {
		t.Fatal(err)
	}
	if want := "report: progress (2026-10-17 09:30:00)"; !slices.Contains(strings.Split(res.Message, "\n"), want) {
		t.Errorf("message = %q, want a line %q", res.Message, want)
	}
}

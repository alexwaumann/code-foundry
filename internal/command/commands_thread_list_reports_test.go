package command_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// thread.list --report: the read chooses the threads by their reports (internal/pageop's
// tests); this is the text of what it gave, and what the command asks of it.
func TestThreadListReports(t *testing.T) {
	at := timestamppb.New(time.Date(2026, 10, 18, 9, 30, 0, 0, time.UTC))
	done := &v1.Thread{Id: "s-867564981c98", Name: "Fix the login", Status: v1.ThreadStatus_THREAD_STATUS_NEEDS_ATTENTION, StatusReason: "finished",
		CreatedBy: "s-7754a478e649", Labels: []string{"bug"},
		ReportStatus: v1.ThreadReportStatus_THREAD_REPORT_STATUS_DONE, ReportSummary: "Fixed the\nredirect", ReportData: `{"pr": 12, "files": ["a.go"]}`, ReportAt: at}
	blocked := &v1.Thread{Id: "s-000000000002", Name: "Docs", Status: v1.ThreadStatus_THREAD_STATUS_IDLE, CreatedBy: "s-7754a478e649",
		ReportStatus: v1.ThreadReportStatus_THREAD_REPORT_STATUS_BLOCKED, ReportSummary: "needs a token"}
	silent := &v1.Thread{Id: "s-000000000003", Status: v1.ThreadStatus_THREAD_STATUS_BUSY, CreatedBy: "s-7754a478e649"}
	children := []*v1.Thread{done, blocked, silent}
	// The list says the report predates the thread's latest turn (the wake's rule).
	superseded := &v1.Thread{Id: "s-000000000004", Name: "Alias", Status: v1.ThreadStatus_THREAD_STATUS_BUSY,
		ReportStatus: v1.ThreadReportStatus_THREAD_REPORT_STATUS_DONE, ReportSummary: "Added --pending-only", ReportStale: true}
	gone := []*v1.RemovedThread{
		{Id: "s-00000000000a", Name: "Add persistence", CreatedBy: "s-7754a478e649", RemovedAt: at,
			ReportStatus: v1.ThreadReportStatus_THREAD_REPORT_STATUS_DONE, ReportSummary: "c6b0cb6", ReportData: `{"n": 1}`},
		{Id: "s-00000000000b", CreatedBy: "s-7754a478e649", RemovedAt: at},
	}
	rows := func(live []*v1.Thread, removed ...*v1.RemovedThread) []pageapi.ThreadSummary {
		out := []pageapi.ThreadSummary{}
		for _, th := range live {
			out = append(out, publicrecord.Thread(th))
		}
		for _, r := range removed {
			out = append(out, publicrecord.Removed(r))
		}
		return out
	}
	var tree pageapi.ThreadListResult
	for _, th := range subtree() {
		tree.Items = append(tree.Items, publicrecord.Thread(th))
		tree.Depths = append(tree.Depths, th.GetDepth())
	}
	tests := []struct {
		name       string
		args       map[string]string
		read       pageapi.ThreadListResult // Total: len(Items) when 0
		wantArgs   string                   // the read's
		wantMsg    string
		wantCode   connect.Code
		wantArgErr bool
	}{
		{name: "every child, unreported ones with -", args: map[string]string{"report": "any", "created-by": "64981c98"},
			read:     pageapi.ThreadListResult{Items: rows(children)},
			wantArgs: `{"createdBy":"s-867564981c98","limit":50,"report":"any"}`,
			wantMsg: "s-867564981c98  done     Fix the login  Fixed the redirect (data)\n" +
				"s-000000000002  blocked  Docs           needs a token\n" +
				"s-000000000003  -        (unnamed)"},
		// A done report from before a follow-up looked current.
		{name: "a stale report is marked", args: map[string]string{"report": "any"},
			read:     pageapi.ThreadListResult{Items: rows([]*v1.Thread{superseded, blocked})},
			wantArgs: `{"limit":50,"report":"any"}`,
			wantMsg: "s-000000000004  done*    Alias  Added --pending-only (report predates its last message)\n" +
				"s-000000000002  blocked  Docs   needs a token"},
		{name: "a status goes to the read", args: map[string]string{"report": "blocked"},
			read:     pageapi.ThreadListResult{Items: rows([]*v1.Thread{blocked})},
			wantArgs: `{"limit":50,"report":"blocked"}`, wantMsg: "s-000000000002  blocked  Docs  needs a token"},
		{name: "what the limit cut", args: map[string]string{"report": "any", "limit": "2"},
			read:     pageapi.ThreadListResult{Items: rows(children[:2]), More: true, Total: 3},
			wantArgs: `{"limit":2,"report":"any"}`,
			wantMsg: "s-867564981c98  done     Fix the login  Fixed the redirect (data)\ns-000000000002  blocked  Docs           needs a token\n" +
				"(the 2 most recently active of 3; a larger --limit lists more)"},
		{name: "removed threads after the others", args: map[string]string{"report": "any", "all": "true"},
			read:     pageapi.ThreadListResult{Items: rows([]*v1.Thread{blocked}, gone...)},
			wantArgs: `{"all":true,"limit":50,"report":"any"}`,
			wantMsg: "s-000000000002  blocked  Docs             needs a token\n" +
				"s-00000000000a  removed  Add persistence  last report done: c6b0cb6 (data)\n" +
				"s-00000000000b  removed  (unnamed)        no report"},
		{name: "a tree: each one's cost and a total line", args: map[string]string{"report": "any", "descendants-of": "s-0rch00000000"},
			read: tree, wantArgs: `{"descendantsOf":"s-0rch00000000","limit":50,"report":"any"}`,
			wantMsg: "s-0rch00000000  -         Orchestrator  $0.05\n" +
				"s-1eada0000000  progress  ↳ Lead A      $0.01    2 workers started\n" +
				"s-a10000000000  -           ↳ Worker 1  $0.0040\n" +
				"s-a20000000000  done        ↳ Worker 2  $0.0035  Added --json\n" +
				"s-1eadb0000000  -         ↳ Lead B      $1.50\n" +
				"total: 5 threads, $1.57"},
		{name: "empty says archived threads are left out", args: map[string]string{"report": "any"},
			wantArgs: `{"limit":50,"report":"any"}`, wantMsg: "no threads (archived threads are left out; --archived include adds them)"},
		{name: "created-by an unknown suffix", args: map[string]string{"report": "any", "created-by": "ffff"}, wantCode: connect.CodeNotFound},
		{name: "an unknown status", args: map[string]string{"report": "shipped"}, wantArgErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg := command.NewRegistry()
			read := tt.read
			if read.Items == nil {
				read.Items = []pageapi.ThreadSummary{}
			}
			if read.Total == 0 {
				read.Total = int32(len(read.Items))
			}
			data := commandtest.WithData(reg).Answer("thread.list", read)
			b := &commandtest.Thread{Others: children}
			if err := command.RegisterThreadList(reg, command.ThreadListDeps{Thread: b, Project: &commandtest.Project{}}); err != nil {
				t.Fatal(err)
			}
			res, err := reg.Invoke(context.Background(), command.Context{}, "thread.list", tt.args)
			switch {
			case tt.wantArgErr:
				if !errors.Is(err, command.ErrInvalidArgs) {
					t.Fatalf("err = %v, want an argument error", err)
				}
				return
			case tt.wantCode != 0:
				if connect.CodeOf(err) != tt.wantCode {
					t.Fatalf("err = %v, want %v", err, tt.wantCode)
				}
				return
			case err != nil:
				t.Fatal(err)
			}
			if asked := data.Asked(); len(asked) != 1 || asked[0].ArgsJSON != tt.wantArgs {
				t.Errorf("read %v, want one with %s", asked, tt.wantArgs)
			}
			if res.Message != tt.wantMsg {
				t.Errorf("output =\n%s\nwant\n%s", res.Message, tt.wantMsg)
			}
			// The --json is the read's answer, the one the text was built from.
			if got, want := mustJSON(t, res.JSON), mustJSON(t, read); got != want {
				t.Errorf("--json %s, the read gave %s", got, want)
			}
			// The list says it all: no thread is read on its own.
			for _, r := range b.Requests() {
				if g, ok := r.(commandtest.GetThread); ok {
					t.Errorf("Get %v", g)
				}
			}
		})
	}
}

package procscan

import (
	"bufio"
	"context"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// at is a start time of the tables below; the kernel's have microseconds.
func at(us int64) time.Time { return time.UnixMicro(1_700_000_000_000_000 + us) }

func TestFindOrphan(t *testing.T) {
	const self = 900
	claude := Proc{PID: 10, PPID: 1, PGID: 10, Start: at(1)}
	tool := Proc{PID: 11, PPID: 10, PGID: 10, Start: at(2)}    // stayed in its group
	bash := Proc{PID: 20, PPID: 10, PGID: 20, Start: at(3)}    // a Bash call
	server := Proc{PID: 21, PPID: 20, PGID: 20, Start: at(4)}  // what it runs
	detached := Proc{PID: 30, PPID: 1, PGID: 30, Start: at(5)} // left for good: a clean stop leaves it alone too
	stranger := Proc{PID: 40, PPID: 5, PGID: 40, Start: at(6)}
	next := Proc{PID: self, PPID: 20, PGID: self, Start: at(7)} // the new daemon, started by the old one's child
	all := []Proc{claude, tool, bash, server, detached, stranger, next}
	with := func(p Proc, change func(*Proc)) []Proc {
		ps := slices.Clone(all)
		change(&ps[slices.IndexFunc(ps, func(q Proc) bool { return q.PID == p.PID })])
		return ps
	}
	tests := []struct {
		name  string
		procs []Proc
		root  Root
		want  []int // groups; nil: passed over
	}{
		{"tree", all, Root{10, at(1), ReachTree}, []int{10, 20}},
		{"group", all, Root{10, at(1), ReachGroup}, []int{10}},
		{"unknown reach is the group", all, Root{10, at(1), "later"}, []int{10}},
		{"gone", all, Root{12, at(1), ReachTree}, nil},
		{"another process has the pid, a microsecond later", all, Root{10, at(2), ReachTree}, nil},
		{"its parent runs: another daemon's child", with(claude, func(p *Proc) { p.PPID = 5 }), Root{10, at(1), ReachTree}, nil},
		{"does not lead its group", with(claude, func(p *Proc) { p.PGID = 9 }), Root{10, at(1), ReachTree}, nil},
		{"zombie", with(claude, func(p *Proc) { p.Zombie = true }), Root{10, at(1), ReachTree}, nil},
		{"launchd", all, Root{1, at(1), ReachTree}, nil},
		{"terminal, the shell in front", with(claude, func(p *Proc) { p.Foreground = 10 }), Root{10, at(1), ReachTerminal}, []int{10}},
		{"terminal, a job in front", with(claude, func(p *Proc) { p.Foreground = 20 }), Root{10, at(1), ReachTerminal}, []int{10, 20}},
		{"terminal, the job in front is not the shell's", with(claude, func(p *Proc) { p.Foreground = 40 }), Root{10, at(1), ReachTerminal}, []int{10}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			o := findOrphan(tt.procs, tt.root, self)
			if o == nil {
				if tt.want != nil {
					t.Fatalf("passed over, want groups %v", tt.want)
				}
				return
			}
			if !slices.Equal(o.groups, tt.want) {
				t.Errorf("groups = %v, want %v", o.groups, tt.want)
			}
		})
	}
}

// Between two looks a process may exit, start others, or its pid and group go to somebody else.
func TestOrphanFollow(t *testing.T) {
	const self = 900
	claude := Proc{PID: 10, PPID: 1, PGID: 10, Start: at(1)}
	bash := Proc{PID: 20, PPID: 10, PGID: 20, Start: at(2)}
	orphaned := bash
	orphaned.PPID = 1
	tests := []struct {
		name  string
		reach Reach
		then  []Proc
		want  []int // pids still followed
	}{
		{"all gone", ReachTree, nil, nil},
		{"claude gone, its command left", ReachTree, []Proc{orphaned}, []int{20}},
		{"the command started another, in a group of its own", ReachTree,
			[]Proc{orphaned, {PID: 31, PPID: 20, PGID: 31, Start: at(9)}}, []int{20, 31}},
		{"another process in the group", ReachTree, []Proc{orphaned, {PID: 22, PPID: 1, PGID: 20, Start: at(9)}}, []int{20, 22}},
		{"the pid and the group are another's now", ReachTree, []Proc{{PID: 20, PPID: 5, PGID: 20, Start: at(9)}}, nil},
		{"a zombie", ReachTree, []Proc{{PID: 10, PPID: 1, PGID: 10, Start: at(1), Zombie: true}}, nil},
		{"group: a child in another group is not followed", ReachGroup, []Proc{claude, bash}, []int{10}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			o := findOrphan([]Proc{claude, bash}, Root{10, at(1), tt.reach}, self)
			var got []int
			for _, p := range o.follow(tt.then, self) {
				got = append(got, p.PID)
			}
			if !slices.Equal(got, tt.want) {
				t.Errorf("follows %v, want %v", got, tt.want)
			}
		})
	}
}

// startOrphan runs script, a job of a shell that exits at once, in a group of its own, and
// returns it with the pids script printed (n lines) before that shell went.
func startOrphan(t *testing.T, script string, n int) (Proc, []int) {
	t.Helper()
	cmd := exec.Command("/bin/sh", "-c", `set -m; /bin/sh -c "$0" 2>/dev/null & echo $!; read go`, script)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	in, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	var pids []int
	sc := bufio.NewScanner(out)
	for len(pids) < n+1 && sc.Scan() {
		pid, err := strconv.Atoi(strings.TrimSpace(sc.Text()))
		if err != nil {
			t.Fatal(err)
		}
		pids = append(pids, pid)
	}
	if len(pids) < n+1 {
		t.Fatalf("the script printed %v, want %d pids", pids, n+1)
	}
	for _, pid := range pids {
		t.Cleanup(func() { _ = syscall.Kill(pid, syscall.SIGKILL) })
	}
	_ = in.Close()
	_ = cmd.Process.Kill()
	_, _ = cmd.Process.Wait()
	// The job's own pid is printed by the shell, the others by the script: either may be first.
	for _, pid := range pids {
		if p, err := Get(pid); err == nil && p.PPID == 1 {
			return p, slices.DeleteFunc(pids, func(q int) bool { return q == pid })
		}
	}
	t.Fatalf("none of %v is an orphan", pids)
	return Proc{}, nil
}

func running(t *testing.T, pid int) bool {
	t.Helper()
	ps, err := List()
	if err != nil {
		t.Fatal(err)
	}
	return slices.ContainsFunc(ps, func(p Proc) bool { return p.PID == pid && !p.Zombie })
}

// A real tree: a root and a command in a group of its own, which ignores SIGTERM.
func TestStopOrphansLive(t *testing.T) {
	const script = `set -m; /bin/sh -c 'trap "" TERM; echo $$; while :; do sleep 1; done' & wait`
	root, kids := startOrphan(t, script, 1)
	bystander, _ := startOrphan(t, `exec sleep 1000`, 0)
	ctx := context.Background()

	wrong := []Root{
		{PID: root.PID, Start: root.Start.Add(time.Microsecond), Reach: ReachTree},
		{PID: bystander.PID, Start: root.Start, Reach: ReachTree},
	}
	if stopped, left, err := StopOrphans(ctx, wrong, 0, time.Hour); err != nil || stopped != nil || left != nil {
		t.Fatalf("StopOrphans(others) = %v, %v, %v; want nothing", stopped, left, err)
	}
	if !running(t, root.PID) || !running(t, bystander.PID) {
		t.Fatal("a process whose start time does not match was stopped")
	}

	right := []Root{{PID: root.PID, Start: root.Start, Reach: ReachTree}}
	stopped, left, err := StopOrphans(ctx, right, 100*time.Millisecond, time.Hour)
	if err != nil || len(left) != 0 {
		t.Fatalf("left %v, %v", left, err)
	}
	for _, pid := range append(kids, root.PID) {
		if !slices.ContainsFunc(stopped, func(p Proc) bool { return p.PID == pid }) {
			t.Errorf("%d is not among the stopped %v", pid, stopped)
		}
		if running(t, pid) {
			t.Errorf("%d still runs", pid)
		}
	}
	if !running(t, bystander.PID) {
		t.Error("a process nobody named was stopped")
	}
}

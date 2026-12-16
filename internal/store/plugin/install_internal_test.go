package plugin

import (
	"fmt"
	"testing"
)

// An install is in the list once, at its last step, and those that ended make room for later
// ones. One that still runs stays, however many others ended.
func TestInstallsAreKept(t *testing.T) {
	var s installState
	step := func(ref string, p InstallPhase) {
		s.keep(Install{InstallProgress: InstallProgress{Ref: ref, Phase: p}})
	}
	list := func() (out []string) {
		for _, i := range s.steps {
			out = append(out, i.Ref+" "+i.Phase.String())
		}
		return out
	}
	step("slow", InstallDownloading)
	step("demo", InstallResolving)
	step("demo", InstallDone)
	step("demo", InstallResolving)
	step("demo", InstallFailed)
	if got, want := fmt.Sprint(list()), "[demo failed demo done slow downloading]"; got != want {
		t.Errorf("installs = %s, want %s", got, want)
	}
	for i := range 30 {
		step(fmt.Sprint("p", i), InstallDone)
	}
	got := list()
	if len(got) != keptInstalls+1 || got[0] != "p29 done" || got[keptInstalls] != "slow downloading" {
		t.Errorf("installs = %q", got)
	}
}

package repolocktest

import (
	"os/exec"
	"strings"
	"testing"
)

// Neither side has to be there when the other one comes.
func TestGateOpenedBeforeAnybodyComes(t *testing.T) {
	script, reached, open := Gate(t)
	open()
	for range 2 { // the second finds no gate
		ran := make(chan error, 1)
		go func() { ran <- exec.Command("/bin/sh", "-c", script).Run() }()
		if err := Next(t, ran, "end of the script"); err != nil {
			t.Fatal(err)
		}
	}
	Next(t, reached, "script at the gate")
}

func TestChildren(t *testing.T) {
	script, reached, open := Gate(t)
	cmd := exec.Command("/bin/sh", "-c", "(/bin/sh -c '"+script+"; :'); :", "outer")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	Next(t, reached, "script at the gate")
	got := children()
	open()
	if err := cmd.Wait(); err != nil {
		t.Fatal(err)
	}
	outer, inner := strings.Index(got, "\n  "), strings.Index(got, "\n    ")
	if outer < 0 || inner < outer || !strings.Contains(got[inner:], "go-on") {
		t.Errorf("children:%s", got)
	}
	if got := children(); got != " none" {
		t.Errorf("afterwards:%s", got)
	}
}

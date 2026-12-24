package procscan

import (
	"encoding/binary"
	"os"
	"os/exec"
	"slices"
	"testing"
	"time"
)

func TestParseEnviron(t *testing.T) {
	args := func(argc int, rest string) []byte {
		b := binary.LittleEndian.AppendUint32(nil, uint32(argc))
		return append(b, rest...)
	}
	for _, tt := range []struct {
		name string
		b    []byte
		want []string
	}{
		{"arguments then environment", args(2, "/bin/x\x00\x00\x00\x00/bin/x\x00-a\x00HOME=/h\x00A=b\x00\x00junk\x00"), []string{"HOME=/h", "A=b"}},
		{"an empty argument", args(2, "/bin/x\x00\x00x\x00\x00K=v\x00"), []string{"K=v"}},
		{"no environment", args(1, "/bin/x\x00\x00/bin/x\x00\x00"), nil},
		{"hidden", args(1, "/bin/sh\x00\x00/bin/sh\x00"), nil},
		{"short", []byte{1, 0}, nil},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if got := parseEnviron(tt.b); !slices.Equal(got, tt.want) {
				t.Errorf("parseEnviron = %q, want %q", got, tt.want)
			}
		})
	}
}

// The environment of a process that is not one of macOS's own is read as it started.
func TestEnvironOfAChild(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	child := exec.Command(exe, "-test.run=^TestHelperSleep$")
	child.Env = []string{"CF_ENVIRON_TEST=1", "CF_ENVIRON_HELPER=1"}
	if err := child.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = child.Process.Kill(); _ = child.Wait() }()
	env, err := Environ(child.Process.Pid)
	if err != nil {
		t.Fatal(err)
	}
	if len(env) < len(child.Env) || !slices.Equal(env[:len(child.Env)], child.Env) {
		t.Errorf("Environ = %q, want %q first", env, child.Env)
	}
}

// TestHelperSleep is TestEnvironOfAChild's child: it waits to be killed.
func TestHelperSleep(t *testing.T) {
	if os.Getenv("CF_ENVIRON_HELPER") == "" {
		t.Skip("the child of TestEnvironOfAChild")
	}
	time.Sleep(time.Minute)
}

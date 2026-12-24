package procscan

import (
	"bytes"
	"encoding/binary"
	"fmt"

	"golang.org/x/sys/unix"
)

// Environ is the environment process pid started with (what kern.procargs2 keeps after its
// arguments), as KEY=value strings, and after it the kernel's own values for the loader
// (stack_guard=, executable_file=, ...), which no environment variable of the app's is named
// like. macOS keeps it from another process for its own programs (/bin/zsh, /bin/sh,
// /usr/bin/env): theirs is empty here.
func Environ(pid int) ([]string, error) {
	b, err := unix.SysctlRaw("kern.procargs2", pid)
	if err != nil {
		return nil, fmt.Errorf("procscan: environment of %d: %w", pid, err)
	}
	return parseEnviron(b), nil
}

// parseEnviron reads kern.procargs2's layout: argc (a 32-bit int), the executable's path, NULs
// up to the arguments, argc arguments, then the environment and the loader's values, up to an
// empty string or the end.
func parseEnviron(b []byte) []string {
	if len(b) < 4 {
		return nil
	}
	argc := int(binary.LittleEndian.Uint32(b))
	rest := b[4:]
	i := bytes.IndexByte(rest, 0)
	if i < 0 {
		return nil
	}
	rest = bytes.TrimLeft(rest[i:], "\x00")
	var env []string
	for n := 0; len(rest) > 0; n++ {
		s := rest
		if i := bytes.IndexByte(rest, 0); i >= 0 {
			s, rest = rest[:i], rest[i+1:]
		} else {
			rest = nil
		}
		if n < argc {
			continue
		}
		if len(s) == 0 {
			break
		}
		env = append(env, string(s))
	}
	return env
}

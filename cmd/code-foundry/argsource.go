package main

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"strings"
	"unicode"

	"github.com/alexwaumann/code-foundry/internal/command"
)

// maxArgSource bounds what readArgSource reads; the daemon refuses large values anyway
// (thread.report's data is at most 16 KiB).
const maxArgSource = 1 << 20

// readArgSource is a FileOrStdin arg's value (ArgSpec.file_or_stdin): the contents of
// <path> for @<path> (relative to the CLI's cwd; ~/ is the home directory), stdin for -, else the value as given.
// @file:<path> whose file:<path> does not exist reads <path>: agents read the old help text
// "(@file: from a file)" as a prefix.
// A value with whitespace that names no file is also taken as given: a prompt may
// start with a Claude Code file mention ("@main.go explain this").
func (cl *cli) readArgSource(name, v string) (string, error) {
	var r io.Reader
	switch {
	case v == "-":
		if cl.stdin == nil {
			return "", fmt.Errorf("--%s -: no stdin to read", name)
		}
		r = cl.stdin
	case strings.HasPrefix(v, "@"):
		p := strings.TrimPrefix(v, "@")
		f, err := cl.openArgFile(p)
		// "@file:" is a prefix agents read into the old help text ("@file: from a file"):
		// @file:/tmp/msg.md means /tmp/msg.md. A file literally named file:… still wins.
		rest, prefixed := strings.CutPrefix(p, "file:")
		prefixed = prefixed && rest != ""
		if errors.Is(err, fs.ErrNotExist) && prefixed {
			f, err = cl.openArgFile(rest)
		}
		if errors.Is(err, fs.ErrNotExist) && strings.ContainsFunc(v, unicode.IsSpace) {
			return v, nil
		}
		if err != nil {
			if prefixed && errors.Is(err, fs.ErrNotExist) {
				return "", fmt.Errorf("--%s: %w (pass @<path>, with no file: before the path)", name, err)
			}
			return "", fmt.Errorf("--%s: %w", name, err)
		}
		defer func() { _ = f.Close() }()
		r = f
	default:
		return v, nil
	}
	b, err := io.ReadAll(io.LimitReader(r, maxArgSource+1))
	if err != nil {
		return "", fmt.Errorf("--%s: %w", name, err)
	}
	if len(b) > maxArgSource {
		return "", fmt.Errorf("--%s: more than %d bytes", name, maxArgSource)
	}
	if len(b) == 0 {
		// An empty value is no value to the daemon: say what was empty, not that the arg
		// is missing.
		if v == "-" {
			return "", fmt.Errorf("--%s -: stdin was empty", name)
		}
		return "", fmt.Errorf("--%s %s: the file is empty", name, v)
	}
	return string(b), nil
}

// openArgFile opens the file an @<path> names: relative to the CLI's cwd, ~/ the home
// directory.
func (cl *cli) openArgFile(p string) (*os.File, error) {
	if strings.HasPrefix(p, "~/") {
		// The shell expands no ~ after @; absPath leaves it for the daemon, but the
		// CLI opens this file itself.
		if e, err := command.ExpandPath(p); err == nil {
			p = e
		}
	}
	p, err := cl.absPath(p)
	if err != nil {
		return nil, err
	}
	return os.Open(p)
}

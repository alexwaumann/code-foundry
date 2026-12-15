package fsx

import (
	"bytes"
	"os"
	"unsafe"

	"golang.org/x/sys/unix"
)

// openedPath is where f is, without a symlink on the way, as the system has it: the file that
// was opened, whatever the path it was opened by leads to now.
func openedPath(f *os.File, _ string) (string, error) {
	c, err := f.SyscallConn()
	if err != nil {
		return "", err
	}
	// On the heap, since the closure goes to an interface, so its address stays the same.
	var buf [unix.PathMax]byte
	var failed error
	if err := c.Control(func(fd uintptr) {
		_, failed = unix.FcntlInt(fd, unix.F_GETPATH, int(uintptr(unsafe.Pointer(&buf[0]))))
	}); err != nil {
		return "", err
	}
	if failed != nil {
		return "", os.NewSyscallError("fcntl", failed)
	}
	path, _, _ := bytes.Cut(buf[:], []byte{0})
	return string(path), nil
}

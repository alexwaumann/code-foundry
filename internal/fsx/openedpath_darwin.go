package fsx

import (
	"bytes"
	"os"
	"sync"
	"unsafe"

	"golang.org/x/sys/unix"
)

// pathBufs are F_GETPATH's buffers. The kernel writes the path through a uintptr, which does not
// hold a buffer in place: one on the goroutine's stack moves when the stack grows on the way into
// the call, and the path is then written where it was, leaving the buffer empty. The compiler may
// keep a local buffer on the stack even where a closure takes it, so the buffers are the heap's,
// which does not move them.
var pathBufs = sync.Pool{New: func() any { return new([unix.PathMax]byte) }}

// openedPath is where f is, without a symlink on the way, as the system has it: the file that
// was opened, whatever the path it was opened by leads to now.
func openedPath(f *os.File, _ string) (string, error) {
	c, err := f.SyscallConn()
	if err != nil {
		return "", err
	}
	buf := pathBufs.Get().(*[unix.PathMax]byte)
	defer pathBufs.Put(buf)
	clear(buf[:])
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

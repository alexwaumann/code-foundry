package daemon

import (
	"io/fs"
	"strings"
	"syscall"
	"testing"
	"time"
)

// Only a home or lock file that does not exist, or is another one now, two looks in a row, ends
// the daemon. Looks a sleep or a change of the clock comes between are not in a row.
func TestHomeWatchDecides(t *testing.T) {
	const every = 30 * time.Second
	home := watched{name: "folder", path: "/h", id: fileID{dev: 1, ino: 10}}
	lock := watched{name: "lock file", path: "/h/daemon.lock", id: fileID{dev: 1, ino: 11}}
	failed := func(errno syscall.Errno) func(watched) (fileID, error) {
		return func(w watched) (fileID, error) { return fileID{}, &fs.PathError{Op: "stat", Path: w.path, Err: errno} }
	}
	// What a stat finds at a path: "" the file the daemon started with.
	found := map[string]func(w watched) (fileID, error){
		"":       func(w watched) (fileID, error) { return w.id, nil },
		"gone":   failed(syscall.ENOENT),
		"other":  func(watched) (fileID, error) { return fileID{dev: 1, ino: 99}, nil },
		"moved":  func(w watched) (fileID, error) { return fileID{dev: 2, ino: w.id.ino}, nil }, // its number, on another volume
		"denied": failed(syscall.EACCES),
		"io":     failed(syscall.EIO),
	}
	// A look: what is at the two paths, how long since the last look on each clock (every when
	// both are 0), and whether it ends the daemon.
	type look struct {
		home, lock string
		mono, wall time.Duration
		gone       bool
	}
	tests := []struct {
		name  string
		looks []look
	}{
		{"a home that stays ends nothing", []look{{}, {}, {}}},
		{"a deleted home, twice", []look{{home: "gone"}, {home: "gone", gone: true}}},
		{"another folder at the home's path, twice", []look{{home: "other"}, {home: "other", gone: true}}},
		{"a folder of the same number on another volume", []look{{home: "moved"}, {home: "moved", gone: true}}},
		{"deleted, then another folder made there", []look{{home: "gone"}, {home: "other", gone: true}}},
		{"a deleted lock file, twice", []look{{lock: "gone"}, {lock: "gone", gone: true}}},
		{"another lock file, twice", []look{{lock: "other"}, {lock: "other", gone: true}}},
		{"once is not enough", []look{{home: "gone"}, {}, {home: "gone"}, {}, {lock: "gone"}, {}}},
		{"no permission is no answer", []look{{home: "denied"}, {home: "denied"}, {home: "denied"}}},
		{"an I/O error is no answer", []look{{home: "io"}, {home: "io"}, {lock: "io"}, {lock: "io"}}},
		{"an error between two lost looks splits them", []look{{home: "gone"}, {home: "io"}, {home: "gone"}, {home: "gone", gone: true}}},
		{"a lock that cannot be read in a home that is here", []look{{lock: "denied"}, {lock: "denied"}}},
		{"a sleep between two looks splits them", []look{{home: "gone"}, {home: "gone", mono: every, wall: 8 * time.Hour}, {home: "gone", gone: true}}},
		{"a short nap splits them too", []look{{home: "gone"}, {home: "gone", mono: every, wall: every + 10*time.Second}, {home: "gone", gone: true}}},
		{"the clock set back", []look{{home: "gone"}, {home: "gone", mono: every, wall: every - time.Hour}, {home: "gone", gone: true}}},
		{"the clock set forward", []look{{home: "gone"}, {home: "gone", mono: every, wall: every + time.Hour}, {home: "gone", gone: true}}},
		{"the clock adjusted by a second", []look{{home: "gone"}, {home: "gone", mono: every, wall: every + time.Second, gone: true}}},
		{"a look late on a busy machine", []look{{home: "gone"}, {home: "gone", mono: 2*every + time.Second, wall: 2*every + time.Second, gone: true}}},
		{"looks far apart are not in a row", []look{{home: "gone"}, {home: "gone", mono: 10 * time.Minute, wall: 10 * time.Minute}, {home: "gone", gone: true}}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var now look
			w := &homeWatch{every: every, home: home, lock: lock, stat: func(path string) (fileID, error) {
				switch path {
				case home.path:
					return found[now.home](home)
				case lock.path:
					return found[now.lock](lock)
				}
				t.Fatalf("stat of %s", path)
				return fileID{}, nil
			}}
			at := instant{wall: time.Date(2027, 1, 1, 9, 0, 0, 0, time.UTC)}
			for i, l := range tt.looks {
				now = l
				if l.mono == 0 && l.wall == 0 {
					l.mono, l.wall = every, every
				}
				at = instant{mono: at.mono + l.mono, wall: at.wall.Add(l.wall)}
				gone, why := w.look(at)
				if gone != l.gone {
					t.Fatalf("look %d (%+v): gone %v, want %v", i+1, l, gone, l.gone)
				}
				if gone && !strings.Contains(why, "/h") {
					t.Errorf("look %d: why %q names no path", i+1, why)
				}
			}
		})
	}
}

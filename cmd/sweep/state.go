package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

// state is what one target remembers between ticks, in <State>/state.json.
type state struct {
	// Last is the newest sweep that finished; a tick sweeps when the branch is elsewhere.
	Last *result `json:"last,omitempty"`
	// Green is the newest commit swept green: the pull requests merged since it are the
	// ones a red sweep names.
	Green string `json:"green,omitempty"`
	// Red is set from a red sweep until the coordinator is told of the next green one.
	Red bool `json:"red,omitempty"`
	// Told is the commit whose sweep the coordinator was last told of.
	Told string `json:"told,omitempty"`
	// Coordinator is the one thread the sweep messages, made once.
	Coordinator *thread `json:"coordinator,omitempty"`
	// Release is the tip release of the newest commit swept green.
	Release *release `json:"release,omitempty"`
}

type result struct {
	SHA     string    `json:"sha"`
	Tree    string    `json:"tree"`
	Green   bool      `json:"green"`
	At      time.Time `json:"at"`
	Took    string    `json:"took"`
	Log     string    `json:"log"`
	Failing []string  `json:"failing,omitempty"`
	Issue   string    `json:"issue,omitempty"`
	// Merged are the pull requests merged since the last green sweep, as list items, and
	// Fixes how many of them were the coordinator's fixes.
	Merged []string `json:"merged,omitempty"`
	Fixes  int      `json:"fixes,omitempty"`
	Since  string   `json:"since,omitempty"` // the last green sweep they are counted from
}

type thread struct {
	ID   string `json:"id"`
	Link string `json:"link,omitempty"`
}

func (c *config) stateFile() string { return filepath.Join(c.State, "state.json") }

func loadState(c *config) (*state, error) {
	b, err := os.ReadFile(c.stateFile())
	if errors.Is(err, os.ErrNotExist) {
		return &state{}, nil
	}
	if err != nil {
		return nil, err
	}
	var s state
	if err := json.Unmarshal(b, &s); err != nil {
		return nil, fmt.Errorf("%s: %w", c.stateFile(), err)
	}
	return &s, nil
}

// save writes the state whole or not at all.
func (s *state) save(c *config) error {
	b, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	tmp := c.stateFile() + ".tmp"
	if err := os.WriteFile(tmp, append(b, '\n'), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, c.stateFile())
}

var errBusy = errors.New("busy")

// lock takes the target's lock without waiting: launchd starts a tick every two minutes,
// and a sweep takes longer. The kernel frees it when the process ends.
func lock(c *config) (*os.File, error) {
	if err := os.MkdirAll(c.State, 0o755); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(filepath.Join(c.State, "lock"), os.O_CREATE|os.O_RDWR, 0o644)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		_ = f.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) {
			return nil, errBusy
		}
		return nil, err
	}
	return f, nil
}

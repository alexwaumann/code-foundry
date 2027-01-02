package ember

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"syscall"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// The thread database, board, and private files cannot share a transaction.
// Write a durable intent from the resident's prepare callback before changing
// any of them. After that point complete the same reset, even after a restart.
const resetPending = "reset-pending.json"

type resetIntent struct {
	ID         string
	ThreadID   string
	Epoch      int
	At         time.Time
	Messages   int
	Transcript [sha256.Size]byte
}

func (s *Store) emptySeed() (board, projects, recent string) {
	board = RenderBoard(nil, nil, s.opts.Now(), s.opts.Location)
	projects = RenderProjects(s.projectSeeds()) + RenderSkills(s.opts.OrchestrateSkill)
	recent = RenderRecent(nil, RecentBudget(defaultMemory, board, projects), s.opts.Location)
	return
}

func (s *Store) resetSeed() thread.ReseedOptions {
	board, projects, recent := s.emptySeed()
	return reseedOptions(seedParts{system: SystemPrompt(rules, s.readFile(soulFile)), prefix: Prefix(defaultMemory, board, projects, recent)}, s.addDirs())
}

// digest is what a resumed reset compares the conversation with. It is the hash that earlier
// versions wrote of the chat they kept, so that a reset they left unfinished finishes too.
func (p resetIntent) digest(rows []chatMessage) ([sha256.Size]byte, error) {
	if len(rows) == 0 {
		return [sha256.Size]byte{}, nil
	}
	var b bytes.Buffer
	e := json.NewEncoder(&b)
	header := struct {
		ID       string `json:"id"`
		AtMs     int64  `json:"atMs"`
		Messages int    `json:"messages"`
	}{p.ID, p.At.UnixMilli(), len(rows)}
	if err := e.Encode(header); err != nil {
		return [sha256.Size]byte{}, err
	}
	for _, row := range rows {
		if err := e.Encode(row); err != nil {
			return [sha256.Size]byte{}, err
		}
	}
	return sha256.Sum256(b.Bytes()), nil
}

func (s *Store) prepareReset(p resetIntent, rows []chatMessage) error {
	dir := s.resetDir()
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	if err := os.MkdirAll(s.opts.Dir, 0700); err != nil {
		return err
	}
	for _, name := range []string{dir, filepath.Join(s.opts.Dir, seedDir), filepath.Join(s.opts.Dir, consolDir)} {
		info, err := os.Lstat(name)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		if !info.IsDir() {
			return fmt.Errorf("ember: expected a private directory at %s", name)
		}
	}
	var err error
	if p.Transcript, err = p.digest(rows); err != nil {
		return err
	}
	data, err := json.Marshal(p)
	if err != nil {
		return err
	}
	return writeAtomicFile(filepath.Join(dir, resetPending), data, true)
}

// Called during New before enabling Ember, loading requests or starting wakes.
// A different resident or a later conversation must never be erased by replay.
func (s *Store) resumeReset(ctx context.Context) error {
	dir := s.resetDir()
	data, err := os.ReadFile(filepath.Join(dir, resetPending))
	if errors.Is(err, os.ErrNotExist) || errors.Is(err, syscall.ENOTDIR) {
		return nil
	}
	if err != nil {
		return err
	}
	var p resetIntent
	if json.Unmarshal(data, &p) != nil || !resetID.MatchString(p.ID) || p.At.IsZero() || p.Messages < 0 {
		return errors.New("invalid pending reset")
	}
	res, ok := residentOf(s.opts.Threads.Snapshot())
	if res.ID != p.ThreadID {
		return errors.New("resident changed during reset")
	}
	if ok {
		items, err := s.opts.Threads.Items(ctx, res.ID)
		if err != nil {
			return err
		}
		switch {
		case res.Epoch == p.Epoch:
			rows := transcript(items.Items)
			digest, err := p.digest(rows)
			if err != nil {
				return err
			}
			if len(rows) != p.Messages || digest != p.Transcript {
				return errors.New("conversation changed during reset")
			}
			if err := s.opts.Threads.ResetResident(ctx, res.ID, items, s.resetSeed(), func() error { return nil }); err != nil {
				return err
			}
		case res.Epoch != max(1, p.Epoch)+1 || len(items.Items) > 0:
			return errors.New("unexpected conversation after reset")
		}
	}
	return s.finishReset(ctx, p)
}

func (s *Store) finishReset(ctx context.Context, p resetIntent) error {
	dir := s.opts.Dir
	if _, err := s.opts.DB.ExecContext(ctx, "DELETE FROM ember_tasks"); err != nil {
		return err
	}
	if err := s.invalidateMemoryCaches(MemoryEntry{}, corrections{}); err != nil {
		return err
	}
	// What forgets held for their undos goes too: those undos find the memory reset.
	if err := os.RemoveAll(filepath.Join(dir, heldDir)); err != nil {
		return err
	}
	for _, name := range []string{
		requestsFile, followUpFile, versionsFile, versionsFile + "-wal", versionsFile + "-shm", versionsFile + "-journal",
	} {
		if err := os.Remove(filepath.Join(dir, name)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	if err := s.writeMemory(defaultMemory, true); err != nil {
		return err
	}
	if err := s.writeSeed(s.emptySeed()); err != nil {
		return err
	}
	res, _ := residentOf(s.opts.Threads.Snapshot())
	st := persisted{ResetID: p.ID, Epoch: res.Epoch, EpochStartedAt: p.At}
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	if err := writeAtomicFile(filepath.Join(dir, stateFile), data, true); err != nil {
		return err
	}
	// The chats that earlier versions kept go with the rest, before the intent: until it is
	// gone, a restart finishes this reset, so it never leaves some of them.
	reset := s.resetDir()
	entries, err := os.ReadDir(reset)
	if err != nil {
		return err
	}
	for _, e := range entries {
		if e.Name() != resetPending {
			if err := os.RemoveAll(filepath.Join(reset, e.Name())); err != nil {
				return err
			}
		}
	}
	if err := os.Remove(filepath.Join(reset, resetPending)); err != nil {
		return err
	}
	// Empty now. Should it stay, the next reset uses it as it is.
	_ = os.Remove(reset)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.st = st
	s.tasks, s.versionFailed, s.timers, s.pictures = nil, nil, nil, nil
	s.book, s.bookErr = requestBook{}, nil
	s.requests, s.chat, s.linkedMessages = nil, nil, nil
	u := &s.followUps
	u.book, u.digest, u.err, u.unreadable = followUpBook{Version: 1}, [sha256.Size]byte{}, nil, false
	u.unavailableThrough = p.At
	s.memoryCorrections++
	if s.applied {
		s.publishLocked(s.opts.Threads.Snapshot())
	}
	return nil
}

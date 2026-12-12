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

func (p resetIntent) encode(rows []ArchiveMessage) ([]byte, error) {
	if len(rows) == 0 {
		return nil, nil
	}
	var b bytes.Buffer
	e := json.NewEncoder(&b)
	if err := e.Encode(Archive{p.ID, p.At.UnixMilli(), len(rows)}); err != nil {
		return nil, err
	}
	for _, row := range rows {
		if err := e.Encode(row); err != nil {
			return nil, err
		}
	}
	return b.Bytes(), nil
}

func (s *Store) prepareReset(p resetIntent, rows []ArchiveMessage) error {
	dir := s.chatsDir()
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
	pending := filepath.Join(dir, p.ID+".pending")
	if len(rows) > 0 {
		b, err := p.encode(rows)
		if err != nil {
			return err
		}
		p.Transcript = sha256.Sum256(b)
		if err := writeAtomicFile(pending, b, true); err != nil {
			return err
		}
	}
	data, err := json.Marshal(p)
	if err == nil {
		err = writeAtomicFile(filepath.Join(dir, resetPending), data, true)
	}
	if err != nil {
		_ = os.Remove(pending)
	}
	return err
}

// Called during New before enabling Ember, loading requests or starting wakes.
// A different resident or a later conversation must never be erased by replay.
func (s *Store) resumeReset(ctx context.Context) error {
	dir := s.chatsDir()
	data, err := os.ReadFile(filepath.Join(dir, resetPending))
	if errors.Is(err, os.ErrNotExist) || errors.Is(err, syscall.ENOTDIR) {
		return nil
	}
	if err != nil {
		return err
	}
	var p resetIntent
	if json.Unmarshal(data, &p) != nil || !archiveID.MatchString(p.ID) || p.At.IsZero() || p.Messages < 0 {
		return errors.New("invalid pending reset")
	}
	if p.Messages > 0 {
		b, err := os.ReadFile(filepath.Join(dir, p.ID+".pending"))
		if errors.Is(err, os.ErrNotExist) {
			b, err = os.ReadFile(filepath.Join(dir, p.ID+".jsonl"))
		}
		if err != nil || sha256.Sum256(b) != p.Transcript {
			return errors.New("previous chat is missing or incomplete")
		}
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
			data, err := p.encode(rows)
			if err != nil {
				return err
			}
			if len(rows) != p.Messages || p.Messages > 0 && sha256.Sum256(data) != p.Transcript {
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
	for _, name := range []string{
		requestsFile, followUpFile, versionsFile, versionsFile + "-wal", versionsFile + "-shm", versionsFile + "-journal",
	} {
		if err := os.Remove(filepath.Join(dir, name)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	if err := writeAtomicFile(filepath.Join(dir, memoryFile), []byte(defaultMemory), true); err != nil {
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
	chats := s.chatsDir()
	if p.Messages > 0 {
		path := filepath.Join(chats, p.ID+".jsonl")
		if _, err := os.Stat(path); errors.Is(err, os.ErrNotExist) {
			if err := os.Rename(filepath.Join(chats, p.ID+".pending"), path); err != nil {
				return err
			}
		} else if err != nil {
			return err
		}
	}
	if err := os.Remove(filepath.Join(chats, resetPending)); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.st = st
	s.tasks, s.versionFailed, s.timers = nil, nil, nil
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

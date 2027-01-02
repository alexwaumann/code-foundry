package ember

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// Forgetting a line of MEMORY.md takes it out, screens its words and its source chat item from
// the summaries to come (corrections), and clears the copies that consolidation made of it. Its
// undo (internal/store/undo) puts all of it back: the line as it was, with its id and date, where
// it was; and it takes out of the screening what this forget put in, and no more. The copies are
// held rather than deleted while the undo lives, and deleted once it ends unused (FinishForget).
//
// MEMORY.md is a file, so the undo is written pending before it (undo.RecordPending) and made
// live once the file is written (undo.Happened). A part has no word of the line in its id: its
// id is the row's, and the line is in its data, which the undo store erases once the undo ends.

// heldDir holds what forgets took from consolidation/, one folder to a forget, while their undos
// live. What a crash left there for a day goes at start.
const heldDir = "forgotten"

// heldFor is how long a folder of heldDir may stay: well past an undo's ten minutes.
const heldFor = 24 * time.Hour

// forgotten is a forget's part.
type forgotten struct {
	// Line is the row as MEMORY.md had it, its line ending with it.
	Line string `json:"line"`
	// After is the id of the row that it followed, "" for the first.
	After string `json:"after,omitempty"`
	// Hashes are what this forget added to the screening, by phrase length, and nothing that
	// was there before it.
	Hashes map[int][]string `json:"hashes,omitempty"`
	// Salt is the screening's, for the hashes to mean the same when put back.
	Salt string `json:"salt,omitempty"`
	// Held is the folder of heldDir with the consolidation files it took, "" for none.
	Held string `json:"held,omitempty"`
}

func parseForgotten(p undo.Part) (forgotten, error) {
	var f forgotten
	if err := json.Unmarshal(p.Data, &f); err != nil || f.Line == "" {
		return forgotten{}, errors.New("not the part of a forget")
	}
	return f, nil
}

// ForgetMemory removes one entry and returns it. The undo of ctx's call, if it records one, is
// written before MEMORY.md is (RestoreMemory puts it back).
func (s *Store) ForgetMemory(ctx context.Context, id string) (MemoryEntry, error) {
	if id == "" {
		return MemoryEntry{}, fmt.Errorf("%w: missing memory id", ErrInvalidArgument)
	}
	s.memMu.Lock()
	defer s.memMu.Unlock()
	doc, err := s.readMemoryLocked()
	if err != nil {
		return MemoryEntry{}, err
	}
	i := slices.IndexFunc(doc.rows, func(r memoryRow) bool { return r.ID == id })
	if i < 0 {
		return MemoryEntry{}, fmt.Errorf("%w: no Ember memory %s", ErrNotFound, id)
	}
	row := doc.rows[i]
	f := forgotten{Line: doc.raw[row.start:row.end]}
	if i > 0 {
		f.After = doc.rows[i-1].ID
	}
	before := doc.corrections.clone()
	doc.corrections.exclude(row.MemoryEntry)
	f.Salt, f.Hashes = doc.corrections.Salt, doc.corrections.added(before)
	var removed corrections
	removed.exclude(row.MemoryEntry)
	body := doc.raw[:row.start] + doc.raw[row.end:]
	if err := os.MkdirAll(s.opts.Dir, 0o700); err != nil {
		return MemoryEntry{}, fmt.Errorf("ember: make its home: %w", err)
	}

	// A call that records an undo holds the copies: its parts are far under undo.MaxParts, so
	// the record is written whenever there is a recorder.
	held := undo.From(ctx) != nil
	if held {
		f.Held = strings.ToLower(rand.Text())
	}
	part, err := memoryPart(row.ID, f)
	if err != nil {
		return MemoryEntry{}, err
	}
	if err := undo.RecordPending(ctx, part); err != nil {
		return MemoryEntry{}, err
	}
	hold := ""
	if held {
		hold = s.heldPath(f.Held)
	}
	moved, err := s.clearMemoryCaches(row.MemoryEntry, removed, hold)
	if err == nil {
		err = s.writeMemory(doc.corrections.encode(body), false)
	}
	if err != nil {
		s.putBackHeld(hold, moved)
		undo.Happened(ctx) // nothing happened
		return MemoryEntry{}, err
	}
	undo.Happened(ctx, part)
	s.memoryCorrections++
	return row.MemoryEntry, nil
}

func memoryPart(id string, f forgotten) (undo.Part, error) {
	data, err := json.Marshal(f)
	if err != nil {
		return undo.Part{}, fmt.Errorf("ember: the undo of a forget: %w", err)
	}
	return undo.Part{ID: id, Data: data}, nil
}

// ForgottenEntry is the entry whose line a forget's part holds, as its way back names it
// (ember.memory.add). A line of the notes reads here as historical: its section is not in it.
func ForgottenEntry(p undo.Part) (MemoryEntry, error) {
	f, err := parseForgotten(p)
	if err != nil {
		return MemoryEntry{}, err
	}
	line := f.Line
	if !strings.HasSuffix(line, "\n") {
		line += "\n"
	}
	doc, err := parseMemory(line)
	if err != nil || len(doc.rows) != 1 {
		return MemoryEntry{}, errors.New("not the part of a forget")
	}
	return doc.rows[0].MemoryEntry, nil
}

// ForgetStands is how the line of a forget's part stands now: as the forget left it while no row
// has its id and all that it added to the screening is still there. The reason names no word of
// the line.
func (s *Store) ForgetStands(p undo.Part) (undo.Where, string) {
	f, err := parseForgotten(p)
	if err != nil {
		return undo.Moved, err.Error()
	}
	s.memMu.Lock()
	defer s.memMu.Unlock()
	doc, err := s.readMemoryLocked()
	if err != nil {
		return undo.Moved, unreadable
	}
	return forgetStands(doc, p.ID, f)
}

// unreadable is why a forget's undo cannot go on while MEMORY.md does not read.
const unreadable = "Ember's memory does not read now"

func forgetStands(doc memoryDoc, id string, f forgotten) (undo.Where, string) {
	if i := slices.IndexFunc(doc.rows, func(r memoryRow) bool { return r.ID == id }); i >= 0 {
		row := doc.rows[i]
		if strings.TrimRight(doc.raw[row.start:row.end], "\r\n") == strings.TrimRight(f.Line, "\r\n") {
			return undo.AsBefore, "the memory is back already"
		}
		return undo.Moved, "a memory with its id is there again, changed"
	}
	if !doc.corrections.has(f.Salt, f.Hashes) {
		return undo.Moved, "what Ember screens from its summaries changed since, or its memory was reset"
	}
	return undo.AsLeft, ""
}

// RestoreMemory puts back the line of a forget's part, where it was, and takes out of the
// screening what that forget added; only while it stands as the forget left it, else
// undo.ErrMoved. The copies it held go back to consolidation/.
func (s *Store) RestoreMemory(p undo.Part) (MemoryEntry, error) {
	f, err := parseForgotten(p)
	if err != nil {
		return MemoryEntry{}, fmt.Errorf("%w: %w", ErrInvalidArgument, err)
	}
	s.memMu.Lock()
	defer s.memMu.Unlock()
	doc, err := s.readMemoryLocked()
	if err != nil {
		return MemoryEntry{}, fmt.Errorf("%w: %s", undo.ErrMoved, unreadable)
	}
	if w, why := forgetStands(doc, p.ID, f); w != undo.AsLeft {
		return MemoryEntry{}, fmt.Errorf("%w: %s", undo.ErrMoved, why)
	}
	line := f.Line
	if !strings.HasSuffix(line, "\n") {
		line += "\n"
	}
	var body string
	switch i := slices.IndexFunc(doc.rows, func(r memoryRow) bool { return r.ID == f.After }); {
	case f.After == "" && len(doc.rows) > 0:
		body = doc.raw[:doc.rows[0].start] + line + doc.raw[doc.rows[0].start:]
	case i >= 0:
		at := doc.rows[i].end
		head := doc.raw[:at]
		if !strings.HasSuffix(head, "\n") {
			head += "\n"
		}
		body = head + line + doc.raw[at:]
	default: // its neighbour went meanwhile: with the notes
		base := doc.raw
		if base == "" {
			base = defaultMemory
		}
		body = AddNote(base, strings.TrimRight(line, "\r\n"))
	}
	updated, err := parseMemory(body)
	if err != nil {
		return MemoryEntry{}, err
	}
	if _, _, prompt := updated.split(); len(prompt) > maxSaved {
		return MemoryEntry{}, fmt.Errorf("%w: saved Ember memory is full (32 KiB)", ErrFailedPrecondition)
	}
	i := slices.IndexFunc(updated.rows, func(r memoryRow) bool { return r.ID == p.ID })
	if i < 0 {
		return MemoryEntry{}, fmt.Errorf("%w: the memory did not come back as it was", undo.ErrMoved)
	}
	doc.corrections.remove(f.Hashes)
	if err := s.writeMemory(doc.corrections.encode(body), false); err != nil {
		return MemoryEntry{}, err
	}
	s.memoryCorrections++
	if f.Held != "" {
		s.putBackHeld(s.heldPath(f.Held), nil)
	}
	return updated.rows[i].MemoryEntry, nil
}

// FinishForget deletes the copies that a forget held, once its undo ended without putting the
// line back. It may run twice. It also deletes what other forgets held past heldFor: one whose
// line changed since is not finished (only what stands as left is), and keeps its copies until
// then.
func (s *Store) FinishForget(p undo.Part) {
	s.pruneHeld()
	f, err := parseForgotten(p)
	if err != nil || f.Held == "" {
		return
	}
	if err := os.RemoveAll(s.heldPath(f.Held)); err != nil {
		s.log.Warn("ember: delete what a forget held", "err", err)
	}
}

func (s *Store) heldPath(name string) string {
	return filepath.Join(s.opts.Dir, heldDir, filepath.Base(name))
}

// putBackHeld moves the consolidation files in hold back to consolidation/ and removes hold:
// moved names them, nil for all of them.
func (s *Store) putBackHeld(hold string, moved []string) {
	if hold == "" {
		return
	}
	if moved == nil {
		entries, _ := os.ReadDir(hold)
		for _, e := range entries {
			moved = append(moved, e.Name())
		}
	}
	dir := filepath.Join(s.opts.Dir, consolDir)
	for _, name := range moved {
		if err := os.Rename(filepath.Join(hold, name), filepath.Join(dir, name)); err != nil && !errors.Is(err, os.ErrNotExist) {
			s.log.Warn("ember: put back a consolidation file", "err", err)
		}
	}
	if err := os.RemoveAll(hold); err != nil {
		s.log.Warn("ember: remove what a forget held", "err", err)
	}
}

// pruneHeld deletes the folders of heldDir that no undo can still want: a crash between holding
// them and writing MEMORY.md leaves one that nothing finishes.
func (s *Store) pruneHeld() {
	dir := filepath.Join(s.opts.Dir, heldDir)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		info, err := e.Info()
		if err == nil && s.opts.Now().Sub(info.ModTime()) > heldFor {
			_ = os.RemoveAll(filepath.Join(dir, e.Name()))
		}
	}
}

// clone is c with maps of its own.
func (c corrections) clone() corrections {
	out := corrections{Salt: c.Salt}
	if c.Hashes != nil {
		out.Hashes = make(map[int]map[string]bool, len(c.Hashes))
		for n, hashes := range c.Hashes {
			out.Hashes[n] = make(map[string]bool, len(hashes))
			for h := range hashes {
				out.Hashes[n][h] = true
			}
		}
	}
	return out
}

// added is what c has that before had not.
func (c corrections) added(before corrections) map[int][]string {
	out := make(map[int][]string)
	for n, hashes := range c.Hashes {
		for h := range hashes {
			if !before.Hashes[n][h] {
				out[n] = append(out[n], h)
			}
		}
		slices.Sort(out[n])
	}
	return out
}

// has reports whether c, of salt, has all of hashes.
func (c corrections) has(salt string, hashes map[int][]string) bool {
	if len(hashes) == 0 {
		return true
	}
	if c.Salt != salt {
		return false
	}
	for n, list := range hashes {
		for _, h := range list {
			if !c.Hashes[n][h] {
				return false
			}
		}
	}
	return true
}

// remove takes hashes out of c. Once none is left, the screening is no more.
func (c *corrections) remove(hashes map[int][]string) {
	for n, list := range hashes {
		for _, h := range list {
			delete(c.Hashes[n], h)
		}
		if len(c.Hashes[n]) == 0 {
			delete(c.Hashes, n)
		}
	}
	if len(c.Hashes) == 0 {
		*c = corrections{}
	}
}

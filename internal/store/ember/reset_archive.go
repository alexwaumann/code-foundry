package ember

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

type Archive struct {
	ID       string `json:"id"`
	AtMs     int64  `json:"atMs"`
	Messages int    `json:"messages"`
}

type ArchiveMessage struct {
	AtMs int64  `json:"atMs"`
	User bool   `json:"user"`
	Text string `json:"text"`
}

type ArchivePage struct {
	Messages   []ArchiveMessage `json:"messages"`
	NextOffset *int             `json:"nextOffset"`
}

// Previous chats are siblings of the resident's working directory, outside
// its seed, memory, consolidation, request, search and recall inputs.
func (s *Store) chatsDir() string { return filepath.Clean(s.opts.Dir) + "-chats" }

var archiveID = regexp.MustCompile("^[A-Z2-7]{26}$")

func transcript(items []thread.Item) []ArchiveMessage {
	// Use what the user saw in the composer instead of the expanded
	// prompt. Preserve attachment-only turns by name, never by staging path.
	items = slices.Clone(items)
	for i := range items {
		it := &items[i]
		if it.Kind != thread.KindUserMessage {
			continue
		}
		it.Text = cmp.Or(it.ComposerText, it.Text)
		for _, path := range it.Attachments {
			if it.Text != "" {
				it.Text += "\n"
			}
			it.Text += "[Attachment: " + filepath.Base(path) + "]"
		}
	}
	visible := visibleMessages(items, time.Time{})
	rows := make([]ArchiveMessage, 0, len(visible))
	for _, m := range visible {
		rows = append(rows, ArchiveMessage{AtMs: m.At.UnixMilli(), User: m.User, Text: m.Text})
	}
	return rows
}

// Each file starts with a small JSON header followed by one JSON value
// per message. Listing never has to read the body of an old conversation.
func (s *Store) readArchive(id string, offset int) (Archive, ArchivePage, error) {
	var a Archive
	var p ArchivePage
	if !archiveID.MatchString(id) {
		return a, p, fmt.Errorf("%w: invalid archive id", ErrInvalidArgument)
	}
	f, err := os.OpenInRoot(s.chatsDir(), id+".jsonl")
	if err != nil {
		return a, p, err
	}
	defer f.Close()
	d := json.NewDecoder(f)
	if err = d.Decode(&a); err != nil || a.ID != id || a.Messages < 1 {
		return a, p, errors.New("ember: invalid previous chat")
	}
	if offset < 0 {
		return a, p, nil
	}
	if offset >= a.Messages {
		return a, p, fmt.Errorf("%w: invalid chat offset", ErrInvalidArgument)
	}
	end := offset + min(50, a.Messages-offset)
	for i := 0; i < end; i++ {
		var m ArchiveMessage
		if err := d.Decode(&m); err != nil {
			return a, p, err
		}
		if i >= offset {
			p.Messages = append(p.Messages, m)
		}
	}
	if end < a.Messages {
		p.NextOffset = &end
	}
	return a, p, nil
}

func (s *Store) ListArchives() ([]Archive, error) {
	out := []Archive{}
	entries, err := os.ReadDir(s.chatsDir())
	if errors.Is(err, os.ErrNotExist) {
		return out, nil
	}
	if err != nil {
		return nil, err
	}
	for _, e := range entries {
		id, ok := strings.CutSuffix(e.Name(), ".jsonl")
		if !ok || !e.Type().IsRegular() || !archiveID.MatchString(id) {
			continue
		}
		a, _, err := s.readArchive(id, -1)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	slices.SortFunc(out, func(a, b Archive) int { return cmp.Compare(b.AtMs, a.AtMs) })
	return out, nil
}

func (s *Store) ReadArchive(id string, offset int) (ArchivePage, error) {
	if offset < 0 {
		return ArchivePage{}, fmt.Errorf("%w: invalid chat offset", ErrInvalidArgument)
	}
	_, page, err := s.readArchive(id, offset)
	return page, err
}

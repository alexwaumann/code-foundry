package ember

import (
	"cmp"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// chatMessage is a message of the chat that a reset deletes, as the user saw it. A reset counts
// them for its review, and a resumed reset compares them with the ones it was asked to delete.
type chatMessage struct {
	AtMs int64  `json:"atMs"`
	User bool   `json:"user"`
	Text string `json:"text"`
}

// resetDir is the reset's folder beside Ember's private one, outside its seed, memory,
// consolidation, request, search and recall inputs. It holds a reset's intent while the reset
// runs. Earlier versions also kept the chat there at each reset ("<id>.jsonl", hence the
// folder's name); an update leaves those, and the next reset deletes them with the rest.
func (s *Store) resetDir() string { return filepath.Clean(s.opts.Dir) + "-chats" }

var resetID = regexp.MustCompile("^[A-Z2-7]{26}$")

func transcript(items []thread.Item) []chatMessage {
	// Use what the user saw in the composer instead of the expanded
	// prompt. Name an attachment-only turn's files, never their staging path.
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
	rows := make([]chatMessage, 0, len(visible))
	for _, m := range visible {
		rows = append(rows, chatMessage{AtMs: m.At.UnixMilli(), User: m.User, Text: m.Text})
	}
	return rows
}

// earlierChats counts the chats that earlier versions kept at a reset. The review names them,
// because the next reset deletes them.
func (s *Store) earlierChats() (int, error) {
	entries, err := os.ReadDir(s.resetDir())
	// A file in the folder's place holds no chat; the reset refuses it.
	if errors.Is(err, os.ErrNotExist) || errors.Is(err, syscall.ENOTDIR) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	n := 0
	for _, e := range entries {
		if id, ok := strings.CutSuffix(e.Name(), ".jsonl"); ok && e.Type().IsRegular() && resetID.MatchString(id) {
			n++
		}
	}
	return n, nil
}

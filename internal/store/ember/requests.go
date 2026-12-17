package ember

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/publicvalue"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// Request is the board's summary. The id is the original resident user item's
// stable id. Only explicitly grouped work appears here. TaskIDs names roots,
// so existing and future pieces travel with their parent.
type Request struct {
	ID      string   `json:"id"`
	Title   string   `json:"title"`
	ItemID  string   `json:"itemId"`
	TaskIDs []string `json:"taskIds"`
	// The private CLI already returns the messages in request show. The board
	// only needs references so it can join plain decisions to the existing chat.
	FollowupIDs []string  `json:"-"`
	DecisionIDs []string  `json:"-"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

// RequestMessage is a delivered user item, including ungrouped chat. Text
// and attachments stay in thread_items. Only private commands read this view.
type RequestMessage struct {
	ItemID      string    `json:"itemId"`
	At          time.Time `json:"at"`
	Text        string    `json:"text"`
	Attachments []string  `json:"attachments,omitempty"`
	RequestID   string    `json:"requestId,omitempty"`
	TaskID      string    `json:"taskId,omitempty"`
	Kind        string    `json:"kind,omitempty"`
}

type RequestHistory struct {
	Board    *Snapshot
	Messages []RequestMessage // oldest first
}

// requestBook is private to Ember. It contains only the user's explicit
// groupings, keyed by the original item id. No copy of the chat, workers,
// reports or outcomes. UI markers are already durable in the chat itself.
type requestBook map[string]requestRecord

type requestRecord struct {
	Title     string            `json:"title"`
	Tasks     []string          `json:"tasks,omitempty"`
	Items     map[string]string `json:"items,omitempty"` // item id -> followup or decision
	UpdatedAt time.Time         `json:"updatedAt"`
}

const requestsFile = "requests.json"

func readRequests(dir string, tasks []Task) (requestBook, error) {
	data, err := os.ReadFile(filepath.Join(dir, requestsFile))
	if errors.Is(err, os.ErrNotExist) {
		return requestBook{}, nil
	}
	var book requestBook
	if err == nil {
		err = json.Unmarshal(data, &book)
	}
	if err != nil {
		return nil, fmt.Errorf("ember: read requests: %w", err)
	}
	if book == nil {
		return nil, errors.New("ember: invalid request file")
	}
	roots := make(map[string]bool)
	for _, t := range tasks {
		if t.ParentID == "" {
			roots[t.ID] = true
		}
	}
	for id, r := range book {
		// An interrupted AddTask can leave a reservation without a row.
		r.Tasks = slices.DeleteFunc(r.Tasks, func(id string) bool { return !roots[id] })
		book[id] = r
	}
	return book, nil
}

func (s *Store) writeRequestsLocked(book requestBook) error {
	data, err := json.MarshalIndent(book, "", "  ")
	if err != nil {
		return fmt.Errorf("ember: encode requests: %w", err)
	}
	return writeAtomic(filepath.Join(s.opts.Dir, requestsFile), append(data, '\n'))
}

func deliveredUser(it thread.Item) bool {
	return it.Kind == thread.KindUserMessage && it.Origin == thread.OriginUser && it.SentBy == "" &&
		it.ParentToolUseID == "" && !it.Cancelled && !it.Streaming && !it.Unsent && !it.Queued &&
		it.ID != "" && (strings.TrimSpace(it.Text) != "" || len(it.Attachments) != 0)
}

// Only the exact first line of a real message can direct a follow-up.
// A quotation in the body, a wake, and a worker's reply have no effect.
func marker(text string) (kind, id string) {
	line, body, ok := strings.Cut(text, "\n")
	if !ok || strings.TrimSpace(body) == "" {
		return "", ""
	}
	kind, id, ok = strings.Cut(strings.TrimSuffix(line, "\r"), " [")
	if !ok || !strings.HasSuffix(id, "]") {
		return "", ""
	}
	switch kind {
	case "Continue request", "Review request", "Review task":
		return kind, strings.TrimSuffix(id, "]")
	}
	return "", ""
}

// projectRequests joins the private links with the resident's delivered
// messages, in chat order. Only a previously seen origin can receive a marker.
func projectRequests(book requestBook, tasks []Task, chat []RequestMessage) ([]Request, []RequestMessage) {
	byTask, byItem := map[string]string{}, map[string]string{}
	for id, r := range book {
		for _, task := range r.Tasks {
			byTask[task] = id
		}
		for item := range r.Items {
			byItem[item] = id
		}
	}
	roots := make(map[string]string, len(tasks))
	for _, t := range tasks {
		roots[t.ID] = cmp.Or(t.ParentID, t.ID)
	}
	var requests []Request
	seen := map[string]int{}
	messages := slices.Clone(chat)
	for i := range messages {
		m := &messages[i]
		if r, ok := book[m.ItemID]; ok {
			seen[m.ItemID] = len(requests)
			m.Kind, m.RequestID = "origin", m.ItemID
			requests = append(requests, Request{ID: m.ItemID, ItemID: m.ItemID, Title: r.Title, TaskIDs: append([]string{}, r.Tasks...),
				CreatedAt: m.At, UpdatedAt: latest(m.At, r.UpdatedAt)})
			continue
		}
		id := byItem[m.ItemID]
		kind := book[id].Items[m.ItemID]
		switch k, target := marker(m.Text); k {
		case "Continue request":
			id, kind = target, "followup"
		case "Review request":
			id, kind = target, "decision"
		case "Review task":
			if root, ok := roots[target]; ok {
				m.TaskID, m.Kind = target, "decision"
				id, kind = byTask[root], "decision"
			}
		}
		if j, ok := seen[id]; ok {
			m.RequestID, m.Kind = id, publicvalue.Word(kind) // the book says followup
			if kind == "decision" {
				requests[j].DecisionIDs = append(requests[j].DecisionIDs, m.ItemID)
			} else {
				requests[j].FollowupIDs = append(requests[j].FollowupIDs, m.ItemID)
			}
			requests[j].UpdatedAt = latest(requests[j].UpdatedAt, m.At)
		}
	}
	return requests, messages
}

func latest(a, b time.Time) time.Time {
	if b.After(a) {
		return b
	}
	return a
}

// Fold live work into the last touch without rewriting the private file for
// every report or progress event.
func boardRequests(requests []Request, tasks []Task) []Request {
	if len(requests) == 0 {
		return nil
	}
	out := slices.Clone(requests)
	owners := map[string]int{}
	for i, r := range out {
		for _, id := range r.TaskIDs {
			owners[id] = i
		}
	}
	for _, t := range tasks {
		if i, ok := owners[cmp.Or(t.ParentID, t.ID)]; ok {
			at := latest(out[i].UpdatedAt, t.UpdatedAt)
			if w := t.Thread; w != nil {
				at = latest(at, latest(w.Report.At, w.LastActivityAt))
			}
			out[i].UpdatedAt = at
		}
	}
	slices.SortFunc(out, func(a, b Request) int {
		return cmp.Or(b.UpdatedAt.Compare(a.UpdatedAt), b.CreatedAt.Compare(a.CreatedAt), strings.Compare(a.ID, b.ID))
	})
	return out
}

// RequestHistory reads through to the resident so a CLI call in the very
// turn that delivered a message never races the bus. No thread-store call
// that takes its locks runs under s.mu (workerDefaults takes s.mu).
func (s *Store) RequestHistory(ctx context.Context) (RequestHistory, error) {
	h, _, err := s.requestHistory(ctx)
	return h, err
}

func (s *Store) requestHistory(ctx context.Context) (RequestHistory, []thread.Item, error) {
	s.historyMu.Lock()
	defer s.historyMu.Unlock()
	var chat []RequestMessage
	var items []thread.Item
	if t, ok := residentOf(s.opts.Threads.Snapshot()); ok {
		snap, err := s.opts.Threads.Items(ctx, t.ID)
		if err != nil {
			return RequestHistory{}, nil, fmt.Errorf("ember: read request messages: %w", err)
		}
		items = snap.Items
		for _, it := range items {
			if deliveredUser(it) {
				chat = append(chat, RequestMessage{ItemID: it.ID, At: it.CreatedAt, Text: it.Text, Attachments: it.Attachments})
			}
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.bookErr != nil {
		return RequestHistory{}, nil, s.bookErr
	}
	s.chat = chat
	s.reindexLocked()
	return RequestHistory{Board: s.Snapshot(), Messages: s.linkedMessages}, items, nil
}

func (s *Store) reindexLocked() {
	s.requests, s.linkedMessages = projectRequests(s.book, s.tasks, s.chat)
	s.publishLocked(s.opts.Threads.Snapshot())
}

// RequestChange either names an origin and title (new request) or links one
// more task group or delivered message to an existing request.
type RequestChange struct {
	ID, Title, TaskID, ItemID string
	Decision                  bool
}

func (s *Store) RecordRequest(ctx context.Context, c RequestChange) (Request, error) {
	if _, err := s.RequestHistory(ctx); err != nil {
		return Request{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.resetting.Load() {
		return Request{}, errResetting
	}
	origin := slices.IndexFunc(s.linkedMessages, func(m RequestMessage) bool { return m.ItemID == c.ID })
	if origin < 0 {
		return Request{}, fmt.Errorf("%w: no delivered user message %s", ErrNotFound, c.ID)
	}
	r, exists := s.book[c.ID]
	switch {
	case c.Title != "":
		title, err := cleanTitle(c.Title)
		if err != nil {
			return Request{}, err
		}
		if k, _ := marker(s.linkedMessages[origin].Text); k != "" || !exists && s.linkedMessages[origin].RequestID != "" {
			return Request{}, fmt.Errorf("%w: a follow-up cannot start another request", ErrFailedPrecondition)
		}
		if exists && r.Title != title {
			return Request{}, fmt.Errorf("%w: message %s already starts %q", ErrFailedPrecondition, c.ID, r.Title)
		}
		r.Title = title
	case !exists:
		return Request{}, fmt.Errorf("%w: no request %s", ErrNotFound, c.ID)
	case (c.TaskID == "") == (c.ItemID == "") || c.Decision && c.ItemID == "":
		return Request{}, fmt.Errorf("%w: give one --task or --item (only --item takes --decision)", ErrInvalidArgument)
	case c.TaskID != "":
		t, ok := s.taskLocked(c.TaskID)
		if !ok {
			return Request{}, fmt.Errorf("%w: no task %s", ErrNotFound, c.TaskID)
		}
		root := cmp.Or(t.ParentID, t.ID)
		for id, other := range s.book {
			if id != c.ID && slices.Contains(other.Tasks, root) {
				return Request{}, fmt.Errorf("%w: task %s belongs to request %s", ErrFailedPrecondition, root, id)
			}
		}
		if !slices.Contains(r.Tasks, root) {
			r.Tasks = append(slices.Clone(r.Tasks), root)
		}
	default:
		i := slices.IndexFunc(s.linkedMessages, func(m RequestMessage) bool { return m.ItemID == c.ItemID })
		if i < 0 {
			return Request{}, fmt.Errorf("%w: no delivered user message %s", ErrNotFound, c.ItemID)
		}
		m := s.linkedMessages[i]
		if i <= origin || m.RequestID != "" && m.RequestID != c.ID {
			return Request{}, fmt.Errorf("%w: use a later message that belongs to no other request", ErrFailedPrecondition)
		}
		if k, _ := marker(m.Text); k != "" {
			if m.RequestID != c.ID {
				return Request{}, fmt.Errorf("%w: the message addresses another or unknown request", ErrFailedPrecondition)
			}
			return s.requestLocked(c.ID)
		}
		r.Items = maps.Clone(r.Items)
		if r.Items == nil {
			r.Items = make(map[string]string)
		}
		r.Items[m.ItemID] = "followup"
		if c.Decision || m.Kind == "decision" {
			r.Items[m.ItemID] = "decision"
		}
	}
	if prev := s.book[c.ID]; prev.Title != r.Title || !slices.Equal(prev.Tasks, r.Tasks) || !maps.Equal(prev.Items, r.Items) {
		r.UpdatedAt = s.opts.Now()
		book := maps.Clone(s.book)
		book[c.ID] = r
		if err := s.writeRequestsLocked(book); err != nil {
			return Request{}, err
		}
		s.book = book
		s.reindexLocked()
	}
	return s.requestLocked(c.ID)
}

func (s *Store) requestLocked(id string) (Request, error) {
	for _, r := range s.Snapshot().Requests {
		if r.ID == id {
			return r, nil
		}
	}
	return Request{}, fmt.Errorf("%w: no request %s", ErrNotFound, id)
}

// Delivery of a marked steer (including QUEUED becoming READ) changes
// WatchBoard even when no task or worker changed. Ignore token deltas.
func (s *Store) requestEvent(event thread.ThreadEvent) bool {
	if event.Thread() != s.Snapshot().Status.ThreadID {
		return false
	}
	var it thread.Item
	switch e := event.(type) {
	case thread.ItemAppended:
		it = e.Item
	case thread.ItemUpdated:
		it = e.Item
	case thread.ItemsReset:
		return true
	default:
		return false
	}
	if it.Kind != thread.KindUserMessage {
		return false
	}
	kind, _ := marker(it.Text)
	return kind != ""
}

func (s *Store) refreshRequests(ctx context.Context) {
	s.mu.Lock()
	hasRequests := len(s.book) > 0
	s.mu.Unlock()
	if hasRequests {
		if _, err := s.RequestHistory(ctx); err != nil && ctx.Err() == nil {
			s.log.Warn("ember: refresh requests", "err", err)
		}
	}
}

// Persist a new root's link before its row. A crash between writes leaves
// only an unused id, discarded on load. No committed task loses its link.
func (s *Store) reserveRequestLocked(t Task, id string) (requestBook, error) {
	if id == "" {
		return nil, nil
	}
	if err := s.checkRequestLocked(id, t.ParentID); err != nil {
		return nil, err
	}
	if t.ParentID != "" {
		return nil, nil // inherited
	}
	book := maps.Clone(s.book)
	r := book[id]
	r.Tasks = append(slices.Clone(r.Tasks), t.ID)
	book[id] = r
	if err := s.writeRequestsLocked(book); err != nil {
		return nil, err
	}
	return book, nil
}

func (s *Store) checkRequestLocked(id, parent string) error {
	if id == "" {
		return nil
	}
	if s.bookErr != nil {
		return s.bookErr
	}
	r, err := s.requestLocked(id)
	if err != nil {
		return err
	}
	if parent != "" && !slices.Contains(r.TaskIDs, parent) {
		return fmt.Errorf("%w: link the parent to this request first with ember request link %s --task %s", ErrFailedPrecondition, id, parent)
	}
	return nil
}

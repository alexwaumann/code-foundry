package ember

import (
	"slices"
	"time"

	"github.com/alexwaumann/code-foundry/internal/publicvalue"
)

// FollowUp is a one-shot commitment in the resident chat. Revision is the
// receipt for each transition, including a request for a user decision.
type FollowUp struct {
	ID          string          `json:"id"`
	RequestID   string          `json:"requestId"`
	Title       string          `json:"title"`
	Project     string          `json:"project"`
	Instruction string          `json:"instruction"`
	At          time.Time       `json:"at"`
	State       string          `json:"state"` // scheduled, running, needs, missed, delivered, canceled
	Revision    int             `json:"revision"`
	Outcome     string          `json:"outcome"`
	Question    string          `json:"question"`
	Choices     []string        `json:"choices,omitempty"`
	CreatedAt   time.Time       `json:"createdAt"`
	UpdatedAt   time.Time       `json:"updatedAt"`
	Events      []FollowUpEvent `json:"events"`
}

// Public is f with the contract's words for its state and its events (attention, cancelled),
// for what leaves the app. The book keeps its own (needs, canceled).
func (f FollowUp) Public() FollowUp {
	f.State = publicvalue.Word(f.State)
	f.Events = slices.Clone(f.Events)
	for i := range f.Events {
		f.Events[i].Kind = publicvalue.Word(f.Events[i].Kind)
	}
	return f
}

type FollowUpEvent struct {
	At     time.Time `json:"at"`
	Kind   string    `json:"kind"`
	Text   string    `json:"text"`
	ItemID string    `json:"itemId,omitempty"`
}

// FollowUpProposal is a set of changes presented to the user as one decision.
// ItemID identifies the delivered instruction in the resident conversation.
type FollowUpProposal struct {
	ID        string           `json:"id"`
	ItemID    string           `json:"itemId"`
	CreatedAt time.Time        `json:"createdAt"`
	Changes   []FollowUpChange `json:"changes"`
}

type FollowUpChange struct {
	Action      string    `json:"action"` // create, move, cancel
	ID          string    `json:"id,omitempty"`
	Revision    int       `json:"revision,omitempty"`
	RequestID   string    `json:"requestId,omitempty"`
	Title       string    `json:"title,omitempty"`
	Project     string    `json:"project,omitempty"`
	Instruction string    `json:"instruction,omitempty"`
	At          time.Time `json:"at"`
	PreviousAt  time.Time `json:"previousAt"`
}

type FollowUpAction struct {
	ID       string
	Revision int
	Action   string // move, cancel, run, answer, deliver, ask
	At       time.Time
	Text     string
	Choices  []string
}

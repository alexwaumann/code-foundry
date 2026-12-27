package command

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"time"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// What only the user may do to a follow-up: decide on a proposal, move, cancel, run one or
// answer it. The rest of ember.followup.* is Ember's own (ForEmber), and ember.followup.act's
// deliver and ask are Ember's alone, since they speak for a running follow-up.
var errFollowUpUsers = connect.NewError(connect.CodePermissionDenied, errors.New("only the user decides on follow-ups, in Ember or in a terminal of theirs"))

// The decisions of ember.followup.answer, as request.answer has them.
const (
	followUpApprove = "allow"
	followUpReject  = "deny"
)

func registerEmberFollowUps(r *Registry, d EmberDeps) error {
	return r.RegisterAll(
		emberFollowUpList(r, d),
		Command{
			Name: "ember.followup.propose", Title: "Ember: Propose Follow-ups", Category: emberCategory, JSON: reflect.TypeFor[pageapi.EmberFollowUpProposal](),
			Description: "Stage one private batch for review. Nothing changes until the user approves this exact proposal in Ember or with ember followup answer.",
			NoPalette:   true, NoKeybinding: true, NoIndex: true, Internal: ForEmber,
			Args: []ArgSpec{
				{Name: "item", Type: String, Required: true, Description: "Exact delivered scheduling message id from ember request messages"},
				{Name: "changes", Type: String, Required: true, FileOrStdin: true,
					Description: "JSON array of changes. Each needs action and its fields. create needs requestId, title, instruction, at and optionally project. move needs id, revision, at. cancel needs id, revision. Use exact ids, integer revisions and RFC 3339 times with offsets" + FileInput},
			},
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				if !exactFollowUpID(a.String("item")) {
					return Result{}, InvalidArg("item", "give the exact delivered item id from ember request messages")
				}
				changes, err := parseFollowUpChanges(a.String("changes"))
				if err != nil {
					return Result{}, err
				}
				p, err := d.Ember.ProposeFollowUps(ctx, a.String("item"), changes)
				if err != nil {
					return Result{}, emberErr("changes", err)
				}
				out := publicrecord.EmberFollowUpProposal(p, time.Local)
				return Result{Message: formatFollowUpProposal(out), JSON: out}, nil
			},
		},
		Command{
			// The queue of requests (internal/store/request) is to answer these too, as request.answer;
			// until it does, the decision is the user's alone here.
			// Approves or rejects a proposal.
			AnswersForUser: true,
			Name:           "ember.followup.answer", Title: "Ember: Answer Follow-up Proposal", Category: emberCategory, JSON: reflect.TypeFor[EmberFollowUpDecision](),
			Description: "Approve (allow) or reject (deny) the entire pending proposal you reviewed. Only the user can decide.",
			NoPalette:   true, NoKeybinding: true, NoIndex: true, Internal: ForUser,
			Args: []ArgSpec{
				{Name: "id", Type: String, Positional: true, Required: true, Description: "Exact proposal id from ember followup list"},
				{Name: "decision", Type: Enum, Enum: []string{followUpApprove, followUpReject}, Required: true, Positional: true,
					Description: "allow applies the whole proposal, deny rejects it"},
			},
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				id, approve := a.String("id"), a.String("decision") == followUpApprove
				if !exactFollowUpID(id) {
					return Result{}, InvalidArg("id", "give the exact proposal id from ember followup list")
				}
				if err := d.Ember.DecideFollowUps(ctx, id, approve); err != nil {
					return Result{}, emberErr("id", err)
				}
				decision := "Rejected"
				if approve {
					decision = "Approved"
				}
				return Result{Message: decision + " follow-up proposal " + id, JSON: EmberFollowUpDecision{ID: id, Approved: approve}}, nil
			},
		},
		Command{
			Name: "ember.followup.act", Title: "Ember: Update Follow-up", Category: emberCategory, JSON: reflect.TypeFor[pageapi.EmberFollowUp](),
			Description: "Use the current revision from ember followup list. Only you may move, cancel, run a missed follow-up or answer a question. Ember may deliver a running follow-up or ask for a decision.",
			NoPalette:   true, NoKeybinding: true, NoIndex: true, Internal: ForEmber,
			Args: []ArgSpec{
				{Name: "id", Type: String, Required: true, Positional: true, Description: "Exact follow-up id"},
				{Name: "revision", Type: Int, Required: true, Description: "Current revision for this id"},
				{Name: "action", Type: Enum, Required: true, Enum: []string{"move", "cancel", "run", "answer", "deliver", "ask"}, Description: "One action on this follow-up"},
				{Name: "at", Type: String, Description: "For move, a future RFC 3339 instant with an offset"},
				{Name: "text", Type: String, FileOrStdin: true, Description: "For answer, deliver or ask, the answer, outcome or question" + FileInput},
				{Name: "choices", Type: String, Description: "For ask, optional JSON array of nonempty strings"},
			},
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				action := a.String("action")
				if action == "ask" || action == "deliver" {
					if !c.Agent || c.Thread == "" || c.Thread != d.Ember.Snapshot().Status.ThreadID {
						return Result{}, connect.NewError(connect.CodePermissionDenied, errors.New("only Ember can report the result of a running follow-up"))
					}
				} else if !c.ByUser() {
					return Result{}, errFollowUpUsers
				}
				change, err := followUpAction(a)
				if err != nil {
					return Result{}, err
				}
				f, err := d.Ember.ActOnFollowUp(ctx, change)
				if err != nil {
					return Result{}, emberErr("", err)
				}
				out := publicrecord.EmberFollowUp(f, time.Local)
				return Result{Message: formatFollowUp(out), JSON: out}, nil
			},
		},
	)
}

// EmberFollowUpDecision is ember.followup.answer's JSON.
type EmberFollowUpDecision struct {
	ID       string `json:"id" doc:"The proposal's."`
	Approved bool   `json:"approved" doc:"Its changes took effect. false: it was rejected."`
}

func exactFollowUpID(id string) bool {
	return id != "" && strings.TrimSpace(id) == id
}

func followUpAction(a Args) (ember.FollowUpAction, error) {
	v := ember.FollowUpAction{ID: a.String("id"), Revision: a.Int("revision"), Action: a.String("action"), Text: a.String("text")}
	if !exactFollowUpID(v.ID) {
		return v, InvalidArg("id", "give the exact follow-up id from ember followup list")
	}
	if v.Revision < 1 {
		return v, InvalidArg("revision", "give the positive revision from ember followup list")
	}
	if v.Action == "move" {
		at, err := followUpTime(a.String("at"))
		if err != nil {
			return v, InvalidArg("at", "move needs --at %v", err)
		}
		v.At = at
	} else if a.Has("at") {
		return v, InvalidArg("at", "only move takes --at")
	}
	if v.Action == "ask" || v.Action == "deliver" || v.Action == "answer" {
		if strings.TrimSpace(v.Text) == "" {
			return v, InvalidArg("text", "%s needs --text", v.Action)
		}
	} else if a.Has("text") {
		return v, InvalidArg("text", "%s does not take --text", v.Action)
	}
	if a.Has("choices") {
		if v.Action != "ask" {
			return v, InvalidArg("choices", "only ask takes --choices")
		}
		if err := json.Unmarshal([]byte(a.String("choices")), &v.Choices); err != nil || len(v.Choices) == 0 {
			return v, InvalidArg("choices", "give a JSON array of choices such as [\"Later\",\"Skip\"] or omit --choices")
		}
		for _, choice := range v.Choices {
			if strings.TrimSpace(choice) == "" {
				return v, InvalidArg("choices", "each choice must be a nonempty string")
			}
		}
	}
	return v, nil
}

// time.Parse also accepts a single-digit hour, comma fractions, offsets
// like +24:60 and excess precision. Never silently normalize a proposed time.
var followUpInstant = regexp.MustCompile(`^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,9})?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$`)

func followUpTime(s string) (time.Time, error) {
	t, err := time.Parse(time.RFC3339, s)
	if err != nil || !followUpInstant.MatchString(s) || t.Year() < 1 {
		return time.Time{}, errors.New("in RFC 3339 with a time zone, e.g. 2027-03-10T14:00:00-06:00")
	}
	return t, nil
}

func parseFollowUpChanges(raw string) ([]ember.FollowUpChange, error) {
	var rows []json.RawMessage
	if err := json.Unmarshal([]byte(raw), &rows); err != nil {
		return nil, InvalidArg("changes", "give one JSON array of changes: %v", err)
	}
	if len(rows) == 0 {
		return nil, InvalidArg("changes", "give at least one create, move or cancel change")
	}
	changes := make([]ember.FollowUpChange, len(rows))
	for i, row := range rows {
		change, err := parseFollowUpChange(row)
		if err != nil {
			return nil, InvalidArg("changes", "change %d: %v", i+1, err)
		}
		changes[i] = change
	}
	return changes, nil
}

// Read each flat object's keys exactly once. A struct decoder accepts
// case-insensitive aliases and duplicate fields, and silently drops nulls.
func parseFollowUpChange(row json.RawMessage) (ember.FollowUpChange, error) {
	var v ember.FollowUpChange
	dec := json.NewDecoder(bytes.NewReader(row))
	dec.UseNumber()
	if t, err := dec.Token(); err != nil || t != json.Delim('{') {
		return v, errors.New("expected a JSON object")
	}
	fields := map[string]*string{"action": &v.Action, "id": &v.ID, "requestId": &v.RequestID, "title": &v.Title, "project": &v.Project, "instruction": &v.Instruction}
	seen := map[string]bool{}
	for dec.More() {
		// json.Unmarshal has already validated the enclosing array and objects.
		name, _ := dec.Token()
		key, ok := name.(string)
		if !ok {
			return v, errors.New("expected a field name")
		}
		if seen[key] {
			return v, fmt.Errorf("duplicate field %q", key)
		}
		seen[key] = true
		val, _ := dec.Token()
		str, ok := val.(string)
		switch key {
		case "revision":
			n, _ := val.(json.Number)
			revision, err := strconv.Atoi(string(n))
			if err != nil || revision < 1 {
				return v, errors.New("revision must be a positive integer from ember followup list")
			}
			v.Revision = revision
		case "at":
			at, err := followUpTime(str)
			if err != nil {
				return v, fmt.Errorf("give at %w", err)
			}
			v.At = at
		default:
			dst, known := fields[key]
			if !known {
				return v, fmt.Errorf("unknown field %q", key)
			}
			if !ok || strings.TrimSpace(str) == "" {
				return v, fmt.Errorf("%s must be a nonempty string", key)
			}
			*dst = str
		}
	}
	switch v.Action {
	case "create":
		if !exactFollowUpID(v.RequestID) || v.Title == "" || v.Instruction == "" || !seen["at"] || seen["id"] || seen["revision"] {
			return v, errors.New("create takes requestId, title, instruction, at and optional project")
		}
	case "move", "cancel":
		if !exactFollowUpID(v.ID) || !seen["revision"] || seen["at"] != (v.Action == "move") ||
			seen["requestId"] || seen["project"] || seen["title"] || seen["instruction"] {
			return v, errors.New("move takes only id, revision and at. Cancel takes only id and revision")
		}
	default:
		return v, errors.New("action must be create, move or cancel")
	}
	return v, nil
}

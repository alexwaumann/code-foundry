package command

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/store/ember"
)

func emberFollowUpList(d EmberDeps) Command {
	return Command{
		Name: "ember.followup.list", Title: "Ember: List Follow-ups", Category: emberCategory,
		Description: "Find private follow-ups in due order, with exact ids and revisions. Pending proposals are separate and always shown in full. Use --json for instructions, events and move previews.",
		NoPalette:   true, NoKeybinding: true, NoIndex: true, ReadOnly: true,
		Args: []ArgSpec{
			{Name: "id", Type: String, Description: "Exact follow-up id"},
			{Name: "request", Type: String, Description: "Exact original request id"},
			{Name: "state", Type: Enum, Enum: []string{"scheduled", "running", "attention", "missed", "delivered", "cancelled"}, Description: "Only this state"},
			{Name: "project", Type: String, Description: "Exact project display name, case insensitive"},
			{Name: "title", Type: String, Description: "Text in the title, case insensitive"},
			{Name: "exclude", Type: String, Repeatable: true, Description: "Omit titles containing this text, case insensitive. Repeat for more exclusions"},
			{Name: "zone", Type: String, Description: "IANA time zone for dates and clocks, e.g. America/Chicago (default local)"},
			{Name: "day", Type: String, Description: "Due date, YYYY-MM-DD, today or tomorrow"},
			{Name: "from", Type: String, Description: "Earliest clock time, HH:MM inclusive"},
			{Name: "to", Type: String, Description: "End of clock range, HH:MM exclusive"},
			{Name: "move-to", Type: String, Description: "Preview moving matching scheduled follow-ups to YYYY-MM-DD at their original wall times. Pass the reviewed JSON changes to propose"},
		},
		Run: func(_ context.Context, c Context, a Args) (Result, error) {
			if err := followUpAccess(c, d.Ember, false); err != nil {
				return Result{}, err
			}
			return listFollowUps(d.Ember.Snapshot(), a, d.Now())
		},
	}
}

// A preview holds only the fields propose accepts. No selection is evaluated
// again at approval time, even if a new matching follow-up has appeared.
type followUpMove struct {
	Action   string    `json:"action"`
	ID       string    `json:"id"`
	Revision int       `json:"revision"`
	At       time.Time `json:"at"`
}

type followUpList struct {
	Now       time.Time                `json:"now"`
	Zone      string                   `json:"zone"`
	FollowUps []ember.FollowUp         `json:"followUps"`
	Proposals []ember.FollowUpProposal `json:"proposals"`
	Changes   []followUpMove           `json:"changes,omitempty"`
}

func listFollowUps(s *ember.Snapshot, a Args, now time.Time) (Result, error) {
	if s.FollowUpError != "" {
		return Result{}, connect.NewError(connect.CodeFailedPrecondition, errors.New(s.FollowUpError))
	}
	// An unset shell variable should never widen a batch preview.
	for _, key := range []string{"zone", "day", "from", "to", "id", "request", "title", "project", "state", "exclude", "move-to"} {
		if a.Blank(key) || a.Has(key) && strings.TrimSpace(a.String(key)) == "" {
			return Result{}, InvalidArg(key, "give a nonempty --%s value or omit it", key)
		}
	}
	loc := time.Local
	if zone := a.String("zone"); zone != "" {
		var err error
		if loc, err = time.LoadLocation(zone); err != nil {
			return Result{}, InvalidArg("zone", "unknown time zone %q, use an IANA name such as America/Chicago", zone)
		}
	}
	now = now.In(loc)
	day := a.String("day")
	switch day {
	case "":
	case "today":
		day = now.Format(time.DateOnly)
	case "tomorrow":
		day = now.AddDate(0, 0, 1).Format(time.DateOnly)
	default:
		if _, err := time.Parse(time.DateOnly, day); err != nil {
			return Result{}, InvalidArg("day", "use YYYY-MM-DD, today or tomorrow")
		}
	}
	for _, key := range []string{"from", "to"} {
		if raw := a.String(key); raw != "" {
			if _, err := time.Parse("15:04", raw); err != nil || len(raw) != 5 {
				return Result{}, InvalidArg(key, "use HH:MM on a 24-hour clock")
			}
		}
	}
	from, to := a.String("from"), a.String("to")
	if to != "" && from >= to {
		return Result{}, InvalidArg("to", "end of clock range must follow its start")
	}
	var dest time.Time
	state := a.String("state")
	if a.Has("move-to") {
		if state != "" && state != "scheduled" {
			return Result{}, InvalidArg("state", "move previews select scheduled follow-ups only")
		}
		state = "scheduled"
		var err error
		if dest, err = time.Parse(time.DateOnly, a.String("move-to")); err != nil || dest.IsZero() {
			return Result{}, InvalidArg("move-to", "use a destination date in YYYY-MM-DD")
		}
	}
	var exclude []string
	if a.Has("exclude") {
		exclude = strings.Split(strings.ToLower(a.String("exclude")), "\n")
		for _, part := range exclude {
			if strings.TrimSpace(part) == "" {
				return Result{}, InvalidArg("exclude", "give text to exclude from titles")
			}
		}
	}
	out := followUpList{
		Now: now, Zone: cmp.Or(ember.ZoneName(loc), loc.String()),
		FollowUps: []ember.FollowUp{}, Proposals: append([]ember.FollowUpProposal{}, s.FollowUpProposals...),
	}
	id, request, project := a.String("id"), a.String("request"), a.String("project")
	query := strings.ToLower(a.String("title"))
	for _, f := range s.FollowUps {
		f = f.Public()
		f.At = f.At.In(loc)
		clock, title := f.At.Format("15:04"), strings.ToLower(f.Title)
		if id != "" && id != f.ID || request != "" && request != f.RequestID || state != "" && state != f.State {
			continue
		}
		if day != "" && day != f.At.Format(time.DateOnly) || clock < from || to != "" && clock >= to {
			continue
		}
		if project != "" && !strings.EqualFold(f.Project, project) || !strings.Contains(title, query) ||
			slices.ContainsFunc(exclude, func(s string) bool { return strings.Contains(title, s) }) {
			continue
		}
		out.FollowUps = append(out.FollowUps, f)
	}
	slices.SortFunc(out.FollowUps, func(a, b ember.FollowUp) int {
		return cmp.Or(a.At.Compare(b.At), strings.Compare(a.ID, b.ID))
	})
	lines := []string{fmt.Sprintf("%s · %s", now.Format(time.RFC3339), out.Zone)}
	if len(out.FollowUps) == 0 {
		lines = append(lines, "No matching follow-ups.")
	}
	for _, f := range out.FollowUps {
		line := formatFollowUp(f, loc)
		if !dest.IsZero() {
			at, ok := followUpOnDay(f.At, dest)
			if !ok {
				return Result{}, InvalidArg("move-to", "%s at %s on %s in %s is missing or repeated. Clarify the time and propose an explicit offset", f.ID, f.At.Format("15:04"), a.String("move-to"), out.Zone)
			}
			if !at.After(now) {
				return Result{}, InvalidArg("move-to", "the new time for %s would be in the past", f.ID)
			}
			out.Changes = append(out.Changes, followUpMove{Action: "move", ID: f.ID, Revision: f.Revision, At: at})
			line += " → preview " + at.Format(time.RFC3339Nano)
		}
		lines = append(lines, line)
	}
	for _, p := range out.Proposals {
		lines = append(lines, formatFollowUpProposal(p, loc))
	}
	return Result{Message: strings.Join(lines, "\n"), JSON: out}, nil
}

// Preserve the local clock across offset changes. time.Date silently
// picks one side of a gap or fold. Check the result against both adjacent
// zone offsets so a repeated hour cannot turn into an arbitrary choice.
func followUpOnDay(src, day time.Time) (time.Time, bool) {
	y, m, d := day.Date()
	h, min, s := src.Clock()
	t := time.Date(y, m, d, h, min, s, src.Nanosecond(), src.Location())
	if t.Year() != y || t.Month() != m || t.Day() != d || t.Hour() != h || t.Minute() != min || t.Second() != s {
		return t, false
	}
	_, offset := t.Zone()
	start, end := t.ZoneBounds()
	if !start.IsZero() {
		start = start.Add(-time.Second)
	}
	for _, edge := range []time.Time{start, end} {
		if edge.IsZero() {
			continue
		}
		_, other := edge.Zone()
		if other != offset {
			alt := t.Add(time.Duration(offset-other) * time.Second)
			if _, actual := alt.Zone(); actual == other {
				return t, false
			}
		}
	}
	return t, true
}

// formatFollowUp is f, in the contract's words (FollowUp.Public), on a line.
func formatFollowUp(f ember.FollowUp, loc *time.Location) string {
	line := fmt.Sprintf("%s %s@%d [%s] %s · request %s", f.At.In(loc).Format(time.RFC3339Nano), f.ID, f.Revision, f.State, followUpTitle(f.Project, f.Title), f.RequestID)
	if f.State == "attention" {
		line += " · " + f.Question
		if len(f.Choices) > 0 {
			line += " (" + strings.Join(f.Choices, " / ") + ")"
		}
	} else if f.Outcome != "" {
		line += " · " + f.Outcome
	}
	return line
}

func followUpTitle(project, title string) string {
	if project != "" {
		return project + " · " + title
	}
	return title
}

func formatFollowUpProposal(p ember.FollowUpProposal, loc *time.Location) string {
	lines := []string{fmt.Sprintf("Awaiting your approval · proposal %s · item %s", p.ID, p.ItemID)}
	for _, c := range p.Changes {
		line := "  " + c.Action + " " + followUpTitle(c.Project, c.Title) + " · request " + c.RequestID
		if c.Action != "create" {
			line += fmt.Sprintf(" · %s@%d · %s", c.ID, c.Revision, c.PreviousAt.In(loc).Format(time.RFC3339Nano))
		}
		if c.Action != "cancel" {
			line += " → " + c.At.In(loc).Format(time.RFC3339Nano)
		}
		lines = append(lines, line+" · "+c.Instruction)
	}
	return strings.Join(lines, "\n")
}

package ember

import (
	"cmp"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
)

// FollowUpQuery chooses follow-ups: ember.followup.list's arguments. Every field may be left
// empty. States are the contract's words (attention, cancelled).
type FollowUpQuery struct {
	ID, Request, State, Project, Title string
	Exclude                            []string
	// Zone is an IANA name, "" for now's (Select): the zone of Day, From and To, and of the times.
	Zone string
	// Day is YYYY-MM-DD, today or tomorrow; From and To are HH:MM, To not included.
	Day, From, To string
	// MoveTo is a YYYY-MM-DD: each follow-up chosen moves there at the time of day it has.
	MoveTo string
}

// FollowUpMove is a follow-up at another time, as ember.followup.propose takes it.
type FollowUpMove struct {
	ID       string
	Revision int
	At       time.Time
}

// FollowUpSelection is what a FollowUpQuery chose.
type FollowUpSelection struct {
	// Now is in Loc, which Zone names.
	Now  time.Time
	Loc  *time.Location
	Zone string
	// FollowUps are in the contract's words, the soonest first, their times in Loc.
	FollowUps []FollowUp
	// Moves are MoveTo's: one for each of FollowUps.
	Moves []FollowUpMove
}

// Check says which field is wrong, and how. A field of blanks is wrong rather than left out: an
// unset shell variable must never widen what a move takes.
func (q FollowUpQuery) Check() (field string, err error) {
	for _, f := range []struct{ name, value string }{
		{"id", q.ID}, {"request", q.Request}, {"state", q.State}, {"project", q.Project}, {"title", q.Title},
		{"zone", q.Zone}, {"day", q.Day}, {"from", q.From}, {"to", q.To}, {"moveTo", q.MoveTo},
	} {
		if f.value != "" && strings.TrimSpace(f.value) == "" {
			return f.name, errors.New("give a value that is not blank, or leave it out")
		}
	}
	if slices.ContainsFunc(q.Exclude, func(s string) bool { return strings.TrimSpace(s) == "" }) {
		return "exclude", errors.New("give text to leave out of titles")
	}
	if _, err := q.location(time.UTC); err != nil {
		return "zone", err
	}
	switch q.Day {
	case "", "today", "tomorrow":
	default:
		if _, err := time.Parse(time.DateOnly, q.Day); err != nil {
			return "day", errors.New("use YYYY-MM-DD, today or tomorrow")
		}
	}
	for _, c := range []struct{ name, clock string }{{"from", q.From}, {"to", q.To}} {
		if c.clock != "" {
			if _, err := time.Parse("15:04", c.clock); err != nil || len(c.clock) != 5 {
				return c.name, errors.New("use HH:MM on a 24-hour clock")
			}
		}
	}
	if q.To != "" && q.From >= q.To {
		return "to", errors.New("the end of the clock range must follow its start")
	}
	if q.MoveTo != "" {
		if q.State != "" && q.State != "scheduled" {
			return "state", errors.New("a move takes scheduled follow-ups only")
		}
		if _, err := time.Parse(time.DateOnly, q.MoveTo); err != nil {
			return "moveTo", errors.New("use a day as YYYY-MM-DD")
		}
	}
	return "", nil
}

func (q FollowUpQuery) location(user *time.Location) (*time.Location, error) {
	if q.Zone == "" {
		return user, nil
	}
	loc, err := time.LoadLocation(q.Zone)
	if err != nil {
		return nil, fmt.Errorf("unknown time zone %q: use an IANA name such as America/Chicago", q.Zone)
	}
	return loc, nil
}

// Select is the follow-ups of s that q chooses, at now, which is in the user's zone. It checks q
// first.
func (q FollowUpQuery) Select(s *Snapshot, now time.Time) (FollowUpSelection, string, error) {
	if field, err := q.Check(); err != nil {
		return FollowUpSelection{}, field, err
	}
	loc, _ := q.location(now.Location())
	now = now.In(loc)
	out := FollowUpSelection{Now: now, Loc: loc, Zone: cmp.Or(ZoneName(loc), loc.String()), FollowUps: []FollowUp{}}
	day := q.Day
	switch day {
	case "today":
		day = now.Format(time.DateOnly)
	case "tomorrow":
		day = now.AddDate(0, 0, 1).Format(time.DateOnly)
	}
	state := q.State
	if q.MoveTo != "" {
		state = "scheduled"
	}
	title := strings.ToLower(q.Title)
	exclude := make([]string, len(q.Exclude))
	for i, s := range q.Exclude {
		exclude[i] = strings.ToLower(s)
	}
	for _, f := range s.FollowUps {
		f = f.Public()
		f.At = f.At.In(loc)
		clock, name := f.At.Format("15:04"), strings.ToLower(f.Title)
		if q.ID != "" && q.ID != f.ID || q.Request != "" && q.Request != f.RequestID || state != "" && state != f.State {
			continue
		}
		if day != "" && day != f.At.Format(time.DateOnly) || clock < q.From || q.To != "" && clock >= q.To {
			continue
		}
		if q.Project != "" && !strings.EqualFold(f.Project, q.Project) || !strings.Contains(name, title) ||
			slices.ContainsFunc(exclude, func(s string) bool { return strings.Contains(name, s) }) {
			continue
		}
		out.FollowUps = append(out.FollowUps, f)
	}
	slices.SortFunc(out.FollowUps, func(a, b FollowUp) int {
		return cmp.Or(a.At.Compare(b.At), strings.Compare(a.ID, b.ID))
	})
	if q.MoveTo == "" {
		return out, "", nil
	}
	dest, _ := time.Parse(time.DateOnly, q.MoveTo)
	for _, f := range out.FollowUps {
		at, ok := FollowUpOnDay(f.At, dest)
		if !ok {
			return FollowUpSelection{}, "moveTo", fmt.Errorf("%s at %s on %s in %s is missing or repeated. Clarify the time and propose an explicit offset", f.ID, f.At.Format("15:04"), q.MoveTo, out.Zone)
		}
		if !at.After(now) {
			return FollowUpSelection{}, "moveTo", fmt.Errorf("the new time for %s would be in the past", f.ID)
		}
		out.Moves = append(out.Moves, FollowUpMove{ID: f.ID, Revision: f.Revision, At: at})
	}
	return out, "", nil
}

// NextChange is when Select's result for s changes with the clock alone, after now, which is in
// the user's zone: at the start of the next day of q's zone for a day of today or tomorrow, and
// for a move at the first of its new times, past which it is refused. ok is false when only a
// change of s changes it.
func (q FollowUpQuery) NextChange(s *Snapshot, now time.Time) (at time.Time, ok bool) {
	if _, err := q.Check(); err != nil {
		return time.Time{}, false
	}
	loc, _ := q.location(now.Location())
	if q.Day == "today" || q.Day == "tomorrow" {
		y, m, d := now.In(loc).Date()
		at, ok = time.Date(y, m, d+1, 0, 0, 0, 0, loc), true
	}
	if q.MoveTo == "" {
		return at, ok
	}
	sel, _, err := q.Select(s, now)
	if err != nil {
		return at, ok
	}
	for _, m := range sel.Moves {
		if !ok || m.At.Before(at) {
			at, ok = m.At, true
		}
	}
	return at, ok
}

// FollowUpOnDay is src's clock on day, in src's zone. time.Date silently picks one side of a gap
// or a fold, so the result is checked against both of the zone's offsets next to it: a repeated
// hour cannot turn into an arbitrary choice. ok is false for a clock that the day lacks or has
// twice.
func FollowUpOnDay(src, day time.Time) (time.Time, bool) {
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

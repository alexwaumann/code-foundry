package command

import (
	"context"
	"fmt"
	"reflect"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ember.followup.list takes the arguments of the read ember.followup.list and prints, with --json,
// what it gives. Both choose with ember.FollowUpQuery.

func emberFollowUpList(r *Registry, d EmberDeps) Command {
	return Command{
		Name: "ember.followup.list", Title: "Ember: List Follow-ups", Category: emberCategory, JSON: reflect.TypeFor[pageapi.EmberFollowUpListResult](),
		Description: "Find private follow-ups in due order, with exact ids and revisions. Pending proposals are separate and always shown in full. Use --json for instructions, events and move previews.",
		NoPalette:   true, NoKeybinding: true, NoIndex: true, ReadOnly: true,
		Args: []ArgSpec{
			{Name: "id", Type: String, Description: "Exact follow-up id"},
			{Name: "request", Type: String, Description: "Exact original request id"},
			{Name: "state", Type: Enum, Enum: pageapi.EmberFollowUpState("").Values(), Description: "Only this state"},
			{Name: "project", Type: String, Description: "Exact project display name, case insensitive"},
			{Name: "title", Type: String, Description: "Text in the title, case insensitive"},
			{Name: "exclude", Type: String, Repeatable: true, Description: "Omit titles containing this text, case insensitive. Repeat for more exclusions"},
			{Name: "zone", Type: String, Description: "IANA time zone for dates and clocks, e.g. America/Chicago (default local)"},
			{Name: "day", Type: String, Description: "Due date, YYYY-MM-DD, today or tomorrow"},
			{Name: "from", Type: String, Description: "Earliest clock time, HH:MM inclusive"},
			{Name: "to", Type: String, Description: "End of clock range, HH:MM exclusive"},
			{Name: "move-to", Type: String, Description: "Preview moving matching scheduled follow-ups to YYYY-MM-DD at their original wall times. Pass the reviewed JSON changes to propose"},
		},
		Run: func(ctx context.Context, c Context, a Args) (Result, error) {
			if err := followUpAccess(c, d.Ember, false); err != nil {
				return Result{}, err
			}
			// Follow-ups that could not be read are no failure: the list says why, as the read's does.
			snap := d.Ember.Snapshot()
			// An unset shell variable should never widen a batch preview.
			for _, key := range []string{"zone", "day", "from", "to", "id", "request", "title", "project", "state", "exclude", "move-to"} {
				if a.Blank(key) || a.Has(key) && strings.TrimSpace(a.String(key)) == "" {
					return Result{}, InvalidArg(key, "give a nonempty --%s value or omit it", key)
				}
			}
			var exclude []string
			if a.Has("exclude") {
				exclude = strings.Split(a.String("exclude"), "\n")
			}
			q := ember.FollowUpQuery{
				ID: a.String("id"), Request: a.String("request"), State: a.String("state"), Project: a.String("project"), Title: a.String("title"),
				Exclude: exclude, Zone: a.String("zone"), Day: a.String("day"), From: a.String("from"), To: a.String("to"), MoveTo: a.String("move-to"),
			}
			sel, field, err := q.Select(snap, d.Now().In(time.Local))
			if err != nil {
				if field == "moveTo" {
					field = "move-to"
				}
				return Result{}, InvalidArg(field, "%v", err)
			}
			out := publicrecord.EmberFollowUps(snap, sel)
			// An exclusion may have a comma, which a repeated flag's list would split at.
			var more map[string]any
			if len(exclude) > 0 {
				more = map[string]any{"exclude": exclude}
			}
			return withRead[pageapi.EmberFollowUpListResult](ctx, r, c, "ember.followup.list", a, Result{Message: formatFollowUps(sel.Now, out), JSON: out}, more)
		},
	}
}

// formatFollowUps is ember.followup.list's text: it begins with the time now in the zone, which
// the JSON leaves out, so that a watch of the read is woken by a change and not by the clock.
func formatFollowUps(now time.Time, l pageapi.EmberFollowUpListResult) string {
	lines := []string{fmt.Sprintf("%s · %s", now.Format(time.RFC3339), l.Zone)}
	if l.Error != "" {
		lines = append(lines, "Follow-ups could not be read: "+l.Error)
	}
	if len(l.FollowUps) == 0 {
		lines = append(lines, "No matching follow-ups.")
	}
	for i, f := range l.FollowUps {
		line := formatFollowUp(f)
		if i < len(l.Changes) {
			line += " → preview " + l.Changes[i].At.Format(time.RFC3339Nano)
		}
		lines = append(lines, line)
	}
	for _, p := range l.Proposals {
		lines = append(lines, formatFollowUpProposal(p))
	}
	return strings.Join(lines, "\n")
}

// formatFollowUp is f on a line, in the zone that its times are in.
func formatFollowUp(f pageapi.EmberFollowUp) string {
	line := fmt.Sprintf("%s %s@%d [%s] %s · request %s", f.At.Format(time.RFC3339Nano), f.ID, f.Revision, f.State, followUpTitle(f.Project, f.Title), f.RequestID)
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

func formatFollowUpProposal(p pageapi.EmberFollowUpProposal) string {
	lines := []string{fmt.Sprintf("Awaiting your approval · proposal %s · item %s", p.ID, p.ItemID)}
	for _, c := range p.Changes {
		line := "  " + string(c.Action) + " " + followUpTitle(c.Project, c.Title) + " · request " + c.RequestID
		if c.Action != "create" {
			line += fmt.Sprintf(" · %s@%d · %s", c.ID, c.Revision, c.PreviousAt.Format(time.RFC3339Nano))
		}
		if c.Action != "cancel" {
			line += " → " + c.At.Format(time.RFC3339Nano)
		}
		lines = append(lines, line+" · "+c.Instruction)
	}
	return strings.Join(lines, "\n")
}

package ember

import "strings"

// Guidance travels beside the seed, read at delivery. A prepared seed may be old
// and a running or resumed conversation already has its system prompt. Use only
// fixed text here, never a setting's raw value, a worker's report or a private note.
func (s *Store) Guidance() string {
	return renderGuidance(s.opts.Config())
}

func renderGuidance(cfg Config) string {
	decisions := "Follow established patterns for reversible choices. Ask if competing approaches would materially change the result."
	switch cfg.Autonomy {
	case "consult":
		decisions = "Handle routine steps. If several reasonable approaches remain and the user has not picked one, pause before committing to a direction and recommend one."
	case "independent":
		decisions = "Resolve ambiguity with available evidence. Even without a precedent, choose a reversible approach within scope, mention the assumption in the result and continue independent work while waiting for input."
	}
	updates := "Group related finishes by the user's goal. While siblings are running, keep routine progress on the board. Send one update when a useful result is ready."
	switch cfg.Interruptions {
	case "decisions":
		updates = "Keep intermediate progress on the board. Stay silent on routine wakes. Give one final summary per request when the work settles."
	case "frequent":
		updates = "Give a short update at each meaningful milestone. Combine related finishes that are ready together. Skip unchanged status and individual tool calls."
	}
	return strings.Join([]string{
		"[code-foundry ember] Current preferences replace earlier presets. Follow the resident rules and the user's explicit instructions.",
		decisions,
		updates,
		"Always check reports and update the board promptly. Summarize verified outcomes, caveats and next steps together. Answer direct questions and honor requested reminders.",
		"Surface blockers, budget stops and decisions immediately, even mid-batch. Explain the consequence and recommend a choice. Pause for changes of scope, material cost, external commitments or destructive actions without explicit authorization.",
		"Preferences never grant permission. Never approve or bypass a pending request without the user's explicit answer to that request. Never infer consent or preferences from silence, dismissals or a past approval.",
		"Use explicit interruption preferences in private memory for finer guidance. Save lasting preferences only when asked. Never change the user's presets or share private notes with workers.",
	}, "\n")
}

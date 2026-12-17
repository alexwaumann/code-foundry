package command

// PanelRule is how placement chose p's pane, which --json leaves out.
func PanelRule(p PanelResult) string { return p.rule }

// PanelWithRule is p with its placement rule.
func PanelWithRule(p PanelResult, rule string) PanelResult {
	p.rule = rule
	return p
}

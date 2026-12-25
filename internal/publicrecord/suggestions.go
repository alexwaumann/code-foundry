package publicrecord

import (
	"encoding/json"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Claude Code's names (sdk.d.ts PermissionUpdate) as the contract spells them.
var (
	changeKinds = map[string]pageapi.PermissionChangeKind{
		"addRules": "add-rules", "replaceRules": "replace-rules", "removeRules": "remove-rules",
		"setMode": "set-mode", "addDirectories": "add-directories", "removeDirectories": "remove-directories",
	}
	suggestedModes = map[string]pageapi.SuggestedMode{
		"default": "supervised", "acceptEdits": "accept-edits", "auto": "auto",
		"plan": "plan", "bypassPermissions": "bypass-permissions", "dontAsk": "dont-ask",
	}
	destinations = map[string]pageapi.ChangeDestination{
		"session": "session", "userSettings": "user-settings", "projectSettings": "project-settings",
		"localSettings": "local-settings", "cliArg": "cli-arg",
	}
)

// Suggestions are Claude's permission_suggestions as records. One that a record cannot say all
// of is kind other, so that whoever offers allow-session knows that it would change more than
// it can describe: thread.respond applies every one.
func Suggestions(raw string) []pageapi.PermissionChange {
	out := []pageapi.PermissionChange{}
	if raw == "" {
		return out
	}
	var list []json.RawMessage
	if json.Unmarshal([]byte(raw), &list) != nil {
		return append(out, otherChange())
	}
	for _, one := range list {
		out = append(out, suggestion(one))
	}
	return out
}

func otherChange() pageapi.PermissionChange {
	return pageapi.PermissionChange{Kind: "other", Rules: []pageapi.PermissionRule{}, Directories: []string{}}
}

// suggestion is one PermissionUpdate; kind other when any of it is unknown.
func suggestion(raw json.RawMessage) pageapi.PermissionChange {
	var s struct {
		Type  string `json:"type"`
		Rules []*struct {
			ToolName    string  `json:"toolName"`
			RuleContent *string `json:"ruleContent"`
		} `json:"rules"`
		Behavior    string    `json:"behavior"`
		Mode        string    `json:"mode"`
		Directories []*string `json:"directories"`
		Destination *string   `json:"destination"`
	}
	other := otherChange()
	if json.Unmarshal(raw, &s) != nil {
		return other
	}
	c := otherChange()
	var ok bool
	if c.Kind, ok = changeKinds[s.Type]; !ok {
		return other
	}
	if s.Destination != nil {
		if c.Destination, ok = destinations[*s.Destination]; !ok {
			return other
		}
	}
	switch c.Kind {
	case "set-mode":
		if c.Mode, ok = suggestedModes[s.Mode]; !ok {
			return other
		}
	case "add-directories", "remove-directories":
		for _, d := range s.Directories {
			if d == nil || *d == "" {
				return other
			}
			c.Directories = append(c.Directories, *d)
		}
		if len(c.Directories) == 0 {
			return other
		}
	default:
		c.Behavior = pageapi.RuleBehavior(s.Behavior)
		if s.Behavior != "allow" && s.Behavior != "deny" && s.Behavior != "ask" {
			return other
		}
		for _, r := range s.Rules {
			if r == nil || r.ToolName == "" {
				return other
			}
			rule := pageapi.PermissionRule{Tool: r.ToolName}
			if r.RuleContent != nil {
				rule.Content = *r.RuleContent
			}
			c.Rules = append(c.Rules, rule)
		}
		if len(c.Rules) == 0 {
			return other
		}
	}
	return c
}

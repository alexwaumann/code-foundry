package api

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
)

// SetPullRequestCheckbox ticks or unticks one task-list item of a pull request's
// description. Thin: the gh store re-reads the description, checks the item, sends the
// mutation and shows the change.
func (h *Gh) SetPullRequestCheckbox(ctx context.Context, p command.SetPullRequestCheckboxParams) (*command.SetPullRequestCheckboxResult, error) {
	r, err := h.store.SetPullRequestCheckbox(ctx, p.RepoSlug, p.Number, gh.CheckboxChange{
		Index: p.Index, Text: p.Text, Checked: p.Checked,
	})
	if err != nil {
		return nil, ghError(err)
	}
	return &command.SetPullRequestCheckboxResult{Changed: r.Changed, Message: r.Message}, nil
}

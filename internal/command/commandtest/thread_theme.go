package commandtest

import (
	"context"

	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// ShowThreadTheme is a call of Thread.ShowTheme.
type ShowThreadTheme struct {
	ThreadID string
	Theme    *v1.ThemeItem
}

// ShowTheme answers a theme item "theme-1" holding the card as sent.
func (s *Thread) ShowTheme(_ context.Context, threadID string, theme *v1.ThemeItem) (*v1.ThreadItem, error) {
	if err := s.do(ShowThreadTheme{threadID, theme}); err != nil {
		return nil, err
	}
	return &v1.ThreadItem{Id: "theme-1", Payload: &v1.ThreadItem_Theme{
		Theme: proto.CloneOf(theme)}}, nil
}

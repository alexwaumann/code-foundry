package api

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/backdrop"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
)

// Settings is what the settings.* and backdrop.* commands and reads do with the settings
// store. It has no RPC: every client reads and changes the settings by name. Its errors carry
// the Connect code that the command's caller gets.
type Settings struct {
	store settings.Service
	// backdrops serves the backdrop images (WithBackdrops); nil: Unimplemented.
	backdrops backdrop.Service
}

// NewSettings returns the settings over store.
func NewSettings(store settings.Service) *Settings { return &Settings{store: store} }

// Schema returns the file groups, the fields in display order, and the pages and sections
// they are shown under.
func (h *Settings) Schema(context.Context) *v1.SettingsSchema {
	groups := make([]*v1.SettingGroup, len(settings.Groups))
	for i, g := range settings.Groups {
		groups[i] = &v1.SettingGroup{Id: g.ID, Title: g.Title, Description: g.Description}
	}
	fields := h.store.Fields()
	out := make([]*v1.SettingField, len(fields))
	for i, f := range fields {
		out[i] = &v1.SettingField{
			Key: f.Key, Title: f.Title, Description: f.Description, Group: f.Group, Type: settingTypes[f.Type],
			EnumValues: f.Enum, EnumLabels: f.EnumLabels, EnumDescriptions: f.EnumDescriptions, EnumExamples: f.EnumExamples, EnumReplaced: f.EnumReplaced, DefaultValue: f.Default, RestartRequired: f.Restart,
			Min: int64(f.Min), Max: int64(f.Max), Placeholder: f.Placeholder,
			Page: f.Page, Section: f.Section, Unit: f.Unit, DependsOn: f.DependsOn, DependsOnValue: f.DependsOnValue, Row: f.Row, UserOnly: f.UserOnly, Secret: f.Secret, Asks: f.Asks,
		}
	}
	pages := h.store.Pages()
	outPages := make([]*v1.SettingPage, len(pages))
	for i, p := range pages {
		secs := make([]*v1.SettingSection, len(p.Sections))
		for j, s := range p.Sections {
			secs[j] = &v1.SettingSection{Id: s.ID, Title: s.Title, Description: s.Description}
		}
		outPages[i] = &v1.SettingPage{Id: p.ID, Title: p.Title, Description: p.Description, Sections: secs}
	}
	return &v1.SettingsSchema{Groups: groups, Fields: out, Pages: outPages}
}

// Get returns the current values.
func (h *Settings) Get(context.Context) (*v1.SettingsSnapshot, error) {
	return settingsSnapshotToProto(h.store.Snapshot()), nil
}

// Update applies a partial change: only the given keys change, and "" resets a key to its
// default. The whole change is checked first and written at once; a value that is not allowed
// is InvalidArgument with a SettingsValidationErrors detail, and nothing is written.
func (h *Settings) Update(ctx context.Context, values map[string]string) (*v1.SettingsSnapshot, error) {
	snap, err := h.store.Update(ctx, values)
	if err != nil {
		return nil, settingsError(err)
	}
	return settingsSnapshotToProto(snap), nil
}

// UpdateIf writes one key only while it holds want (a way back that must not overwrite a change
// made since): a key that holds another value is Aborted, and nothing is written.
func (h *Settings) UpdateIf(ctx context.Context, key, want, value string) (*v1.SettingsSnapshot, error) {
	snap, err := h.store.UpdateIf(ctx, key, want, value)
	if err != nil {
		return nil, settingsError(err)
	}
	return settingsSnapshotToProto(snap), nil
}

var settingTypes = map[settings.Type]v1.SettingType{
	settings.String:     v1.SettingType_SETTING_TYPE_STRING,
	settings.Int:        v1.SettingType_SETTING_TYPE_INT,
	settings.Bool:       v1.SettingType_SETTING_TYPE_BOOL,
	settings.Enum:       v1.SettingType_SETTING_TYPE_ENUM,
	settings.Path:       v1.SettingType_SETTING_TYPE_PATH,
	settings.Keybinding: v1.SettingType_SETTING_TYPE_KEYBINDING,
	settings.List:       v1.SettingType_SETTING_TYPE_LIST,
}

// settingsError maps store errors: a rejected change is InvalidArgument with a
// SettingsValidationErrors detail; a broken file is FailedPrecondition.
func settingsError(err error) error {
	var ve *settings.ValidationError
	switch {
	case errors.As(err, &ve):
		out := connect.NewError(connect.CodeInvalidArgument, err)
		if d, derr := connect.NewErrorDetail(&v1.SettingsValidationErrors{Errors: issuesToProto(ve.Issues)}); derr == nil {
			out.AddDetail(d)
		}
		return out
	case errors.Is(err, settings.ErrNotAsExpected):
		return connect.NewError(connect.CodeAborted, err)
	case errors.Is(err, settings.ErrFileInvalid):
		return connect.NewError(connect.CodeFailedPrecondition, err)
	case errors.Is(err, context.Canceled):
		return connect.NewError(connect.CodeCanceled, err)
	default:
		return connect.NewError(connect.CodeInternal, err)
	}
}

func issuesToProto(issues []settings.Issue) []*v1.SettingIssue {
	out := make([]*v1.SettingIssue, len(issues))
	for i, is := range issues {
		out[i] = &v1.SettingIssue{Key: is.Key, Message: is.Message}
	}
	return out
}

func settingsSnapshotToProto(s *settings.Snapshot) *v1.SettingsSnapshot {
	return &v1.SettingsSnapshot{
		Values: s.Values, Path: s.Path, Revision: s.Revision, LoadError: s.LoadError,
		Issues: issuesToProto(s.Issues), RestartPending: s.RestartPending,
	}
}

func settingsEvent(s *settings.Snapshot) *v1.SettingsEvent {
	return &v1.SettingsEvent{Event: &v1.SettingsEvent_Snapshot{Snapshot: settingsSnapshotToProto(s)}}
}

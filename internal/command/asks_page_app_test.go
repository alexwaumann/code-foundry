package command_test

import (
	"context"
	"errors"
	"log/slog"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/all"
	"github.com/alexwaumann/code-foundry/internal/store/memory"
	"github.com/alexwaumann/code-foundry/internal/store/notification"
	"github.com/alexwaumann/code-foundry/internal/store/settings/settingstest"
	"github.com/alexwaumann/code-foundry/internal/store/skill"
	"github.com/alexwaumann/code-foundry/internal/store/skill/marketplace"
	"github.com/alexwaumann/code-foundry/internal/store/usertheme"
	"github.com/alexwaumann/code-foundry/internal/theme"
)

// What pageCallRegistry has of the app's own data, for the actions of memory, notifications,
// searches, skills, themes, dictation, MCP and settings that pageCalls make: an entry in the
// memory, a notification n-000000000001 with the key k, a finished search q-1, the skill pdf,
// the user's theme mine with an earlier version, s-1's MCP server github, and dictation on with
// its model downloaded, unless the call is the download.
func pageAppDeps(t *testing.T, d *all.Deps, op string) {
	t.Helper()
	home := t.TempDir()
	mem := memory.New(memory.Options{Dir: filepath.Join(home, "memory"), Log: slog.New(slog.DiscardHandler)})
	if _, err := mem.Add("Keep commits small", memory.Origin{}); err != nil {
		t.Fatal(err)
	}
	d.Memory = mem
	d.Notification = &pageNotifications{n: notification.Notification{ID: pageNotification, Source: notification.SourceCommand,
		Key: "k", Title: "Hello", State: notification.StateActive}}
	d.Search, d.SearchWait = pageSearches{&searchBackend{}}, nil
	d.Skills = &pageSkills{skills: &skills{loaded: true}}
	store, err := settingstest.New(context.Background(), home, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	d.Settings = api.NewSettings(store)
	themes := usertheme.New(usertheme.Options{Dir: filepath.Join(home, "themes"), Log: slog.New(slog.DiscardHandler)})
	themes.Load()
	themes.OnChange(func(s *usertheme.Snapshot) { store.SetThemes(s.Set()) })
	for _, f := range pageThemeVersions(t) {
		if _, err := themes.Save(f); err != nil {
			t.Fatal(err)
		}
	}
	d.Themes = themes
	model := &v1.DictationModel{Name: "whisper", Downloaded: op != "dictation.model.download"}
	d.Dictation = pageDictation{}
	d.DictationStatus = func() *v1.DictationSnapshot { return &v1.DictationSnapshot{Enabled: true, Model: model} }
	pageRestDeps(d, op)
}

// pageNotification is the notification that pageCalls dismiss and snooze.
const pageNotification = "n-000000000001"

// pageThemeVersions are the user's theme mine, as it was and as it is.
func pageThemeVersions(t *testing.T) []theme.File {
	t.Helper()
	var out []theme.File
	for _, accent := range []string{"#3080f0", "#f08030"} {
		f, _ := theme.Curated("catppuccin-mocha")
		f.ID, f.Name, f.Pair, f.From, f.Source = "mine", "Mine", "", "catppuccin-mocha", ""
		f.Overrides = map[string]string{"--cf-accent": accent}
		out = append(out, f)
	}
	return out
}

func init() {
	// theme.restore puts back the version of mine from before (pageThemeVersions).
	f, _ := theme.Curated("catppuccin-mocha")
	f.ID, f.Name, f.Pair, f.From, f.Source = "mine", "Mine", "", "catppuccin-mocha", ""
	f.Overrides = map[string]string{"--cf-accent": "#3080f0"}
	pageCalls["theme.restore"]["version"] = f.Version()
	g := f
	g.ID, g.Name = "yours", "Yours"
	pageCalls["theme.save"]["data"] = string(g.Marshal())
}

// pageNotifications is a bell with one notification, n, which does what it is asked.
type pageNotifications struct {
	notification.Store
	n notification.Notification
}

func (s *pageNotifications) Snapshot() *notification.Snapshot {
	return &notification.Snapshot{Notifications: []notification.Notification{s.n}}
}

func (s *pageNotifications) List(bool) []notification.Notification {
	return []notification.Notification{s.n}
}

func (s *pageNotifications) Closed() (*notification.Snapshot, []notification.Notification) {
	return s.Snapshot(), nil
}

func (s *pageNotifications) Get(id string) (notification.Notification, error) {
	if id != s.n.ID {
		return notification.Notification{}, notification.ErrNotFound
	}
	return s.n, nil
}

func (s *pageNotifications) Post(_ context.Context, p notification.Post) (notification.PostResult, error) {
	return notification.PostResult{Notification: notification.Notification{ID: "n-000000000002", Source: p.Source, Key: p.Key, Title: p.Title,
		State: notification.StateActive}, Outcome: notification.OutcomePosted}, nil
}

func (s *pageNotifications) Withdraw(_ context.Context, source, key string) (notification.Notification, error) {
	if source != s.n.Source || key != s.n.Key {
		return notification.Notification{}, notification.ErrNotFound
	}
	return s.n, nil
}

func (s *pageNotifications) Dismiss(_ context.Context, id string) (notification.Notification, error) {
	return s.Get(id)
}

func (s *pageNotifications) Snooze(_ context.Context, id string, _ time.Time) (notification.Notification, error) {
	return s.Get(id)
}

// pageSearches has the finished agent search q-1, and does what it is asked.
type pageSearches struct{ *searchBackend }

func (pageSearches) entry() *v1.SearchEntry {
	return &v1.SearchEntry{Id: "q-1", Mode: v1.SearchMode_SEARCH_MODE_AGENT, Status: v1.SearchStatus_SEARCH_STATUS_DONE, Query: "where"}
}

func (s pageSearches) Stop(context.Context, string) (*v1.SearchEntry, error) {
	return s.entry(), nil
}

func (pageSearches) Forget(context.Context, string) error { return nil }

func (pageSearches) Promote(context.Context, string) (string, error) { return "s-3", nil }

// pageSkills is the skills of TestPluginsAsk, which uninstall too.
type pageSkills struct{ *skills }

func (s *pageSkills) Uninstall(_ context.Context, name string, _ marketplace.Kind) (skill.Change, error) {
	return skill.Change{Op: "uninstall", Name: name}, nil
}

// pageDictation is a dictation that does what it is asked.
type pageDictation struct{ command.DictationBackend }

func (pageDictation) Download(context.Context) (*v1.DictationSnapshot, error) {
	return &v1.DictationSnapshot{Model: &v1.DictationModel{}}, nil
}

func (pageDictation) RemoveModel(context.Context) (*v1.DictationSnapshot, error) {
	return &v1.DictationSnapshot{}, nil
}

func (pageDictation) AddTerm(context.Context, *v1.DictationTerm) error { return nil }

func (pageDictation) RemoveTerm(context.Context, string) error { return nil }

func (pageDictation) CancelDownload(context.Context) (*v1.DictationSnapshot, error) {
	return nil, errors.New("no download")
}

// McpReconnect reconnects s-1's server github.
func (pageThreads) McpReconnect(context.Context, string, string) (*command.McpReconnectResult, error) {
	return &command.McpReconnectResult{Status: &v1.ThreadMcpStatus{}}, nil
}

// A page changes no setting that its thread could not, and is asked for each that the thread
// is asked for: settings.set of every setting, with a value other than its own, by a
// sandboxed thread and by its page, and by a page of no thread. A user-only setting refuses
// both, and a plugin's view too, which is asked nothing else: installing the plugin was the
// question (docs/PLUGIN-ACTIONS.md, "What asks first").
func TestAPageSetsNoMoreSettingsThanAThread(t *testing.T) {
	store, err := settingstest.New(context.Background(), t.TempDir(), nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	set := api.NewSettings(store)
	snap, err := set.Get(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	supervised := v1.PermissionMode_PERMISSION_MODE_SUPERVISED
	asked, userOnly := 0, 0
	for _, f := range set.Schema(t.Context()).GetFields() {
		value, ok := otherValue(f, snap.GetValues()[f.GetKey()])
		if !ok {
			continue
		}
		args := map[string]string{"key": f.GetKey(), "value": value}
		thread := pageCallOutcome(t, supervised, byThread("s-1"), "settings.set", args, command.Yes("thread"))
		if thread.rank == 1 {
			asked++
		}
		for who, ctx := range map[string]command.Context{
			"its page":            {Window: true, Origin: command.OriginPage, ActiveThreadID: "s-1"},
			"a page of no thread": {Window: true, Origin: command.OriginPage},
		} {
			if page := pageCallOutcome(t, supervised, ctx, "settings.set", args, command.Yes("page")); page.rank > thread.rank {
				t.Errorf("%s = %s: %s %s, where the thread %s", f.GetKey(), value, who, page, thread)
			}
		}
		if f.GetUserOnly() {
			userOnly++
			view := pageCallOutcome(t, supervised, command.Context{Origin: command.OriginPlugin}, "settings.set", args)
			if thread.rank != 0 || view.rank != 0 {
				t.Errorf("%s is the user's alone: a thread %s, a plugin's view %s", f.GetKey(), thread, view)
			}
		}
	}
	if asked < 3 || userOnly < 1 {
		t.Errorf("%d settings asked the thread and %d are the user's alone: the values no longer reach them", asked, userOnly)
	}
}

// otherValue is a value of f that is not now, and false for a type the test does not set.
func otherValue(f *v1.SettingField, now string) (string, bool) {
	switch f.GetType() {
	case v1.SettingType_SETTING_TYPE_BOOL:
		if now == "true" {
			return "false", true
		}
		return "true", true
	case v1.SettingType_SETTING_TYPE_ENUM:
		for _, v := range f.GetEnumValues() {
			if v != now {
				return v, true
			}
		}
	case v1.SettingType_SETTING_TYPE_INT:
		if f.GetMax() > f.GetMin() {
			if now == strconv.FormatInt(f.GetMin(), 10) {
				return strconv.FormatInt(f.GetMax(), 10), true
			}
			return strconv.FormatInt(f.GetMin(), 10), true
		}
		return "7", true
	case v1.SettingType_SETTING_TYPE_STRING, v1.SettingType_SETTING_TYPE_PATH:
		return "/usr/local/bin/other", true
	case v1.SettingType_SETTING_TYPE_LIST:
		return "https://example.org/registry.json", true
	case v1.SettingType_SETTING_TYPE_KEYBINDING:
		return "cmd+shift+9", true
	}
	return "", false
}

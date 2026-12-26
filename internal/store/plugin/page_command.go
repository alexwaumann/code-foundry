package plugin

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// PluginCommand reports whether name is a plugin's command (plugin.<name>.<command>), which an
// HTML page runs by its name as an act (PageAct). The host's own plugin.* verbs are not: no
// plugin has a reserved name (managementVerb).
func PluginCommand(name string) bool {
	return strings.HasPrefix(name, "plugin.") && !managementVerb(name)
}

// pageCommand is a plugin's command as an HTML page's act: the registry checks its arguments
// against the command's own and asks what it asks anybody, and the page gets the command's JSON
// as it is. A plugin's page runs commands through its plugin, and never gets here.
func (m *Manager) pageCommand(name, raw string, by actionCaller) (*PageAction, error) {
	if by.name == "" {
		return nil, fmt.Errorf("%w: unavailable artifact action", ErrInvalidArgument)
	}
	args, key, err := pageCommandArgs(name, raw)
	if err != nil {
		return nil, err
	}
	return &PageAction{
		key:   readKey{op: name, args: key},
		step:  namedCommandStep(m, namedCommand{name: name, raw: true}, args, false),
		by:    by,
		log:   m.log.With("command", name),
		limit: m.commandLimit(name),
	}, nil
}

// WithoutGesture is the refusal of an HTML page's plugin command name that comes with no click
// or key press. A name that is no command says so first, as it does after one (namedCommandStep).
func (m *Manager) WithoutGesture(name string) error {
	if _, ok := m.opts.Commands.Get(name); !ok {
		err := fmt.Errorf("%w %q", command.ErrUnknownCommand, name)
		return fmt.Errorf("%w: %w", ErrFailedPrecondition, &pageapi.Error{Code: CommandErrorCode(err), Err: invokeError(err)})
	}
	// A plugin's command is never read-only: pluginsdk.CommandSpec cannot declare it. One that
	// could would run here without the click, as the registry holds it at the call, and never ask.
	return fmt.Errorf("%w: %w", ErrFailedPrecondition, pageapi.Errorf(pageapi.Gesture,
		"%s changes something, so it runs only within 5 s of a click or key press in the page: start it in the handler, before slow awaits", name))
}

// pageCommandArgs are a page's arguments of a command, a JSON object, as the registry takes
// them, and as the key of the call: the same for two that would do the same. They are what cf.run
// has always taken (bridge.js flagsOf), so that a name takes the same either way: a text, a number
// or a boolean, or a list of these as one line each; null is left out, and so is an empty list
// (commandArgs). A name in camelCase is the registry's in kebab-case (CommandArg).
func pageCommandArgs(name, raw string) (map[string]string, string, error) {
	if raw == "" {
		raw = "{}"
	}
	if len(raw) > pageapi.SentArgs {
		return nil, "", fmt.Errorf("%w: the arguments of %s are over %d bytes", ErrInvalidArgument, name, pageapi.SentArgs)
	}
	var members map[string]any
	decode := json.NewDecoder(strings.NewReader(raw))
	decode.UseNumber()
	if err := decode.Decode(&members); err != nil || members == nil || decode.More() {
		return nil, "", fmt.Errorf("%w: the arguments of %s are one JSON object", ErrInvalidArgument, name)
	}
	args := make(map[string]string, len(members))
	for key, v := range members {
		if list, ok := v.([]any); v == nil || ok && len(list) == 0 {
			continue
		}
		text, ok := flagText(v, true)
		if !ok {
			return nil, "", fmt.Errorf("%w: %s: %s is a text, a number, a boolean or a list of these, an item without a line break", ErrInvalidArgument, name, key)
		}
		args[CommandArg(key)] = text
	}
	key, _ := json.Marshal(args) // a map's keys in order
	return args, string(key), nil
}

// flagText is the text of one argument's value, false for one that no flag takes; list says
// whether it may be a list.
func flagText(v any, list bool) (string, bool) {
	switch v := v.(type) {
	case string, json.Number, bool:
		return fmt.Sprint(v), true
	case []any:
		items := make([]string, len(v))
		for i, item := range v {
			text, ok := flagText(item, false)
			if !list || !ok || strings.ContainsAny(text, "\r\n") {
				return "", false
			}
			items[i] = text
		}
		return strings.Join(items, "\n"), list
	}
	return "", false
}

// commandData is the JSON of the command name's result, as CommandService.Invoke gives it. The
// command has run by now: a result over what a page gets is refused with words that say so, so
// that nobody runs it again for it.
func (m *Manager) commandData(name string, res command.Result) (json.RawMessage, error) {
	js, err := res.EncodeJSON()
	if err != nil {
		m.log.Error("a page's command ran, and its result cannot be given", "command", name, "err", err)
		return nil, nil
	}
	if len(js) > MaxReadBytes {
		return nil, fmt.Errorf("%w: %w", ErrFailedPrecondition, pageapi.Errorf(pageapi.TooLarge,
			"%s ran, and its result is over the %d MiB a page gets: the page gets none of it", name, MaxReadBytes>>20))
	}
	return json.RawMessage(js), nil
}

// commandLimit bounds one page's run of the plugin command name: a little past the command's own
// timeout, so that it is the command's that ends it and says so. A show command opens a tab, in a
// page's call's time.
func (m *Manager) commandLimit(name string) time.Duration {
	m.mu.Lock()
	defer m.mu.Unlock()
	for plugin, e := range m.entries {
		cmd, ok := strings.CutPrefix(name, Prefix(plugin))
		if !ok {
			continue
		}
		for _, spec := range e.manifest.Commands {
			if spec.Name == cmd {
				return time.Duration(timeoutSeconds(spec))*time.Second + 5*time.Second
			}
		}
	}
	return m.opts.CallTime
}

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// A Claude thread and a terminal the plugin owns. Both are made the first time they are
// needed and found again after a restart (Host.Threads, Host.Terminals), so every demo
// instance (one per thread) opens the same two.

const (
	assistantTitle = "Hello assistant"
	shellTitle     = "Clock"
)

// clockArgv prints the date every two seconds.
var clockArgv = []string{"sh", "-c", "while true; do date; sleep 2; done"}

// greetingSkill is the tiny skill the assistant gets through --add-dir.
const greetingSkill = `---
name: hello-greeting
description: How the hello plugin's assistant greets. Use it whenever you are asked to say hello.
---

# Greeting

Answer in one line that starts with "Hello from the hello plugin" and says you run in
its data directory. Do not use any tools.
`

// owned keeps the plugin's assistant thread and clock terminal.
type owned struct {
	mu       sync.Mutex
	threadID string
	termID   string
}

// assistant returns the assistant thread's id, making the thread (and its skill dir) the
// first time.
func (o *owned) assistant(ctx context.Context, h *pluginsdk.Host) (string, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.threadID != "" {
		return o.threadID, nil
	}
	list, err := h.Threads(ctx)
	if err != nil {
		return "", err
	}
	for _, t := range list {
		if t.Name == assistantTitle && (o.threadID == "" || !t.Archived) {
			o.threadID = t.ID
		}
	}
	if o.threadID != "" {
		return o.threadID, nil
	}
	skills := filepath.Join(h.DataDir(), "assistant")
	file := filepath.Join(skills, ".claude", "skills", "hello-greeting", "SKILL.md")
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		return "", err
	}
	if err := os.WriteFile(file, []byte(greetingSkill), 0o644); err != nil {
		return "", err
	}
	made, err := h.CreateThread(ctx, pluginsdk.ThreadCreateParams{
		Name: assistantTitle, AddDirs: []string{skills}, Env: map[string]string{"CF_HELLO_THREAD": "1"}, Effort: "low",
	})
	if err != nil {
		return "", err
	}
	h.Log().Info("assistant thread created", "thread", made.ThreadID)
	o.threadID = made.ThreadID
	return o.threadID, nil
}

// shell returns the clock terminal's id, starting it when it is not running.
func (o *owned) shell(ctx context.Context, h *pluginsdk.Host) (string, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	list, err := h.Terminals(ctx)
	if err != nil {
		return "", err
	}
	for _, t := range list {
		if t.ID == o.termID || (o.termID == "" && t.Name == shellTitle && t.State == "running") {
			o.termID = t.ID
			return o.termID, nil
		}
	}
	made, err := h.CreateTerminal(ctx, pluginsdk.TerminalCreateParams{Argv: clockArgv, Name: shellTitle})
	if err != nil {
		return "", err
	}
	o.termID = made.TerminalID
	return o.termID, nil
}

// readShell is the read-shell command: the clock terminal's whole output (its scrollback
// and its screen). It starts the clock when it is not running.
func (o *owned) readShell(ctx context.Context, h *pluginsdk.Host, _ pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
	id, err := o.shell(ctx, h)
	if err != nil {
		return pluginsdk.CommandResult{}, err
	}
	out, err := h.ReadTerminal(ctx, pluginsdk.TerminalReadParams{ID: id, Scrollback: true})
	if err != nil {
		return pluginsdk.CommandResult{}, err
	}
	js, err := json.Marshal(map[string]any{"terminalId": id, "lines": out.Lines, "truncated": out.Truncated, "text": out.Text})
	if err != nil {
		return pluginsdk.CommandResult{}, err
	}
	return pluginsdk.CommandResult{Message: fmt.Sprintf("%s %s: %d lines\n%s", shellTitle, id, out.Lines, out.Text), JSON: js}, nil
}

// openAssistant shows the assistant thread in a tab: a plugin's page does not draw a live
// thread or terminal, it opens one.
func (o *owned) openAssistant(ctx context.Context, h *pluginsdk.Host, uctx pluginsdk.UiContext) error {
	id, err := o.assistant(ctx, h)
	if err != nil {
		return err
	}
	_, err = h.Invoke(ctx, pluginsdk.InvokeParams{Command: "thread.open", Args: map[string]string{"thread": id, "focus": "true"}, Context: uctx})
	return err
}

// openShell shows the clock terminal in a tab.
func (o *owned) openShell(ctx context.Context, h *pluginsdk.Host, uctx pluginsdk.UiContext) error {
	id, err := o.shell(ctx, h)
	if err != nil {
		return err
	}
	_, err = h.Invoke(ctx, pluginsdk.InvokeParams{Command: "terminal.open", Args: map[string]string{"terminal": id, "focus": "true"}, Context: uctx})
	return err
}

// ask sends the assistant a message.
func (o *owned) ask(ctx context.Context, h *pluginsdk.Host, text string) error {
	id, err := o.assistant(ctx, h)
	if err != nil {
		return err
	}
	return h.SendThread(ctx, pluginsdk.ThreadSendParams{ID: id, Text: text})
}

package command_test

import "github.com/alexwaumann/code-foundry/internal/command"

// inWindow is a call of the app's window, by the credential it holds.
var inWindow = command.Context{Window: true, ActiveView: "thread"}

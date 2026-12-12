# Executable plugins with packaged pages

An executable may declare a panel entry per surface. Scope stays independent
of renderer. For instance a standalone board and a linked detail can use
different documents, and either can switch to host nodes on another tab.
Hello uses its packaged comparison only on Runs. The other tabs keep their
native controls.

## What travels where

The executable selects its declared entry with `page.packaged`. Inline HTML
remains available through `ui.NewPage`. The host advertises
`view.page.packaged.v1` for the new form. `ui.NewPackagedPage` pairs a model
with a standard layout. `ui.NewPackagedView` generates a small fallback from the
title and event buttons when a full second layout would add little.

The actor validates the public `ui/` tree on start. All surfaces share one
immutable snapshot of up to 4 MiB. The usual 256 KiB budget still covers the
model, nodes and inline HTML. Each WatchSurface cursor sends the files on
entry, reconnect and reload. The shell caches them only for that stream.
GetSurface and the action index stay free of asset bytes.

Only frontend-only instances receive the direct event and host command
bridge. Executables keep their existing permissions and event handlers. A
document can request only the current view's exposed event keys. The host
resolves the action and data using the model version.

## Development and release

A watched executable reloads edits confined to public files, including
`ui/dist/`. The whole replacement tree must pass package validation before
the actor publishes it. A bad save leaves the old files and process live.
The file change wakes viewers without advancing the action version. A new
WebKit document gets the current model and the same preference and tab
bindings. Model-only updates keep the document mounted.

Manifest and source edits still build and restart. Keep a separate bundler's
inputs outside the watched folder if only the output should trigger a reload.
The Go starter stages the binary and public assets for each architecture and
runs the SDK packer on the result.

## Verification

In a scratch Wails window, a native click on Rerun reached Hello. Saving an
empty entry failed validation. Restoring it with an external 300 KiB stylesheet
changed the layout with the same PID, queued count and selected builds. A
second click queued another rerun. Switching to Overview removed the WebKit
view. Editing a backend input restarted the process. Both starter archives
contained the executable and page and passed checksum verification.

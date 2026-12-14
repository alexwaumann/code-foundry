# Plugin tabs and shared controls

A working UI 2 page fills its pane. The tab menu owns the per-tab switch
and diagnostics. The host keeps a separate recovery row on failure, even
when the document cannot answer. The old schema keeps its toolbar and
renderer switch. Standalone frontend packages still have their action
list and permission summary under Plugin details.

The active document can contribute a bounded, attributed list of actions
through [setTabMenu](../../internal/skills/files/code-foundry-plugin/reference/pages.md).
A registration and its disposer belong to one document. Picks are bound to
the visible port and revision and can carry one short-lived gesture. Host
controls, confirmation and command validation are independent of the menu.
Shots, stale mounts and parked views cannot dispatch menu actions.

The public UI library and the original PR page import the same compact
tabs and metadata fields. This includes their dark, container and selected
styles in the SDK build. Direct WebKit documents need both the theme slots
and the corresponding native appearance. Otherwise CSS media queries can
still follow macOS when the app has chosen the other theme.

Check a standalone surface, a PR provider and an editable copy. In both
the strip and rail check the context menu, switching back, failure and
Retry. Compare light and dark, including a live change and offscreen
captures. Exercise navigation with arrow keys and Home and End.

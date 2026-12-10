/**
 * Mock-only commands a page's bridge test reads (docs/notes/bridge-2-gui.md): `thread.wait` for
 * its listing. thread.list is the lifecycle area's (mock/areas/threadLifecycle.ts).
 */
export function bridgeCommands() {
  return [
    // Listed for the bridge's read-only check; server.ts holds the call itself (holdWait).
    {
      cmd: { name: "thread.wait", noPalette: true, title: "Wait for Thread", category: "Thread", description: "Wait for a thread to settle", keybindings: [], readOnly: true, args: [] },
      when: () => true,
      run: () => Promise.resolve({ message: "", resultJson: "" }),
    },
  ];
}

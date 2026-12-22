# An action always tells how it ended (2026-12-22)

A user presses Merge in a page and closes the tab, or goes to another. The page can no longer say
that GitHub refused. #1343 fixed that for a plugin's hidden tab (`pr-preview.md`, "An action whose
page was left"). This is the rest: a tab that is closed, and trusted HTML pages.

## The rule

A question and a read end with their page. An action that the daemon has begun goes on, and
`tellEnd` (`stores/leftAction.ts`) says how it ended: why it failed, or its message. It says nothing
for the user's no, for a question that was taken back, or for a success without words. The page
still hears `cancelled` if it is there to hear anything. "Left" is of one call and not of the page: the next
version of a page, or its next document, has its own calls, and those answer it as ever.

| Where | What it was | What it is |
| --- | --- | --- |
| `Manager.CallFrontend` | the page's end cancelled every call | only a read |
| `Manager.RequestPageBackend` | a reply was dropped as "the page changed" though the plugin had done it | the reply |
| `PageService.InvokeArtifactAction` | an edit of the file made "refused" of an action that was done | its message, without data or handover |
| `PluginPageBody`, `ArtifactResources`, `bridgeHost` | closing aborted the call | the window waits for it, then `tellEnd` |
| `runPageAction` (`cfView.act`) | a refusal after the tab was closed was dropped | a toast with the action's label |

## Decisions

- **An action also survives its plugin.** Turning a plugin off and updating it look the same to a
  call, and half a merge helps nobody. An action has 15 seconds at most.
- **Ending a page's trust still stops its action.** That is a promise to the user
  (`ARCHITECTURE.md`, "Whether a page is trusted") and it stays. The toast then says that the page is no longer trusted.
- **A plugin's own backend (`request`) follows the rule.** The host cannot know whether one changes
  anything, but takes it only after a click, like an action, and the plugin was never told to stop:
  only the answer was lost. It has no message, so only a failure shows, in the plugin's words.
- **`cf.run` with `wait` ends with its page.** It can wait for hours, and `action.run` stops the run
  when nobody waits any more, as it says of itself.
- **One toast.** A git operation and a saved file (`file.export`) have their own, so `cf.run` leaves
  those out, and commands that never toast a success in the app do not here (`showsItself`).
- **A page's own `signal` still cancels.** That is the page giving up, not the user leaving.

## Gotchas

- `bridgeHost.stopAll` closes the frame's resources before it ends its calls one by one. Ended one
  by one, each looks like a call that the page gave up on, which aborts it.
- `endAction` asks nobody once its page has gone. It used to go through the frame's question gate
  first, which could refuse with "asking too often", and that would now be a toast.

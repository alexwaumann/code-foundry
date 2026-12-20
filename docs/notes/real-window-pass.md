# A pass over the real window

The checks that no browser test can make, done in the real window with `gui-drive` (`gui-drive.md`).
What was wrong and is fixed:

- **The caret after a request that fills the prompt.** "Ask Claude" on a page whose thread is not on
  screen mounts the prompt with the request already in it. The editor starts with its caret before
  the text, so what the user typed next landed in front of the request. The first focus of a prompt
  now puts the caret after its text (`PromptEditor.tsx`). A prompt that had the keyboard before keeps
  its caret where it was.
- **A shared default could not be set by hand.** See `keybinding-reset-default.md`.
- **Input that did not arrive was not noticed.** See `gui-drive.md`, "Input".

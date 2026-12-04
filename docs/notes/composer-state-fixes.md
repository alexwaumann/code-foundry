# Composer state kept in step (fuzz fixes, 2026-12-04)

Four composer bugs from a fuzz pass, all in the GUI: state that went stale when something
other than typing changed it.

## What changed

* **Two views of one thread** (`stores/cite.ts`). The cite target and the timeline handle were
  one slot per key: a second view of a thread (the Needs you popup's inline thread, a plugin's
  thread node, the floating composer) overwrote the pane's, and closing it deleted the key, so
  the pane's Cite Save inserted nothing and Find's Enter did not scroll until the tab was opened
  again. Each key now keeps every registration and the newest answers; an unregister removes
  exactly its own registration (boxed, so one value registered twice goes one at a time).
  Newest-wins, not a "primary" flag: the popup is modal and on top while open, so the view the
  user acts in is the newest. A plugin's thread node beside the pane keeps today's behaviour
  (the newer mount answers while both show).
* **Dictation in an empty New thread tab** (`useComposerDictation`, `Composer.tsx`). The client
  id was `<draftKey>@<useId>`; the first phrase starts the tab's draft, the key becomes
  `draft:<id>`, the registration effect re-ran and its cleanup stopped the session without a
  flush. The New thread composer now passes a constant `clientKey` ("compose"); `useId` keeps
  ids unique. A project switch in the heading no longer stops dictation either. Same root, a
  second symptom, reproduced: Send while listening in an empty tab flushed the phrase (which
  started the draft) and then sent from the old target, leaving the new draft holding the sent
  text. The send after the flush reads the latest target from a ref.
* **A send with a chip's comment edit open** (`stores/citeComment releaseEdit`,
  `sendThreadDraft`). Sending does not save the comment (the decision in `citations.md`
  stands). After a successful send the edit, whose chip went with the draft, becomes a comment
  on a new quote of the same passage, text kept; Save makes a chip for the next message. An
  edit hanging over the chip (quote not in the thread) closes: there is nowhere to draw it, so
  its text is lost (the one known loss). `saveComment` on an edit whose chip is gone (any other
  way: the thread removed) makes a new chip from what was typed instead of dropping it.
* **Draft bookkeeping in a New thread tab** (`ComposeTab.tsx`, `stores/promptHistory.ts`).
  `composerTextChanged` was called only from the editor's `onChange` and an attachments
  observer; store writes reach the editor with `emitUpdate: false`. Now: a draft's own key
  (`draft:<id>`) is observed for text changes (a project switch dropping tags relabels or clears
  the row); a picked prompt (Up picker, palette Prompts page, both via `insertPrompt`) announces
  itself through `onPromptInserted`, and the tab whose store key it is starts its draft.

## Gotchas

* Never observe an empty tab's target key: the welcome prefill, the No project text moving
  between spaces and a second empty composer on the same target all write it without the user.
* Two empty compose tabs on one target share the key, so a picked prompt would start two
  drafts. Only the window's focused tab (`focusedTab`) takes a pick into an empty composer; the
  Up picker's composer has the keyboard, and the palette inserts into the focused tab's key.
* Typing now reaches `composerTextChanged` twice in a draft tab (onChange, then the observer):
  the second only resets the same debounce.
* Seen in the code, not fixed (out of scope, not checked in the app): the palette's Prompts page inserts into a draft tab's target
  key, not its `draft:<id>` key (`activeDraftKey` builds the key from the selection, which has
  no draft), so the pick does not show in a tab that already holds a draft.

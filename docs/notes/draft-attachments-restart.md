# A draft's attachments survive a restart

A user restarted the app for an update: the draft's text, quotes and picks came back, but its
attachment chips showed "(removed)" and the files were gone. The composer kept attachments in
memory only.

## What is kept

- Every attachment is saved on the daemon the moment it is attached. Dropped and native-picked
  paths were staged at once already; pasted and browser-picked files are now staged in the
  background (`stageSoon` in stores/compose.ts), quietly. A PDF is staged after pdf.js counted
  it, so the page hint sent with it, the inline cap and the "page by page" notice stay exact
  (`settlePdf` only removes an attachment not staged yet; staging after the count keeps that).
- The stored document (`code-foundry.shellDrafts`) gains `attachments` in each `DraftRecord`:
  `{ id, path, name, type, size, kind, pages }` per staged attachment, every one of the draft's,
  a chip in the text or not (a deleted chip's tile stays so Undo restores it). Never the bytes,
  and no other browser storage. `v` stays 1: an older document reads as no attachments, and
  malformed records (bad id, empty path, wrong kind or size, pages not a positive integer, a
  repeated id) are dropped one by one.
- Attachment-only drafts: the first file attached to an empty compose tab starts a draft
  (ComposeTab calls `composerTextChanged` when its draft's attachment count changes, since an
  attachment into an empty prompt inserts no chip and no text change), labelled by the first
  attachment's name (`labelOf`), and taking the last one away clears it, as deleting the text
  does. Such a draft is stored with text `""`; `readStored` keeps an empty text only when its
  record has attachments. An older window drops it. Picks alone are still no draft.
- An attachment not staged yet is not written; the draft's record follows once it is (the
  stage's patch is a compose store change, which persists).

## Putting back

- `startComposerDrafts` rebuilds the attachments synchronously from the records
  (`restoreAttachments`): `file` and `url` are null, everything else is there, so the chip and
  tile render, the draft is not empty, and a send can go at once with the staged paths.
- `DraftAttachment` gained `name`, `type` and `size`, and `file` / `url` became nullable: every
  reader of the name and size uses the fields, never `file`. A tile without bytes shows the
  image icon on the muted ground (as a PDF without its thumbnail shows its icon); the chip shows
  its icon and the default tint. No animation.
- The bytes are read back (`readAttachmentFile`, uncached like a dropped path's read-back: the
  draft keeps its own `File`) only while a composer shows the draft: `useDraftAttachmentBytes`
  in the tiles component, which every composer (new-thread, thread, floating) renders. It runs
  again when the health store goes back to "ok", so a connection error is retried then.
- Ids: a restored attachment keeps its id so the text's chips still name it, and the module
  counter skips past every restored `a<n>`. An id another draft already has (a draft being
  started is under two keys for a moment, so a document can hold the same id twice) gets a new
  one and the text's chips are rewritten (`remapAttachmentChips`).

## Gone files and the daemon unreachable

- Only ReadAttachment's NotFound / InvalidArgument (readAttachment resolving null) counts as
  gone: the attachment leaves every draft holding it, its chip stays and shows as removed, and
  the notice is the app's existing wording, now one helper (`notStagedNotice`, lib/compose.ts)
  shared with the setup's Edit and the thread's Edit: "<name>: no longer staged; attach it
  again". A connection error changes nothing.
- A send first reads the bytes of restored attachments not read yet (`stageForSend`): one gone
  stops the send (nothing goes out, the draft idle with the notice), so a message never leaves
  without what the user saw attached. A connection error there fails the send like any send.
- A staged file can also go while its draft sits open for days. The daemon refuses the whole
  send (`attachment "<path>" is not a staged attachment`); `refusedAttachments` maps that path
  back: one whose bytes are here is unstaged so the next send stages it anew (the error line
  says "send again"), one without leaves with the notice.
- A paste while the daemon is unreachable stays in memory unsaved; it is staged when the health
  store goes back to "ok", else on send as before. No notice or error while editing.

## Restart and quit

- stores/beforeRestart.ts: hooks run before `app.restart`, `app.relaunch` or `daemon.restart`
  (stores/commands.ts `invokeConfirmed`, which the palette, keys, menus and the old-daemon
  notice go through) and before the update dialog's Restart Now (stores/update.ts, which calls
  `invokeCommand` directly). The drafts register `saveComposerDrafts`: wait for the stages under
  way (`settleStaging`, at most SAVE_WAIT_MS, 3 s) and write the document at once.
- `pagehide` writes the document at once too (a window closed or reloaded inside the 250 ms
  persist pause). It cannot wait for a stage; a quit from the native menu is that case.

## Not done

- No daemon change: staged files still go after 7 days, a discarded draft's files wait for that.
- An attachment-only draft whose every file is gone becomes empty and is cleared like any
  emptied draft (its notice goes with it).

## Gotchas

- The background stage's promise and the send's are one (`stages`, by attachment id): a send
  while it runs waits for it; a failed one is not retried by that send (the send fails with
  the error, the next send stages again).
- compose.ts keeps module state (stages, counting PDFs, reads under way). Tests that leave a
  stage pending leak it into `settleStaging` of the next test: composeStaging.test.ts resolves
  what is left in afterEach.
- A test or mock never resolving pdf.js leaves the PDF's background chain pending for ever;
  real pdf.js resolves or rejects.
- The mock serves the scripted thread's PNG for any staged image path, so a restored tile in
  the mock is that image, not the one pasted. `POST /__mock/attachments/read-hold` holds reads
  (the loading state for screenshots).

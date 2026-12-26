import type { ReactNode } from "react";
import { MessageSquareText, TriangleAlert } from "@cf/icons";
import { Button } from "@cf/ui";
import { useResource, type FileAsk, type UnsavedTextState } from "@cf/view";
import { askerOf, plainLine } from "./ask.js";
import { formatChord } from "./format.js";

/** The header's word for the editor: "Unsaved" with a dot, "Editing", or "New file" while no file is behind it. */
export function EditStatus({ unsaved, creating }: { unsaved: boolean; creating: boolean }) {
  return <span className="edit-status text-caption-sm">{unsaved && <span className="dot" aria-hidden />}{creating ? "New file" : unsaved ? "Unsaved" : "Editing"}</span>;
}

/** The setting that holds the app's Save File chord, which the user can change. */
const SAVE_CHORD = { keys: ["keybindings.file.write"] };

/** The Save File chord, on the button that it presses. Nothing while it is unbound. Not part of the button's name, which stays what it does. */
function SaveChord() {
  const value = useResource("settings.get", SAVE_CHORD, { select: ["items.value"] }).data?.items[0]?.value;
  const chord = typeof value === "string" ? formatChord(value) : "";
  return chord ? <span className="chord" aria-hidden>{chord}</span> : null;
}

/**
 * Discard and Save, off while there is nothing to drop or save, or a save is on its way. A file
 * that went can be dropped with nothing typed too: there is nothing else to do with it. Save
 * shows the chord, unless a thread's request has it (`chord` off).
 */
export function EditButtons({ unsaved, gone, busy, chord, onDiscard, onSave }: { unsaved: boolean; gone: boolean; busy: boolean; chord: boolean; onDiscard: () => void; onSave: () => void }) {
  return <span className="edit-buttons">
    <Button variant="ghost" size="xs" disabled={!(unsaved || gone) || busy} onClick={onDiscard}>Discard</Button>
    <Button size="xs" disabled={!unsaved || busy} onClick={onSave}>Save{chord && <SaveChord />}</Button>
  </span>;
}

function Band({ tone, role = "status", children }: { tone: "warning" | "error"; role?: "status" | "alert"; children: ReactNode }) {
  return <div className={`band ${tone} text-caption-sm`} role={role}><TriangleAlert aria-hidden />{children}</div>;
}

/**
 * The file moved on from the version the text is typed over. Reload takes what is there now,
 * when that is text to edit; Overwrite writes the text over it, or makes a deleted file again
 * (Discard gives up on it).
 */
export function ConflictBand({ conflict, busy, onReload, onOverwrite }: { conflict: UnsavedTextState["conflict"] & string; busy: boolean; onReload: () => void; onOverwrite: () => void }) {
  return <Band tone="warning">
    <span className="grow">{conflict === "deleted" ? "Deleted on disk" : conflict === "uneditable" ? "Changed on disk: now too large or not text" : "Changed on disk"}</span>
    {conflict === "changed" && <Button variant="ghost" size="xs" disabled={busy} onClick={onReload}>Reload</Button>}
    <Button variant="outline" size="xs" disabled={busy} onClick={onOverwrite}>Overwrite</Button>
  </Band>;
}

/** Another tab or window handed in newer text of the file, which Code Foundry keeps. */
export function BehindBand({ busy, onTake, onKeep }: { busy: boolean; onTake: () => void; onKeep: () => void }) {
  return <Band tone="warning">
    <span className="grow">Another tab has newer unsaved edits</span>
    <Button variant="ghost" size="xs" disabled={busy} onClick={onTake}>Use theirs</Button>
    <Button variant="outline" size="xs" disabled={busy} onClick={onKeep}>Keep mine</Button>
  </Band>;
}

/** Why a save, a hand-in or a discard did not go through, whole. What was typed is still there. */
export function FailedBand({ message }: { message: string }) {
  return <Band tone="error" role="alert"><span className="grow wraps">{message}</span></Band>;
}

/**
 * A thread asked the user to edit the file. Its name and note are the model's text, which anyone's
 * input can have written, so neither may pass for the app's or push the buttons away: the name is
 * quoted and cut, the note is a quotation, both are plain text, and the facts and the note share a
 * box that scrolls. The facts come first, so that a note cannot push them out of it.
 */
export function RequestBand({ ask, facts, canTell, onTell, onDismiss }: { ask: FileAsk; facts: readonly string[]; canTell: boolean; onTell: () => void; onDismiss: () => void }) {
  const note = plainLine(ask.note);
  return <div className="request" role="status">
    <MessageSquareText aria-hidden />
    <div className="grow">
      <p className="text-caption-sm asker">{askerOf(ask.threadName)} asked you to edit this file</p>
      {(note || facts.length > 0) && <div className="details-box">
        {facts.map((fact) => <p key={fact} className="text-caption fact">{fact}</p>)}
        {note && <blockquote className="text-caption">{note}</blockquote>}
      </div>}
      <div className="actions">
        <Button variant="ghost" size="xs" onClick={onDismiss}>Dismiss</Button>
        <Button size="xs" disabled={!canTell} onClick={onTell}>Save and tell thread<SaveChord /></Button>
      </div>
    </div>
  </div>;
}

import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { MessageSquareText, TriangleAlert } from "@cf/icons";
import { Button } from "@cf/ui";
import { useResource } from "@cf/view";
import { askerOf, plainLine } from "./ask.js";
import { formatChord } from "./format.js";
/** The header's word for the editor: "Unsaved" with a dot, "Editing", or "New file" while no file is behind it. */
export function EditStatus({ unsaved, creating }) {
    return _jsxs("span", { className: "edit-status text-caption-sm", children: [unsaved && _jsx("span", { className: "dot", "aria-hidden": true }), creating ? "New file" : unsaved ? "Unsaved" : "Editing"] });
}
/** The setting that holds the app's Save File chord, which the user can change. */
const SAVE_CHORD = { keys: ["keybindings.file.write"] };
/** The Save File chord, on the button that it presses. Nothing while it is unbound. Not part of the button's name, which stays what it does. */
function SaveChord() {
    const value = useResource("settings.get", SAVE_CHORD, { select: ["items.value"] }).data?.items[0]?.value;
    const chord = typeof value === "string" ? formatChord(value) : "";
    return chord ? _jsx("span", { className: "chord", "aria-hidden": true, children: chord }) : null;
}
/**
 * Discard and Save, off while there is nothing to drop or save, or a save is on its way. A file
 * that went can be dropped with nothing typed too: there is nothing else to do with it. Save
 * shows the chord, unless a thread's request has it (`chord` off).
 */
export function EditButtons({ unsaved, gone, busy, chord, onDiscard, onSave }) {
    return _jsxs("span", { className: "edit-buttons", children: [_jsx(Button, { variant: "ghost", size: "xs", disabled: !(unsaved || gone) || busy, onClick: onDiscard, children: "Discard" }), _jsxs(Button, { size: "xs", disabled: !unsaved || busy, onClick: onSave, children: ["Save", chord && _jsx(SaveChord, {})] })] });
}
function Band({ tone, role = "status", children }) {
    return _jsxs("div", { className: `band ${tone} text-caption-sm`, role: role, children: [_jsx(TriangleAlert, { "aria-hidden": true }), children] });
}
/**
 * The file moved on from the version the text is typed over. Reload takes what is there now,
 * when that is text to edit; Overwrite writes the text over it, or makes a deleted file again
 * (Discard gives up on it).
 */
export function ConflictBand({ conflict, busy, onReload, onOverwrite }) {
    return _jsxs(Band, { tone: "warning", children: [_jsx("span", { className: "grow", children: conflict === "deleted" ? "Deleted on disk" : conflict === "uneditable" ? "Changed on disk: now too large or not text" : "Changed on disk" }), conflict === "changed" && _jsx(Button, { variant: "ghost", size: "xs", disabled: busy, onClick: onReload, children: "Reload" }), _jsx(Button, { variant: "outline", size: "xs", disabled: busy, onClick: onOverwrite, children: "Overwrite" })] });
}
/** Another tab or window handed in newer text of the file, which Code Foundry keeps. */
export function BehindBand({ busy, onTake, onKeep }) {
    return _jsxs(Band, { tone: "warning", children: [_jsx("span", { className: "grow", children: "Another tab has newer unsaved edits" }), _jsx(Button, { variant: "ghost", size: "xs", disabled: busy, onClick: onTake, children: "Use theirs" }), _jsx(Button, { variant: "outline", size: "xs", disabled: busy, onClick: onKeep, children: "Keep mine" })] });
}
/** Why a save, a hand-in or a discard did not go through, whole. What was typed is still there. */
export function FailedBand({ message }) {
    return _jsx(Band, { tone: "error", role: "alert", children: _jsx("span", { className: "grow wraps", children: message }) });
}
/**
 * A thread asked the user to edit the file. Its name and note are the model's text, which anyone's
 * input can have written, so neither may pass for the app's or push the buttons away: the name is
 * quoted and cut, the note is a quotation, both are plain text, and the facts and the note share a
 * box that scrolls. The facts come first, so that a note cannot push them out of it.
 */
export function RequestBand({ ask, facts, canTell, onTell, onDismiss }) {
    const note = plainLine(ask.note);
    return _jsxs("div", { className: "request", role: "status", children: [_jsx(MessageSquareText, { "aria-hidden": true }), _jsxs("div", { className: "grow", children: [_jsxs("p", { className: "text-caption-sm asker", children: [askerOf(ask.threadName), " asked you to edit this file"] }), (note || facts.length > 0) && _jsxs("div", { className: "details-box", children: [facts.map((fact) => _jsx("p", { className: "text-caption fact", children: fact }, fact)), note && _jsx("blockquote", { className: "text-caption", children: note })] }), _jsxs("div", { className: "actions", children: [_jsx(Button, { variant: "ghost", size: "xs", onClick: onDismiss, children: "Dismiss" }), _jsxs(Button, { size: "xs", disabled: !canTell, onClick: onTell, children: ["Save and tell thread", _jsx(SaveChord, {})] })] })] })] });
}

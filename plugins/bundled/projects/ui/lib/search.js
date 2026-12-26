import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Button, Input, Kbd, Popover, PopoverAnchor, PopoverContent, Tip, cn } from "@cf/ui";
import { X } from "@cf/icons";
import { view } from "@cf/view";
import { SectionHeader } from "./bits.js";
import { useIncludeSetting } from "./data.js";
import { effectivePatterns, fileCount, includeChange, typedPattern } from "./model.js";
const PLACEHOLDER = "Add a pattern, like *.local.json or scratch/";
/** A burst of keystrokes asks once. */
const DEBOUNCE_MS = 100;
/** About eight show, the rest scroll. */
const LIMIT = 20;
const pattern = (s) => (s.dir ? `${s.path}/` : s.path);
/** One pattern: monospace, its badge, and × at the right. */
function PatternRow({ pattern, badge, disabled, onRemove, className }) {
    return (_jsxs("div", { className: cn("flex min-h-9 items-center gap-2.5 px-3 py-1", className), children: [_jsx("code", { className: "min-w-0 truncate text-code text-cf-text", children: pattern }), badge !== undefined && _jsx("span", { className: "shrink-0 rounded-sm border border-cf-border px-1 text-caption-sm text-cf-text-muted", children: badge }), _jsx(Tip, { label: "Remove", children: _jsx(Button, { type: "button", variant: "ghost", size: "icon-xs", className: "ml-auto text-cf-text-muted", "aria-label": `Remove ${pattern}`, disabled: disabled, onClick: onRemove, children: _jsx(X, {}) }) })] }));
}
function ErrorLine({ message, className }) {
    if (!message)
        return null;
    return _jsx("p", { className: cn("text-caption break-words text-cf-error-text", className), role: "alert", children: message });
}
/** A suggestion's path (a folder's with "/"), the letters the text matched bold. */
function MatchedPath({ s }) {
    const chars = Array.from(s.path);
    const hits = new Set(s.pathPositions);
    const out = [];
    let runText = "";
    let hit = false;
    const flush = (i) => {
        if (runText === "")
            return;
        out.push(hit ? _jsx("b", { className: "font-semibold text-cf-text", children: runText }, i) : runText);
        runText = "";
    };
    chars.forEach((c, i) => {
        const h = hits.has(i);
        if (h !== hit) {
            flush(i);
            hit = h;
        }
        runText += c;
    });
    flush(chars.length);
    return (_jsxs("code", { className: "min-w-0 truncate text-code text-cf-text-secondary", children: [out, s.dir ? "/" : ""] }));
}
const NOTHING = { answered: null, items: [], textFiles: 0, textFilesCapped: false, textError: "", error: "" };
/**
 * The ignored entries for the text while `open`: asked again after a pause in typing (a newer text
 * or a closed field aborts the ask out), and on `rev` (the patterns changed, so `included` did). The
 * last answer stays until the next lands.
 */
function useSuggestions(project, text, open, rev) {
    const [found, setFound] = useState(NOTHING);
    useEffect(() => {
        if (!open)
            return;
        const ctl = new AbortController();
        const timer = setTimeout(() => {
            void view.read("file.ignored", { project, text, limit: LIMIT }, { signal: ctl.signal }).then((r) => {
                if (ctl.signal.aborted)
                    return;
                if (!r.ok) {
                    setFound({ ...NOTHING, answered: text, error: r.error });
                    return;
                }
                const d = r.data;
                setFound({
                    answered: text,
                    items: d.items.map((s) => ({ path: s.path, dir: s.dir, fileCount: s.fileCount, fileCountCapped: s.fileCountCapped, included: s.included, pathPositions: s.pathPositions })),
                    textFiles: d.textFiles,
                    textFilesCapped: d.textFilesCapped,
                    textError: d.textError ?? "",
                    error: "",
                });
            });
        }, DEBOUNCE_MS);
        return () => {
            clearTimeout(timer);
            ctl.abort();
        };
    }, [project, text, open, rev]);
    return found;
}
/**
 * The add field: while it has the keyboard, a popover of the project's ignored entries (file.ignored:
 * folders with their file counts, the typed letters bold, ones already included marked and not
 * pickable) and the typed text's own file count at the field's right. ↑↓ pick a suggestion (or, with
 * text, the text itself). Enter adds to this project, ⌘Enter for every project. Escape closes the
 * popover, then clears the text. While the popover is open the field keeps room below itself, so
 * that it opens under the field instead of over the list.
 */
function AddField({ project, rev, busy, disabled, onAdd }) {
    const [text, setText] = useState("");
    const [focused, setFocused] = useState(false);
    const [dismissed, setDismissed] = useState(false);
    const [pick, setPick] = useState(null);
    const [addError, setAddError] = useState(null);
    const anchorRef = useRef(null);
    const roomRef = useRef(null);
    const listId = useId();
    const open = focused && !dismissed;
    useEffect(() => {
        if (open)
            roomRef.current?.scrollIntoView({ block: "nearest" });
    }, [open]);
    const found = useSuggestions(project, text, open, rev);
    const suggestions = found.items;
    const pickable = useMemo(() => suggestions.filter((s) => !s.included).map((s) => s.path), [suggestions]);
    // The rows answer this text, not an older one still on screen.
    const current = found.answered === text;
    const typed = text.trim();
    const begun = current ? (suggestions.find((s) => !s.included && pattern(s).startsWith(typed))?.path ?? null) : null;
    const picked = pick?.text === text && (pick.path === null || pickable.includes(pick.path)) ? pick.path : begun;
    const move = (by) => {
        const order = typed === "" ? pickable : [null, ...pickable];
        if (order.length === 0)
            return;
        const at = order.indexOf(picked);
        setPick({ text, path: order[(at + by + order.length) % order.length] ?? null });
    };
    const add = (scope, path) => {
        if (busy || disabled)
            return;
        const s = path === null ? undefined : suggestions.find((x) => x.path === path);
        let value;
        if (s)
            value = pattern(s);
        else {
            const t = typedPattern(text);
            if (t.error) {
                setAddError(t.error);
                return;
            }
            if (t.pattern === "")
                return;
            value = t.pattern;
        }
        void onAdd(value, scope).then((err) => {
            setAddError(err);
            if (err === null) {
                setText("");
                setPick(null);
            }
        });
    };
    const textError = typed !== "" && current ? found.textError : "";
    const count = typed !== "" && current && !found.error && !found.textError ? `matches ${fileCount(found.textFiles, found.textFilesCapped)}` : "";
    const optionId = (path) => `${listId}-${String(suggestions.findIndex((s) => s.path === path))}`;
    return (_jsxs("div", { className: "flex flex-col gap-1.5", children: [_jsxs(Popover, { open: open, children: [_jsx(PopoverAnchor, { asChild: true, children: _jsxs("div", { ref: anchorRef, className: "relative", children: [_jsx(Input, { value: text, role: "combobox", "aria-label": "Add a pattern", "aria-expanded": open, "aria-controls": listId, "aria-autocomplete": "list", "aria-activedescendant": open && picked !== null ? optionId(picked) : undefined, placeholder: PLACEHOLDER, disabled: disabled, spellCheck: false, autoCapitalize: "off", autoCorrect: "off", className: "text-code", style: count ? { paddingRight: `calc(${String(count.length)}ch + 1.5rem)` } : undefined, onFocus: () => setFocused(true), onBlur: () => {
                                        setFocused(false);
                                        setDismissed(false);
                                    }, onChange: (e) => {
                                        setText(e.target.value);
                                        setDismissed(false);
                                        setAddError(null);
                                    }, onKeyDown: (e) => {
                                        if (e.nativeEvent.isComposing)
                                            return;
                                        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                                            e.preventDefault();
                                            if (!open)
                                                setDismissed(false);
                                            else
                                                move(e.key === "ArrowDown" ? 1 : -1);
                                            return;
                                        }
                                        if (e.key === "Escape") {
                                            if (e.defaultPrevented || text === "")
                                                return;
                                            e.preventDefault();
                                            e.stopPropagation();
                                            setText("");
                                            setAddError(null);
                                            return;
                                        }
                                        if (e.key !== "Enter" || e.shiftKey || e.altKey || e.ctrlKey)
                                            return;
                                        e.preventDefault();
                                        e.stopPropagation();
                                        add(e.metaKey ? "all" : "project", open ? picked : null);
                                    } }), count && _jsx("span", { className: "text-count pointer-events-none absolute text-caption", children: count })] }) }), _jsxs(PopoverContent, { className: "suggestions p-0", onOpenAutoFocus: (e) => e.preventDefault(), onCloseAutoFocus: (e) => e.preventDefault(), onEscapeKeyDown: () => setDismissed(true), onInteractOutside: (e) => {
                            if (e.target instanceof Node && anchorRef.current?.contains(e.target))
                                e.preventDefault();
                            else
                                setDismissed(true);
                        }, 
                        // The field keeps the keyboard.
                        onMouseDown: (e) => e.preventDefault(), children: [_jsxs("div", { id: listId, role: "listbox", "aria-label": "Ignored in this project", className: "max-h-64 overflow-y-auto py-1", children: [_jsx("div", { role: "presentation", className: "px-3 pt-1 pb-0.5 text-caption-sm", children: "Ignored in this project" }), found.error && _jsxs("p", { className: "px-3 py-1.5 text-caption text-cf-error-text", children: ["Cannot list ignored files: ", found.error] }), !found.error && found.answered !== null && suggestions.length === 0 && (_jsx("p", { className: "px-3 py-1.5 text-caption", children: found.answered === "" ? "Nothing is ignored in this project." : "No ignored file or folder matches. Enter adds the pattern as typed." })), suggestions.map((s, i) => {
                                        const on = picked === s.path;
                                        return (_jsxs("div", { id: `${listId}-${String(i)}`, role: "option", "aria-selected": on, "aria-disabled": s.included || undefined, className: cn("mx-1 flex h-7 items-center gap-2.5 rounded-md px-2", on && "bg-cf-control-hover", s.included ? "opacity-60" : "cursor-pointer"), onPointerMove: () => {
                                                if (!s.included && !on)
                                                    setPick({ text, path: s.path });
                                            }, onClick: (e) => {
                                                if (!s.included)
                                                    add(e.metaKey ? "all" : "project", s.path);
                                            }, children: [_jsx(MatchedPath, { s: s }), _jsx("span", { className: "ml-auto shrink-0 text-caption", children: s.included ? "included" : s.dir ? fileCount(s.fileCount, s.fileCountCapped) : "file" })] }, s.path));
                                    })] }), _jsxs("div", { className: "flex items-center gap-3 border-t px-3 py-1.5 text-caption-sm", children: [_jsxs("span", { className: "flex items-center gap-1", children: [_jsx(Kbd, { size: "sm", children: "\u23CE" }), " add to this project"] }), _jsxs("span", { className: "flex items-center gap-1", children: [_jsx(Kbd, { size: "sm", children: "\u2318" }), _jsx(Kbd, { size: "sm", children: "\u23CE" }), " add for all projects"] })] })] })] }), _jsx(ErrorLine, { message: addError ?? (textError || null) }), open && _jsx("div", { ref: roomRef, "aria-hidden": true, className: "h-80 shrink-0" })] }));
}
/** Said if a press gets through while a list is unknown (the field is disabled then). */
const UNKNOWN = "the include patterns have not been read yet";
/**
 * A git project's Search section: the include patterns, the setting's first with "all projects" (×
 * there edits the setting, for every project), then the project's own; and the add field.
 */
export function IncludeSearch({ p }) {
    const read = useIncludeSetting();
    const setting = read.list;
    const own = Array.isArray(p.includeIgnored) ? p.includeIgnored : undefined;
    // Nothing is written from a list that is not known: the field and the × wait for both.
    const known = setting !== undefined && own !== undefined;
    const rows = useMemo(() => effectivePatterns(setting ?? [], own ?? []), [setting, own]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    // A list is its items with commas between them, "" for none.
    const write = async (scope, next) => {
        setBusy(true);
        const r = scope === "all"
            ? await view.invoke("settings.set", { key: ["files.include_ignored"], value: [next.join(",")] })
            : await view.invoke("project.edit", { project: p.id, includeIgnored: next.join(",") });
        setBusy(false);
        // The refusal shows under the list, as the app's own section shows it.
        return r.ok ? null : r.error;
    };
    const remove = (pattern, scope) => {
        const change = includeChange("remove", pattern, scope, setting, own);
        if (typeof change !== "string")
            void write(scope, change.next).then(setError);
    };
    const add = (pattern, scope) => {
        setError(null);
        const change = includeChange("add", pattern, scope, setting, own);
        if (change === "unknown")
            return Promise.resolve(UNKNOWN);
        return change === "nothing" ? Promise.resolve(null) : write(scope, change.next);
    };
    return (_jsxs("div", { children: [_jsx(SectionHeader, { label: "Search" }), _jsx("p", { className: "search-lead text-caption", children: "Git-ignored files to include in Go to File, @ in the prompt and text search. Everything else ignored stays out." }), rows.length > 0 && (_jsx("div", { className: "include-list overflow-hidden rounded-lg border bg-cf-surface", children: rows.map((r, i) => (_jsx(PatternRow, { pattern: r.pattern, ...(r.scope === "all" ? { badge: "all projects" } : {}), disabled: busy || !known, className: i > 0 ? "border-t" : undefined, onRemove: () => remove(r.pattern, r.scope) }, r.pattern))) })), _jsx(ErrorLine, { message: error, className: "mb-1.5" }), _jsx(AddField, { project: p.id, rev: rows.map((r) => r.pattern).join("\n"), busy: busy, disabled: !known, onAdd: add }), read.error && _jsx(ErrorLine, { message: `Patterns can be added or removed once the setting can be read: ${read.error}`, className: "mt-1.5" })] }));
}

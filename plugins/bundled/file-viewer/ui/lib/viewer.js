import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { File, FileAudio, FileCode, FileImage, FileQuestion, FileText, FileVideo, FileX, Folder, TriangleAlert } from "@cf/icons";
import { Button } from "@cf/ui";
import { Code, useDraft, useResource, useSharedPreference } from "@cf/view";
import { Comment } from "./comment.js";
import { ago, countLines, formatSize } from "./format.js";
import { Header } from "./header.js";
import { kindOf } from "./kinds/index.js";
import { fileName, shownFolder } from "./paths.js";
import { MIB } from "./reading.js";
import { Notice, State } from "./states.js";
import { open, useAct } from "./useAct.js";
import { useAddress, useText } from "./useFile.js";
const icons = { image: FileImage, pdf: FileText, audio: FileAudio, video: FileVideo };
/** The kinds whose source the reader chose, for every file. */
const none = {};
function useNow() {
    const [now, setNow] = useState(Date.now);
    useEffect(() => {
        const tick = setInterval(() => setNow(Date.now()), 30_000);
        return () => clearInterval(tick);
    }, []);
    return now;
}
/** One file. It is drawn anew for another one. */
export function Viewer({ model, path, location }) {
    const { data: file, error } = useResource("file.stat", { path });
    if (!file)
        return error ? _jsx(State, { icon: TriangleAlert, title: "Cannot read the file", detail: error }) : null;
    return _jsx(Shown, { model: model, path: path, location: location, file: file, error: error ?? "" });
}
function Shown({ model, path, location, file, error }) {
    const now = useNow();
    const kind = useMemo(() => kindOf(file), [file]);
    const [wrap, setWrap] = useSharedPreference("wrap", false);
    const [sources, setSources] = useSharedPreference("source", none);
    // A line is in the source. The reader can still leave it for the kind's own look.
    const [left, setLeft] = useDraft("leftLine", null);
    const toLine = !!location && left !== location.seq && !kind?.keepsLook;
    const source = !kind || !!kind.look && (toLine || !!sources[kind.id]);
    const showSource = useCallback((on) => {
        if (!kind)
            return;
        setLeft(location?.seq ?? null);
        setSources((all) => ({ ...all, [kind.id]: on }));
    }, [kind, location, setLeft, setSources]);
    const { act, problem } = useAct();
    const [selected, setSelected] = useState(null);
    // Where an editor opens: at the selection, else where the reader is.
    const top = useRef(1);
    const onTop = useCallback((line) => { top.current = line; }, []);
    const line = () => source ? selected?.start ?? top.current : undefined;
    const [refreshes, setRefreshes] = useState(0);
    const version = `${file.revision ?? ""} ${refreshes}`;
    const there = file.exists && !file.isDir;
    const needs = !there ? null : source ? "text" : kind.read;
    const text = useText(path, version, needs === "text" ? "start" : needs === "end" ? "end" : null, source ? location?.endLine ?? location?.line : 0);
    const address = useAddress(needs === "address" ? path : null, { version });
    const [details, setDetails] = useState({ of: "", text: "" });
    const shown = `${kind?.id ?? ""} ${file.revision ?? ""}`;
    const onDetails = useCallback((text) => setDetails({ of: shown, text }), [shown]);
    const read = text.text;
    const whole = !!read && read.start === 0 && read.end >= read.size;
    const lines = useMemo(() => whole && !read.binary ? countLines(read.text) : "", [whole, read]);
    const onSource = useCallback(() => showSource(true), [showSource]);
    function body() {
        if (!file.exists)
            return _jsx(State, { icon: FileQuestion, title: "File not found", detail: path });
        if (file.isDir)
            return _jsx(State, { icon: Folder, title: "This is a folder", detail: path });
        if (needs === "address" ? !address.url : !read) {
            const failed = text.error || address.error;
            return failed ? _jsx(State, { icon: TriangleAlert, title: "Cannot read the file", detail: failed }) : null;
        }
        if (read?.binary)
            return _jsx(State, { icon: FileX, title: `Binary file · ${formatSize(file.size)}`, detail: path });
        if (!source)
            return _jsx(kind.Body, { file: file, content: { text: read?.text ?? "", whole, url: address.url }, wrap: wrap, onDetails: onDetails, onBroken: address.retry, onSource: onSource, act: act });
        return _jsx(Code, { className: "code", onSelect: setSelected, onTop: onTop, name: path, text: read.text, wrap: wrap, ...(kind?.language && { language: kind.language }), marked: location && { start: location.line, end: location.endLine ?? location.line }, ...(location && { reveal: location.seq }) });
    }
    return _jsxs("main", { className: source || kind.fills || !there || read?.binary ? "fills" : "scrolls", children: [_jsx(Header, { icon: file.media ? icons[file.media] : kind ? FileText : fileName(path).includes(".") ? FileCode : File, name: fileName(path), folder: shownFolder(path, model.pathInWorktree, file.outsideHome), path: path, text: whole && !read.binary ? read.text : null, look: there ? kind?.look : undefined, source: source, onSource: showSource, wrap: there && !read?.binary && (source || kind.wraps) ? wrap : null, onWrap: setWrap, onRefresh: () => setRefreshes((n) => n + 1), onEdit: there && !file.outsideHome && file.size <= MIB && (read ? whole && !read.binary : kind?.look) ? () => void act(open.edit(path, line())) : null, onEditor: () => void act(open.editor(path, line())), onFinder: () => void act(open.finder(path)), children: there && [needs === "address" ? details.of === shown && details.text : lines, formatSize(file.size), ago(file.modifiedAt, now)].filter(Boolean).join(" · ") }), problem && _jsx(Notice, { children: problem }), there && (error || text.text && text.error) && _jsx(Notice, { children: error || text.error }), there && read && !read.binary && !whole && _jsxs(Notice, { children: [read.start > 0 ? `The last ${formatSize(read.end - read.start)} of ${formatSize(read.size)}` : `The first ${formatSize(read.end)} of ${formatSize(read.size)}`, read.start === 0 && _jsx(Button, { size: "xs", variant: "ghost", onClick: text.more, children: "Show more" })] }), body(), source && selected && read && model.threadId && _jsx(Comment, { path: model.pathInWorktree ?? path, text: read.text, lines: selected })] });
}

import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useLayoutEffect, useRef, useState } from "react";
import { Check, MessageSquare, Mic, X } from "@cf/icons";
import { Markdown, phraseAtCaret, useDraft, useView, view } from "@cf/view";
import { bodyLimit, bodyStatus, reviewAccess, verdicts } from "./feedback.js";
export function Modal({ title, children, actions, close, target }) {
    const dialog = useRef(null);
    useLayoutEffect(() => {
        const el = dialog.current;
        const previous = document.activeElement;
        el.showModal();
        el.querySelector("[data-focus]")?.focus();
        return () => {
            el.close();
            if (previous instanceof HTMLElement && previous.isConnected)
                previous.focus({ preventScroll: true });
        };
    }, []);
    return _jsxs("dialog", { ref: dialog, className: "editor", "aria-labelledby": "editor-title", onCancel: e => { e.preventDefault(); if (!actions.busy)
            close(); }, onKeyDown: e => {
            if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (!actions.busy)
                    close();
            }
        }, children: [_jsxs("header", { className: "headline", children: [_jsx("h2", { className: "text-heading", id: "editor-title", children: title }), _jsx("button", { className: "push icon", disabled: !!actions.busy, onClick: close, "aria-label": "Close", children: _jsx(X, {}) })] }), _jsxs("p", { className: "muted subject", children: [target.repo, " #", target.number] }), children, _jsx("div", { className: "editor-feedback", children: actions.message })] });
}
export function Feedback(props) {
    const { detail, target, login, actions, mode, close, writable } = props;
    const review = mode === "review";
    const pr = detail.pullRequest;
    const access = reviewAccess(detail, login);
    const [saved, save] = useDraft(mode, null);
    const [initial] = useState(() => saved ?? {
        login, head: pr.headSha, body: "", verdict: review ? access.choose() : "comment",
    });
    const draft = saved ?? initial;
    const verdict = review ? access.choose(draft.verdict) : "comment";
    const field = useRef(null);
    const canDictate = useView()?.controls?.dictation && !!view.dictate;
    const recording = useRef(null);
    const [listening, listen] = useState(false);
    const [failure, fail] = useState("");
    useLayoutEffect(() => () => recording.current?.abort(), []);
    const [preview, setPreview] = useState(false);
    const { body, length, problem } = bodyStatus(draft.body, verdict);
    const changed = review && draft.head !== pr.headSha;
    const unavailable = !writable || (review && !access.review);
    const accountChanged = draft.login.toLowerCase() !== login.toLowerCase();
    const busy = listening || !!actions.busy;
    const disabled = busy || unavailable || changed || accountChanged || !!problem;
    const update = (patch) => save({ ...draft, verdict, ...patch });
    async function dictate() {
        const el = field.current;
        if (!el || !view.dictate || busy || recording.current)
            return;
        const { selectionStart: start, selectionEnd: end, value } = el;
        const request = new AbortController();
        recording.current = request;
        listen(true);
        fail("");
        let caret = end;
        try {
            const result = await view.dictate(request.signal);
            if (request.signal.aborted)
                return;
            if (result.ok && el.value === value) {
                const left = value.slice(0, start), right = value.slice(end);
                const insert = phraseAtCaret(result.data, left.slice(left.lastIndexOf("\n") + 1), right.split("\n", 1)[0]);
                if (insert) {
                    update({ body: left + insert + right });
                    caret = start + insert.length;
                }
            }
            else if (!result.ok && result.reason !== "cancelled")
                fail(result.error);
        }
        finally {
            recording.current = null;
            if (!request.signal.aborted) {
                listen(false);
                requestAnimationFrame(() => {
                    if (el.isConnected) {
                        el.focus();
                        el.setSelectionRange(caret === end && el.value === value ? start : caret, caret);
                    }
                });
            }
        }
    }
    async function submit() {
        if (disabled)
            return;
        const ok = await actions.run(mode, () => review
            ? view.invoke("pr.review", { ...target, verdict, body })
            : view.invoke("pr.comment", { ...target, body }), review ? verdicts[verdict].done : "Comment posted");
        if (ok) {
            save(null);
            close();
        }
    }
    return _jsxs(Modal, { ...props, title: review ? "Review changes" : "Add a comment", children: [review && _jsxs(_Fragment, { children: [_jsx("div", { className: "verdicts", role: "group", "aria-label": "Review decision", children: Object.keys(verdicts).map(v => _jsx("button", { className: "control", "aria-pressed": v === verdict, disabled: busy || (access.own && v !== "comment"), onClick: () => update({ verdict: v }), children: verdicts[v].label }, v)) }), access.own && _jsx("p", { className: "muted hint", children: "You can only comment on your own pull request." })] }), _jsxs("div", { className: "headline writing", children: [_jsxs("label", { className: "text-label", htmlFor: "feedback-body", children: ["Markdown", verdict === "approve" && " (optional)"] }), !preview && canDictate && _jsxs("button", { className: "control push", disabled: busy, onClick: () => void dictate(), children: [_jsx(Mic, {}), "Dictate"] }), _jsx("button", { className: !preview && canDictate ? "text-link" : "push text-link", disabled: busy || (!preview && !body), onClick: () => setPreview(!preview), children: preview ? "Edit" : "Preview" })] }), preview ? _jsx("div", { className: "markdown body-preview", children: _jsx(Markdown, { text: body }) }) :
                _jsx("textarea", { ref: field, id: "feedback-body", "data-focus": true, disabled: busy, rows: 7, value: draft.body, placeholder: verdict === "request-changes" ? "What should change before merging?" : "Leave a comment…", onChange: e => update({ body: e.target.value }), onKeyDown: e => {
                        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            if (!e.repeat)
                                void submit();
                        }
                    } }), _jsxs("div", { className: "meta text-caption hint", children: [_jsx("span", { className: length > bodyLimit ? "error" : "", children: problem || "⌘↵ submit · Esc keep draft" }), _jsxs("span", { className: "push", children: [length.toLocaleString(), " / ", bodyLimit.toLocaleString()] })] }), failure && _jsx("p", { role: "alert", className: "alert warning", children: failure }), unavailable ? _jsx("p", { className: "alert warning", children: "Posting unavailable. Check your access and refresh the pull request." }) :
                accountChanged || changed ? _jsxs("div", { role: "alert", className: "alert warning", children: [accountChanged ? "GitHub account changed." : "New commits since you started this review.", " ", _jsxs("button", { className: "text-link", onClick: () => update({ head: pr.headSha, login }), children: ["Continue as @", login, " on ", pr.headSha.slice(0, 7)] })] }) : null, _jsxs("footer", { className: "headline", children: [saved && _jsx("button", { className: "text-link", disabled: busy, onClick: () => { save(null); close(); }, children: "Discard draft" }), _jsx("button", { className: "control push", disabled: busy, onClick: close, children: "Cancel" }), _jsxs("button", { className: "control primary", disabled: disabled, onClick: () => void submit(), children: [verdict === "approve" ? _jsx(Check, {}) : _jsx(MessageSquare, {}), actions.busy ? "Posting…" : !review ? "Post comment" : verdict === "comment" ? "Submit review" : verdicts[verdict].label] })] })] });
}

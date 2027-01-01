import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { DialogBody, DialogButton, DialogButtons, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogNotice, DialogSubtitle, DialogTitle, defineDialog, Textarea, useBeforeClose } from "@cf/ui";
import { useState } from "react";
import { useDraft, view } from "@cf/view";
import { toast } from "./common.js";
import { ended } from "./feedback.js";
/**
 * Ask about this pull request, over the whole app: `openDialog(Ask, { target, title, actions })`.
 * Its Ask in new thread hands the question to pr.task's ask, which starts a thread of its own with
 * it, as the page's other task buttons do: the page stays, and a toast says where it went, with
 * Open. The question is the page's draft until a thread started with it, however the dialog
 * closed; a start that fails keeps the dialog open with the text and says why.
 */
export const Ask = defineDialog(AskDialog);
function AskDialog({ props: { target, title, actions }, resolve }) {
    const [question, setQuestion] = useDraft("question", "");
    const [failed, setFailed] = useState("");
    const [starting, setStarting] = useState(false);
    // While the thread starts, it stays: a close then would leave the question's fate unseen.
    useBeforeClose(() => !starting);
    const text = question.trim();
    async function ask() {
        if (!text || starting)
            return;
        setFailed("");
        setStarting(true);
        await actions.run("ask", () => view.invoke("pr.task", { ...target, kind: "ask", text }), (_message, data) => {
            // What the user wrote on since it was sent stays.
            setQuestion(now => now === question ? "" : now);
            resolve();
            if (data?.threadId)
                toast("Started “Ask about #" + target.number + "”", "success", { thread: data.threadId });
        }, result => {
            if (!ended(result) && !result.ok)
                setFailed(result.error);
            return true;
        });
        setStarting(false);
    }
    return _jsxs(DialogContent, { children: [_jsxs(DialogHeader, { children: [_jsx(DialogTitle, { children: "Ask about this pull request" }), _jsxs(DialogSubtitle, { children: [_jsxs("span", { children: [target.repo, " ", _jsxs("span", { className: "number", children: ["#", target.number] })] }), _jsx(DialogDescription, { className: "named", children: title })] })] }), _jsx(DialogBody, { children: _jsx(Textarea, { "aria-label": "Question", placeholder: "What would you like to know?", rows: 4, value: question, className: "text-body-sm", onChange: e => setQuestion(e.target.value) }) }), failed && _jsx(DialogNotice, { tone: "error", children: "Couldn’t start the thread: " + failed }), _jsxs(DialogButtons, { children: [_jsx(DialogClose, { asChild: true, children: _jsx(DialogButton, { disabled: starting, children: "Cancel" }) }), _jsx(DialogButton, { main: true, disabled: !starting && !text, pending: starting, pendingLabel: "Starting\u2026", onClick: () => void ask(), children: "Ask in new thread" })] })] });
}

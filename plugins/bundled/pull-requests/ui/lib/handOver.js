import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuItemContent as Content, DropdownMenuTrigger } from "@cf/ui";
import { ChevronDown } from "@cf/icons";
import { useResource, view } from "@cf/view";
import { toast } from "./common.js";
import { askEnded } from "./feedback.js";
import { placeLabel, routeOf, taskTitle } from "./readiness.js";
const names = { select: ["items.id", "items.name"] };
/** The names of the threads that pr.get's work offers, for the task buttons' menus; the id until it has come. */
export function usePlaceNames(work) {
    const ids = [...new Set([...work?.fix.places ?? [], ...work?.review.places ?? []].map(p => p.threadId).filter((id) => !!id))];
    const threads = useResource("thread.list", ids.length ? { thread: ids } : null, names);
    return id => threads.data?.items.find(t => t.id === id)?.name || id;
}
/**
 * Hands a task over at once, from the user's click (pr.task): to place, or where pr.get's work
 * says without one. A thread that has this head to review already is opened, and sent nothing. A
 * task that needs a checkout of a repository that no project is a clone of (work.clones) first
 * opens the app's Add Project dialog on it, on the same click, as a page clones nothing: once the
 * user has added it, the task goes on. A toast says where it went, with Open.
 */
export function handOver(target, actions, kind, work, place, name = id => id) {
    const where = place ?? (work && routeOf(kind, work)?.goes);
    if (where?.opens) {
        void actions.run(kind, () => view.invoke("thread.open", { thread: where.threadId }));
        return;
    }
    const args = { ...target, kind, ...(place && (place.threadId ? { thread: place.threadId } : { new: true })) };
    const clone = kind !== "review" && !where?.threadId ? work?.clones ?? "" : "";
    void actions.run(kind, async () => {
        if (clone) {
            const added = await view.invoke("project.add", { repo: clone, from: "github" }, { ask: true });
            if (!added.ok) {
                if (added.code === "running")
                    toast("Cloning " + clone, "info", { body: "Hand the task over again once it is added." });
                return { ok: false, code: added.code, error: added.error };
            }
        }
        return view.invoke("pr.task", args);
    }, (_message, data) => told(kind, target.number, data, name), askEnded);
}
function told(kind, number, data, name) {
    const thread = data?.threadId;
    if (!thread)
        return;
    const what = "“" + taskTitle(kind, number) + "”";
    if (data.opened)
        toast("Already reviewed", "info", { body: "“" + name(thread) + "” has this commit to review. Nothing was sent.", thread });
    else if (data.sent)
        toast("Sent " + what, "success", { body: name(thread) === thread ? undefined : "To “" + name(thread) + "”.", thread });
    else
        toast("Started " + what, "success", { thread });
}
/**
 * A task's button, which hands it over at once, with a menu beside it of the other places it can
 * go when there are any (pr.get's work).
 */
export function TaskButton({ label, places, disabled, name, onRun }) {
    const button = _jsx("button", { className: "control", disabled: disabled, onClick: e => { if (e.detail < 2)
            onRun(); }, children: label });
    if (places.length < 2)
        return button;
    return _jsxs("span", { className: "split", children: [button, _jsxs(DropdownMenu, { children: [_jsx(DropdownMenuTrigger, { asChild: true, children: _jsx("button", { className: "control", disabled: disabled, "aria-label": "Choose where it goes", children: _jsx(ChevronDown, {}) }) }), _jsx(DropdownMenuContent, { align: "end", collisionPadding: 8, children: places.map(p => _jsx(DropdownMenuItem, { onSelect: () => onRun(p), children: _jsx(Content, { title: placeLabel(p, name) }) }, p.threadId ?? "")) })] })] });
}
